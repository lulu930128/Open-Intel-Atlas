"""Read-only finite comparison against the sealed pre-cutover population."""
from pathlib import Path
from datetime import datetime,timedelta,timezone
import json,sqlite3,sys,collections
from contextlib import closing
root=Path(sys.argv[1]).resolve()
snap=root/"pre-cap"
old=snap/"original.db"
stamp=json.loads((snap/"verified.json").read_text())["snapshot"]
initial=json.loads((root/"before-cap.json").read_text())
now=datetime.now(timezone.utc)
day=lambda t:(datetime.fromisoformat(t)+timedelta(hours=8)).date()
def read(path,sealed=False):
    db=sqlite3.connect(path.as_uri()+"?mode=ro"+("&immutable=1" if sealed else ""),uri=True,timeout=5)
    db.row_factory=sqlite3.Row
    db.executescript("pragma query_only=1; pragma temp_store=memory;begin;")
    return db
def allrows(db,sql,*args):return [dict(row) for row in db.execute(sql,args)]
def one(db,sql,*args):return db.execute(sql,args).fetchone()[0]
def baseline(db,exclude_batches=True):
    windows={(r[0],day(r[1])) for r in db.execute("select source_id,start_at from ct_window where reason='DATED_DISCLOSURE_BATCH'")} if exclude_batches else set()
    gaps=collections.defaultdict(lambda:collections.defaultdict(set))
    items=collections.defaultdict(set)
    for src,company,item,start,end in db.execute("""select d.source_id,i.company_id,d.item_id,d.requested_from,d.requested_to
       from ct_due d join ct_item i on i.id=d.item_id where requested_from is not null"""):
        items[src].add(item)
        x=day(start)
        while x<=day(end):
            if (src,x) not in windows:gaps[src][company,x.isoformat()].add(item)
            x+=timedelta(days=1)
    return gaps,items
def audit_history(db):
    """Reconcile each claimed month back to immutable C/E fetches, without exporting contents."""
    from hashlib import sha256
    from unicodedata import normalize
    def clean(value):
        import re
        return re.sub("&gt;",">",re.sub("&lt;","<","".join(normalize("NFKC",value).split()),flags=re.I),flags=re.I)
    verified=empty=details=rows=legacy_keys=0
    errors=[]
    with closing(read(Path(initial["raw"]))) as raw:
        if one(raw,"select archive_id from raw_archive_identity")!=initial["archive_id"]:
            raise ValueError("wrong archive")
        for w in db.execute("select * from ct_history_window where reason in ('verified','no_identity_proof')"):
            def check(test,reason):
                if not test:errors.append([w["run_id"],reason])
            count=0
            for fetch in db.execute("select * from raw_fetch_records where source_run_id=?",(w["run_id"],)):
                key=fetch["payload_digest"]
                blob=one(raw,"select cast(payload_text as blob) from raw_payloads where digest=?",key)
                check(blob and sha256(blob).hexdigest()==key and fetch["http_status"]==200 and
                      not fetch["payload_truncated"] and fetch["source_id"]==w["source_id"],"fetch")
                pair=json.loads(blob)
                q,r=pair["query"],pair["response"]
                check(q["companyId"]==w["symbol"],"issuer")
                if fetch["request_url"].endswith("_detail"):
                    details+=1
                    check(r["code"]==200 and r["result"]["companyId"]==w["symbol"] and
                          r["result"]["data"][0][0]==q["serialNumber"],"serial")
                    continue
                count+=1
                start,end=day(w["start_at"]),day(w["end_at"])
                check((int(q["year"])+1911,int(q["month"]),int(q["firstDay"]),int(q["lastDay"]))==
                      (start.year,start.month,start.day,end.day),"range")
                if w["reason"]=="no_identity_proof":
                    check(r["code"]==406 and r["message"]=="查無相符資料" and not w["next_at"],"empty")
                    empty+=1
                    continue
                data=r["result"]
                check(r["code"]==200 and data["companyId"]==w["symbol"] and data["data"],"list")
                verified+=1
                known=list(map(dict,db.execute("""select raw_fetch_id,title,published_at,json_extract(raw_metadata_json,'$.mops_serial') serial,
                    json_extract(raw_metadata_json,'$.mops_entry') entry from documents where source_id=?
                    and published_at between ? and ? and json_extract(raw_metadata_json,'$.company_code')=?""",
                    (w["source_id"],w["start_at"],w["end_at"],w["symbol"]))))
                for doc in known:
                    if not doc["serial"] or doc["entry"]:continue
                    # Before filing rule 2 the key was stored in the linked request only.
                    digest=one(db,"select payload_digest from raw_fetch_records where id=?",doc["raw_fetch_id"])
                    original=one(raw,"select cast(payload_text as blob) from raw_payloads where digest=?",digest)
                    query=json.loads(original)["query"]
                    check(sha256(original).hexdigest()==digest and query["serialNumber"]==doc["serial"]
                          and query["companyId"]==w["symbol"],"prior_detail")
                    doc["entry"]=query["enterDate"]
                    legacy_keys+=1
                for code,_,date,clock,subject,action in data["data"]:
                    p=action["parameters"]
                    dt=datetime.fromisoformat(str(1911+int(date[:3]))+date[3:].replace("/","-")+"T"+clock+"+08:00")
                    found=next((x for x in known if datetime.fromisoformat(x["published_at"])==dt and
                        (not x["serial"] or x["serial"]==p["serialNumber"] and x["entry"]==p["enterDate"]) and
                        clean(x["title"]).endswith(":"+clean(subject))),None)
                    check(code==w["symbol"] and start<=dt.date()<=end and found,"unmatched")
                    if found:known.remove(found)
                    rows+=1
            check(count==1,"list_count")
    return dict(verified=verified,empty=empty,details=details,rows=rows,legacy_keys=legacy_keys,errors=errors)

def resolution_batches(db,before):
    base=one(before,"select max(rowid) from entity_resolution_runs")
    def batches(conn,src,predicate):
        return allrows(conn,"""select started_at,count(*) runs,sum(input_scope like 'document:doc:sec-current%') sec,
          sum(input_scope like 'document:doc:apple-newsroom%') apple,
          sum(input_scope like 'document:doc:intel-newsroom%') intel from """+src+" where "+predicate+
          " group by started_at having apple=20 or intel=12 order by started_at desc limit 8")
    old=batches(before,"entity_resolution_runs","rowid>"+str(max(0,base-100000)))
    new=batches(db,"resolution_record r cross join resolution_scope s on s.scope=r.scope","r.seq>"+str(base))
    return dict(before=old,after=new)

def issuer_report(before,db):
    capabilities=allrows(db,"select id,catchup_mode,coverage_json from sources")
    latest={r["id"] for r in capabilities if r["catchup_mode"]=="latest_only"
            and json.loads(r["coverage_json"]).get("guarantee")=="best_effort"}
    batches={(src,day(t).isoformat()):run for src,t,run in db.execute("""
        select source_id,start_at,run_id from ct_window where reason='DATED_DISCLOSURE_BATCH'
        order by finished_at,run_id""")}
    periods=collections.defaultdict(list)
    for r in db.execute("""select * from ct_listing l where exchange in ('TWSE','TPEX')
        and seq=(select max(seq) from ct_listing where company_id=l.company_id and security_id=l.security_id)"""):
        periods[r["exchange"],r["symbol"]].append(r)
    def bound(s):return datetime.fromisoformat(s+("T00:00:00+08:00" if len(s)==10 else ""))
    def eligible(w):
        rows=[r for r in periods["TWSE" if w["source_id"]=="twse-material-info" else "TPEX",w["symbol"]]
              if (not r["valid_to"] or bound(r["valid_to"])>bound(w["start_at"])) and
              (not r["valid_from"] or bound(r["valid_from"])<=bound(w["end_at"]))]
        if len(rows)!=1:return False
        r=rows[0]
        return r["company_id"]==w["company_id"] and (r["active"] or r["valid_to"]) and (
            not r["valid_from"] or bound(r["valid_from"])<=bound(w["start_at"])) and (
            not r["valid_to"] or bound(r["valid_to"])>bound(w["end_at"]))
    proof={}
    unresolved=collections.defaultdict(set)
    for w in db.execute("select * from ct_history_window order by end_at,finished_at"):
        src,cid=w["source_id"],w["company_id"]
        if w["reason"]=="no_identity_proof":
            for x in json.loads(w["days"]):unresolved[src,cid,x].add(w["run_id"])
        reason=w["reason"] if eligible(w) else "listing_conflict"
        x=day(w["start_at"])
        while x<=day(w["end_at"]):
            key=src,cid,x.isoformat()
            if proof.get(key,(None,))[0]!="verified":proof[key]=(reason,w["run_id"])
            x+=timedelta(days=1)
    def resolve(src,cid,x):
        if (src,x) in batches:return "verified",batches[src,x],"batch"
        if (src,cid,x) in proof:return (*proof[src,cid,x],"month")
        if src.endswith("-material-info"):
            return ("open_day" if x>=day(now.isoformat()).isoformat() else "unplanned_or_no_listing"),None,None
        return ("no_proof_writer" if src in latest else "unverified_capability"),None,None
    def summarize(population):
        gaps,items=population
        report={}
        for src,orig in items.items():
            closed=collections.Counter()
            open_items=set()
            evidence=[]
            for (cid,x),ids in gaps[src].items():
                reason,run,kind=resolve(src,cid,x)
                closed[reason]+=1
                if reason!="verified":open_items.update(ids)
                evidence.append(dict(company=cid,date=x,status=reason,run=run,via=kind,items=len(ids)))
            report[src]=dict(items=len(orig),issuer_days=len(evidence),evidence=evidence,
                item_days=sum(map(len,gaps[src].values())),still_unproven_items=len(open_items),days=closed)
        return report
    evidence=[]
    for key,runs in unresolved.items():
        result,run,kind=resolve(*key)
        evidence.append(dict(source=key[0],company=key[1],date=key[2],requests=sorted(runs),
            status=result,via=kind if result=="verified" else None,run=run))
    fixed,current=summarize(baseline(before)),summarize(baseline(db,False))
    return dict(as_of=now.isoformat(),baseline=stamp,source=fixed,
                current_requests=current,identity_days=evidence,
                identity_totals=collections.Counter(x["via"] or x["status"] for x in evidence),
                capabilities=[r for r in capabilities if r["id"] in fixed or r["id"] in current])

def sample(before,db):
    report=issuer_report(before,db)
    if "--issuer-only" in sys.argv:
        if "--audit" in sys.argv:report["archive_proof"]=audit_history(db)
        return report
    report["jobs"]=allrows(db,"""select source_id,reason,count(*) windows,max(attempt) attempts,
      min(next_at) next,max(finished_at) last from ct_history_window group by 1,2""")
    report["clock"]=allrows(db,"select * from ct_history_clock")
    report["runs"]=allrows(db,"""select source_id,status,count(*) runs,sum(inserted_count) added,
       sum(updated_count) updated,sum(intentionally_skipped_count) matched,round(avg(duration_ms)) mean_ms,
       max(duration_ms) max_ms from source_runs where trigger_kind='issuer_history' group by 1,2""")
    report["examples"]=allrows(db,"""select w.symbol,w.days,w.reason,w.run_id,w.next_at,r.status,r.upstream_item_count,r.inserted_count,
       r.intentionally_skipped_count,r.failed_count,r.http_status,r.duration_ms from ct_history_window w left join source_runs r on r.id=w.run_id
       where w.symbol in ('6807','3324') order by w.start_at""")
    report["sample"]=allrows(db,"""select seq,finished_at,result,json_extract(coverage,'$.reason') reason,
      json_extract(coverage,'$.requested_from') requested_from,json_extract(coverage,'$.requested_to') requested_to,
      json_extract(coverage,'$.effective_runs') evidence from ct_check where item_id=? order by seq desc limit 2""",
      "ct-011fe7c2ee3d5bdb9c322bab2beaf18a861a9cf6b6ab64c17fdf331f943bd8aa")
    ids=[x["run_id"] for x in json.loads((root/"leases.json").read_text())]
    report["checks_due"]=one(db,"select count(*) from ct_due where next_at<=?",now.isoformat().replace("+00:00","Z"))
    report["additional_due_attempts"]=one(db,"select sum(generation) from ct_due")-one(before,"select sum(generation) from ct_due")
    report["leases"]=allrows(db,"""select r.source_id,r.status,r.error_type,s.next_due_at,s.lease_expires_at,
      (select count(*) from source_runs f where f.source_id=r.source_id and f.started_at>? and f.status in ('success','partial')) recovered
      from source_runs r join source_schedule_state s on s.source_id=r.source_id where r.id in ("""+",".join("?" for _ in ids)+")",stamp,*ids) if ids else []
    report["current"]=dict(docs=one(db,"select count(*) from documents"),last_fetch=one(db,"select max(rowid) from raw_fetch_records"),
        watches=one(db,"select count(*) from personal_watches"),pending=one(db,"select count(*) from ct_input where state='pending'"),
        checks=one(db,"select max(seq) from ct_check"),runs=one(db,"select max(seq) from resolution_record"),
        projections=one(db,"select count(*) from topic_projection"),history=one(db,"select count(*) from topic_history"),
        queued=one(db,"select count(*) from topic_changes"))
    genesis=datetime.fromisoformat(json.loads((root/"post.json").read_text(encoding="utf-8-sig"))["started_at"])
    stop=datetime.fromisoformat(json.loads((root/"switch.json").read_text(encoding="utf-8-sig"))["at"]).astimezone(timezone.utc)
    dt=min(now-genesis,timedelta(seconds=809))
    report["totals"]={key:sum(r[key] for r in report["source"].values()) for key in
        ("items","issuer_days","item_days","still_unproven_items")}
    report["totals"]["days"]=dict(sum((collections.Counter(r["days"]) for r in report["source"].values()),collections.Counter()))
    report["latest_history"]=allrows(db,"""select status,count(*) runs,sum(inserted_count) added,
        sum(updated_count) updated,sum(intentionally_skipped_count) matched,round(avg(duration_ms)) mean_ms,
        max(duration_ms) max_ms from source_runs where trigger_kind='issuer_history' and started_at>? group by 1""",
        json.loads((root/"filing-rule/post.json").read_text(encoding="utf-8-sig"))["started_at"])
    report["leases_second"]=allrows(db,"""select r.source_id,r.status,r.error_type,s.next_due_at,
        (select count(*) from source_runs f where f.source_id=r.source_id and f.started_at>? and f.status in ('success','partial')) recovered
        from source_runs r join source_schedule_state s on s.source_id=r.source_id where r.id in
          (select json_extract(value,'$.run_id') from json_each(?))""",
        json.loads((root/"filing-rule/post.json").read_text(encoding="utf-8-sig"))["started_at"],
        (root/"filing-rule/leases.json").read_text(encoding="utf-8-sig"))
    report["source_due"]=one(db,"select count(*) from source_schedule_state where next_due_at<=?",now.isoformat().replace("+00:00","Z"))
    report["active_windows"]=one(db,"select count(*) from ct_history_window where lease_until is not null")
    report["rechecks"]=allrows(db,"select reason,count(*) n from ct_history_window where attempt>1 group by 1")
    report["schedule_backlog"]=allrows(db,"select reason,min(next_at) next_at,count(*) windows from ct_history_window where next_at is not null group by 1")
    report["bad_claims"]=one(db,"""select count(*) from ct_history_window w left join source_runs r on r.id=w.run_id where w.reason='verified' and
       (r.status is not 'success' or r.failed_count>0 or r.upstream_item_count<1 or r.trigger_kind<>'issuer_history' or r.catchup_from<>w.start_at or r.catchup_to<>w.end_at or r.source_id<>w.source_id)""")
    report["verified_fetches"]=one(db,"""select count(*) from ct_history_window w where w.reason='verified' and
       exists(select 1 from raw_fetch_records f where f.source_run_id=w.run_id and f.http_status=200 and f.payload_digest is not null)""")
    unresolved={"document:"+x[0] for x in before.execute("select document_id from ct_input where state='unresolved'")}
    report["current"]["baseline_unresolved"]=len(unresolved)
    report["current"]["resolutions_of_baseline_unresolved"]=sum(
      r[0] in unresolved for r in db.execute("""select s.input_scope from resolution_record r cross join resolution_scope s
      on r.scope=s.scope where r.seq>?""",(one(before,"select max(rowid) from entity_resolution_runs"),)))
    def fmt(d):return d.isoformat(timespec="milliseconds").replace("+00:00","Z")
    start_seq=one(before,"select max(rowid) from entity_resolution_runs")
    def counts(c,start,end):
        args=(fmt(start),fmt(end))
        return dict(source_runs=one(c,"select count(*) from source_runs where started_at between ? and ? and trigger_kind<>'issuer_history'",*args),
          checks=one(c,"select count(*) from ct_check where started_at between ? and ?",*args),
          resolution=one(c,"select count(*) from "+("entity_resolution_runs where" if c==before else "resolution_record where seq>"+str(start_seq)+" and")+" started_at between ? and ?",*args))
    prior=json.loads((root/"first-progress.json").read_text())["rates"]
    report["rates"]=dict(seconds=round(dt.total_seconds()),before=prior["before"] if prior["seconds"]==round(dt.total_seconds()) else counts(before,stop-dt,stop),after=counts(db,now-dt,now))
    report["watches_identical"]=set(map(tuple,db.execute("select * from personal_watches")))==set(map(tuple,before.execute("select * from personal_watches")))
    if "--audit" in sys.argv:
        report["archive_proof"]=audit_history(db)
        report["resolution_batches"]=resolution_batches(db,before)
        report["last_recovery"]=allrows(db,"""select source_id,trigger_kind,started_at,status,duration_ms,inserted_count,updated_count
            from source_runs where source_id in ('ltn-world','amd-newsroom','intel-newsroom','yahoo-tw-stock-news')
            and started_at>? and status='success' and trigger_kind<>'issuer_history' order by started_at""",fmt(genesis))
        report["check_inserts"]=one(db,"select count(*) from ct_check where seq>?",one(before,"select max(seq) from ct_check"))
    return report
with closing(read(old,True)) as before,closing(read(Path(initial["main"]))) as db:
    result=sample(before,db)
    Path(sys.argv[2]).write_text(json.dumps(result,indent=2))
    if "--issuer-only" in sys.argv:print(result["identity_totals"],result.get("archive_proof",{}))
    else:print(result["current"],result["rates"],result["jobs"])
