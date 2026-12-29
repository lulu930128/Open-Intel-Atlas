import {createHash} from "node:crypto";
import {preserveBaseline} from "./evidence.js";
import {issuerPeriods,taipeiDay,midnight} from "./issuerPeriods.js";
import {validAtPublication} from "./resolve.js";
import {classify,RULE,delegatedSubject,venue,movedMeeting,meetingDescription,conditionalDelay} from "./trackingRules.js";

const hash = s => createHash("sha256").update(s).digest("hex");
const plus=(at,ms)=>new Date(Date.parse(at)+ms).toISOString();
const statements=new WeakMap();
export function sql(db,text) {
  if(!statements.has(db)) statements.set(db,new Map());
  const cache=statements.get(db);
  if(!cache.has(text)) cache.set(text,db.prepare(text));
  return cache.get(text);
}

export function syncListings(db,at) {
  // Record knowledge time separately from any stated validity interval.
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS current_listings AS
    SELECT r.from_entity_id company_id,t.entity_id security_id,t.authority exchange,t.normalized_value symbol,
      json_extract(e.metadata_json,'$.industry_code') industry,
      CASE WHEN t.valid_from IS NULL THEN r.valid_from WHEN r.valid_from IS NULL THEN t.valid_from
        ELSE max(r.valid_from,t.valid_from) END valid_from,
      CASE WHEN t.valid_to IS NULL THEN r.valid_to WHEN r.valid_to IS NULL THEN t.valid_to
        ELSE min(r.valid_to,t.valid_to) END valid_to,
      (r.status='active' AND t.status='active') active
    FROM entity_relations r JOIN entity_identifiers t ON t.entity_id=r.to_entity_id
      JOIN entities e ON e.id=r.from_entity_id
    WHERE r.relation_type='listed_as' AND t.namespace='ticker'
      AND (r.status='active' AND t.status='active' OR
        (r.status='inactive' OR t.status='inactive') AND (r.valid_to IS NOT NULL OR t.valid_to IS NOT NULL)
        AND r.status<>'superseded' AND t.status<>'superseded'
        AND NOT EXISTS(SELECT 1 FROM entity_identifiers a WHERE a.entity_id=t.entity_id
          AND a.namespace='ticker' AND a.status='active' AND a.id<>t.id))
      AND e.entity_type='company' AND t.authority=t.scope;
    CREATE INDEX IF NOT EXISTS temp.ct_pair ON current_listings(company_id,security_id);`);
  db.prepare(`INSERT INTO ct_listing(company_id,security_id,exchange,symbol,industry,active,recorded_at,valid_from,valid_to)
    SELECT c.company_id,c.security_id,c.exchange,c.symbol,c.industry,c.active,?,c.valid_from,c.valid_to
    FROM current_listings c LEFT JOIN ct_listing l ON l.seq=(SELECT max(seq) FROM ct_listing
      WHERE company_id=c.company_id AND security_id=c.security_id)
    WHERE l.active IS NOT c.active OR l.industry IS NOT c.industry OR l.symbol<>c.symbol OR l.exchange<>c.exchange
      OR c.valid_from IS NOT l.valid_from OR c.valid_to IS NOT l.valid_to`).run(at);
  db.prepare(`INSERT INTO ct_listing(company_id,security_id,exchange,symbol,industry,active,recorded_at,valid_from,valid_to)
    SELECT company_id,security_id,exchange,symbol,industry,0,?,valid_from,valid_to FROM ct_listing l
    WHERE active=1 AND seq=(SELECT max(seq) FROM ct_listing WHERE company_id=l.company_id AND security_id=l.security_id)
    AND NOT EXISTS(SELECT 1 FROM current_listings WHERE company_id=l.company_id AND security_id=l.security_id)`).run(at);
  db.exec("DROP TABLE temp.current_listings");
}

function start(db,at) {
  syncListings(db,at);
  db.prepare("UPDATE ct_control SET started_at=?,watermark=(SELECT max(rowid) FROM documents) WHERE id=1").run(at);
  db.exec(`INSERT INTO ct_scope(document_id,source_id,published_at)
    SELECT d.id,d.source_id,d.published_at FROM documents d JOIN (
      SELECT m.document_id FROM document_entity_mentions m JOIN entities e ON e.id=m.entity_id
        WHERE e.entity_type IN ('company','security')
      UNION SELECT document_id FROM unresolved_entity_mentions WHERE resolved_at IS NULL
      UNION SELECT id FROM documents WHERE document_type='financial_release'
    ) x ON d.id=x.document_id ORDER BY coalesce(d.published_at,d.first_seen_at),d.id;
    INSERT INTO ct_coverage SELECT source_id,coalesce(substr(published_at,1,10),'unknown'),count(*),
      min(published_at),max(published_at) FROM ct_scope GROUP BY 1,2;`);
}

const latest=(db,id)=>sql(db,"SELECT * FROM ct_revision WHERE item_id=? ORDER BY revision DESC LIMIT 1").get(id);
function schedule(info,at) {
  if(["completed","cancelled","withdrawn","reported","retracted"].includes(info.state)) return null;
  const deadline=info.target && (info.target.length===10?info.target+"T23:59:59.999+08:00":info.target);
  const next=plus(at,86400000);
  if(deadline && Date.parse(deadline)<=Date.parse(at)) return at;
  return deadline && Date.parse(deadline)>Date.parse(at) ? new Date(Math.min(Date.parse(deadline),Date.parse(next))).toISOString() : next;
}

function append(db,item,proof,info,at,prev,next) {
  const rev=(prev?.revision||0)+1;
  if((latest(db,item.id)?.revision||0)!==rev-1) throw Error("STALE_REVISION");
  const row=sql(db,`INSERT INTO ct_revision(item_id,revision,previous,recorded_at,state,review,reason,target,actual,rule,
    evidence_id,association,details,next_check_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).get(
    item.id,rev,prev?.revision??null,at,info.state,info.review,info.reason,info.target??null,info.actual??null,RULE,
    proof.evidence_id,proof.association,JSON.stringify(info.details||{}),next);
  const change=sql(db,`INSERT INTO atlas_change_sequence(producer,evidence_key,change_type,primary_domain,observed_at)
    VALUES('ct_revision',?,'company_revision','finance',?) RETURNING sequence`).get(String(row.id),at);
  sql(db,"INSERT INTO ct_change VALUES(?,?,?)").run(change.sequence,item.company_id,row.id);
  return rev;
}

// Inspect issuer documents even when the original is behind this scan position.
function conferenceOriginal(db,company,proof,candidate,doc) {
  const place=venue(doc.summary);
  if(!place) return null;
  const moved=candidate.state==="delayed"?movedMeeting(doc.title,doc.summary,candidate.target):null;
  if(candidate.state==="delayed"&&!moved) return null;
  const matches=[];
  for(const row of sql(db,`SELECT d.id,d.title,d.summary,d.source_id,d.published_at,'official' authority_class
      FROM document_entity_mentions m JOIN documents d ON d.id=m.document_id
      WHERE m.entity_id=? AND m.role='issuer' AND d.source_id=? AND d.id<>?
        AND d.summary LIKE '%召開法人說明會%' GROUP BY d.id`).all(company,proof.source_key,proof.document_id)) {
    if(venue(row.summary)!==place) continue;
    const other=classify(row,true);
    if(!other || other.amend || other.milestone!==candidate.milestone || other.target!==(moved?.original??candidate.target)) continue;
    if(moved && meetingDescription(row.summary)!==moved.description) continue;
    if(row.published_at && row.published_at<proof.published_at) matches.push(row.id);
  }
  return matches.length===1?matches[0]:null;
}

function accept(db,company,proof,candidate,at) {
  const {document_id:doc,original,source_key:source}=proof;
  const prior=original && sql(db,`SELECT DISTINCT i.* FROM ct_support s JOIN ct_item i ON i.id=s.item_id
    JOIN ct_evidence e ON e.id=s.evidence_id WHERE e.document_id=? AND i.company_id=? AND i.kind=? AND i.milestone=?`)
    .all(original,company,candidate.kind,candidate.milestone);
  if(original && !prior.length && original!==doc)
    sql(db,"INSERT OR IGNORE INTO ct_pending_reference VALUES(?,?,?)").run(proof.association,company,original);
  if(original && prior.length!==1) return null;
  const project=prior?.length===1?prior[0].project_key:doc;
  const id="ct-"+hash(JSON.stringify([company,project,candidate.milestone,candidate.kind]));
  const securities=sql(db,`SELECT security_id,exchange,symbol,valid_from,valid_to FROM ct_listing l WHERE company_id=? AND active=1
    AND seq=(SELECT max(seq) FROM ct_listing WHERE company_id=l.company_id AND security_id=l.security_id)
    ORDER BY security_id`).all(company).filter(row=>validAtPublication({...row,
      country_code:["TWSE","TPEX","ESB"].includes(row.exchange)?"TW":null},proof.published_at))
    .map(({security_id,exchange,symbol})=>({security_id,exchange,symbol}));
  sql(db,"INSERT OR IGNORE INTO ct_item VALUES(?,?,?,?,?,?,?)").run(id,company,project,candidate.milestone,
    candidate.kind,JSON.stringify(securities),at);
  const prev=latest(db,id);
  const info={...candidate,review:candidate.kind==="fact"||candidate.state==="completed"?"confirmed":"pending",
    details:{values:candidate.values,precision:candidate.precision,zone:candidate.zone}};
  if((original && prior.length!==1) || (candidate.amend && !prev && !original && candidate.kind!=="fact")) {
    info.review="unmatched";info.state="unresolved";info.reason="UNMATCHED_CORRECTION";
  }
  if(prev && prev.state==="completed" && info.state!=="completed" && info.state!=="cancelled") {
    info.state="unresolved";info.reason="REOPENED_AFTER_CORRECTION";info.review="pending";
  }
  const role=candidate.conditional?"context":info.state==="conflict"?"contradicts":candidate.amend?"corrects":candidate.kind==="lead"?"context":"supports";
  const inserted=sql(db,"INSERT OR IGNORE INTO ct_support VALUES(?,?,?,?,?)").run(id,proof.association,proof.evidence_id,role,at);
  // Correct a prior rule's false delay once. A conditional notice never
  // undoes an independent decision or changes the scheduled time.
  if(candidate.conditional) {
    if(!prev || prev.evidence_id!==proof.evidence_id || prev.state!=="delayed" || prev.rule===RULE) return id;
    info.target=prev.target;
  } else if(!inserted.changes || prev?.evidence_id===proof.evidence_id && prev.state!=="retracted") return id;
  const next=schedule(info,at);
  const revision=append(db,{id,company_id:company},proof,info,at,prev,next);
  if(next) {
    const target=sql(db,"SELECT id FROM source_targets WHERE source_id=? AND entity_id=? AND enabled=1 ORDER BY id LIMIT 1").get(source,company);
    sql(db,`INSERT INTO ct_due(item_id,source_id,target_id,next_at,expected_revision,generation) VALUES(?,?,?,?,?,coalesce((SELECT max(attempt) FROM ct_check WHERE item_id=?),0))
      ON CONFLICT(item_id) DO UPDATE SET next_at=excluded.next_at,expected_revision=excluded.expected_revision,
      source_id=excluded.source_id,target_id=excluded.target_id,last_complete_at=NULL,requested_from=NULL,requested_to=NULL,owner=NULL,lease_until=NULL`).run(id,source,target?.id??null,next,revision,id);
  } else sql(db,"DELETE FROM ct_due WHERE item_id=?").run(id);
  return id;
}

function processAssociation(db,seq,at) {
  const proof=sql(db,`SELECT a.seq association,a.input_seq,a.links_json,a.unresolved_json,a.document_id,i.evidence_id,
    e.source_key,e.summary_hash,e.title_hash,e.canonical_url,e.published_at,e.rights_json
    FROM ct_association a JOIN ct_input i ON i.seq=a.input_seq JOIN ct_evidence e ON e.id=i.evidence_id
    WHERE a.seq=?`).get(seq);
  const doc=sql(db,`SELECT d.title,d.summary,d.canonical_url,d.raw_metadata_json,s.authority_class,s.source_class
    FROM documents d JOIN sources s ON s.id=d.source_id WHERE d.id=?`).get(proof.document_id);
  // Late retries must never read a replacement's metadata as the old observation.
  const current=sql(db,"SELECT max(seq) latest FROM ct_input WHERE document_id=?").get(proof.document_id);
  if(current.latest!==proof.input_seq) return ["gap","VERSION_BODY_UNAVAILABLE"];
  if(sql(db,"SELECT max(seq) latest FROM ct_association WHERE document_id=?").get(proof.document_id).latest!==seq)
    return ["excluded","SUPERSEDED_ATTRIBUTION"];
  const links=JSON.parse(proof.links_json);
  const companies=new Map();
  for(const link of links) {
    const id=link.entity_id;
    if(id.startsWith("company:")) companies.set(id,companies.get(id)||link.role==="issuer");
    else if(id.startsWith("security:")) {
      const owners=sql(db,`SELECT r.from_entity_id,r.valid_from,r.valid_to,e.country_code FROM entity_relations r
        JOIN entities e ON e.id=r.from_entity_id AND e.entity_type='company'
        WHERE r.to_entity_id=? AND r.relation_type='listed_as' AND r.status='active'`).all(id)
        .filter(row=>validAtPublication(row,proof.published_at));
      if(owners.length===1&&!companies.has(owners[0].from_entity_id)) companies.set(owners[0].from_entity_id,false);
    }
  }
  if(!doc || hash(doc.title)!==proof.title_hash || (doc.summary==null?null:hash(doc.summary))!==proof.summary_hash ||
      doc.canonical_url!==proof.canonical_url) return ["gap","VERSION_BODY_UNAVAILABLE"];
  const meta=JSON.parse(doc.raw_metadata_json);
  proof.original=typeof meta.original_document_id==="string"?meta.original_document_id:null;
  const delegated=delegatedSubject(doc.title);
  const keep=new Set();
  let unmatched=false;
  for(const [company,issuer] of companies) {
    const candidate=classify({...doc,source_id:proof.source_key,filing:meta.filing},issuer);
    if(!candidate) continue;
    const conference=candidate.milestone==="investor_conference";
    if(conference && candidate.amend && !proof.original) {
      const base=conferenceOriginal(db,company,proof,candidate,doc);
      if(!base) { unmatched=true; continue; }
      const id=accept(db,company,{...proof,original:base},candidate,at);
      if(id) keep.add(id); else unmatched=true;
    } else {
      const id=accept(db,company,proof,candidate,at);
      if(id) keep.add(id); else unmatched=true;
      if(conference && !candidate.amend && id) {
        sql(db,`UPDATE ct_work SET disposition=NULL,retry_at=NULL WHERE association IN
          (SELECT max(a.seq) FROM document_entity_mentions m JOIN documents d ON d.id=m.document_id
           JOIN ct_association a ON a.document_id=m.document_id WHERE m.entity_id=? AND d.source_id=?
           AND d.published_at>? AND (d.title LIKE '%更正%' OR d.title LIKE '%變更%' OR d.title LIKE '%延期%' OR d.title LIKE '%延後%')
           AND d.summary LIKE '%召開法人說明會%' GROUP BY d.id)`).run(company,proof.source_key,proof.published_at);
      }
    }
  }
  // Removing an attribution must also become visible in the former owner's history.
  const previous=sql(db,`SELECT DISTINCT i.* FROM ct_evidence e JOIN ct_support s ON s.evidence_id=e.id
    JOIN ct_item i ON s.item_id=i.id WHERE e.document_id=?`).all(proof.document_id);
  for(const item of previous) {
    const prev=latest(db,item.id);
    if(keep.has(item.id)||!prev||prev.state==="retracted") continue;
    if(sql(db,"SELECT document_id FROM ct_evidence WHERE id=?").get(prev.evidence_id).document_id!==proof.document_id) continue;
    append(db,item,proof,{state:"retracted",review:"pending",reason:delegated?"DELEGATED_SUBJECT":conditionalDelay(doc.title)?"CONDITIONAL_NOTICE":"EVIDENCE_REASSIGNED"},at,prev,null);
    sql(db,"DELETE FROM ct_due WHERE item_id=?").run(item.id);
  }
  if(keep.size) {
    sql(db,`UPDATE ct_work SET disposition=NULL,retry_at=NULL WHERE association IN
      (SELECT association FROM ct_pending_reference WHERE original_id=?) AND association<>?`).run(proof.document_id,seq);
    sql(db,"DELETE FROM ct_pending_reference WHERE original_id=?").run(proof.document_id);
    return ["accepted","DOCUMENT_EVIDENCE"];
  }
  if(delegated) return ["excluded","DELEGATED_SUBJECT"];
  if(!keep.size && conditionalDelay(doc.title) && /法說會|法人說明會/.test(doc.title.replace(/\s+/g,"")))
    return ["excluded","CONDITIONAL_NOTICE"];
  if(unmatched) return ["unmatched","NO_UNIQUE_ORIGINAL"];
  return proof.unresolved_json!=="[]" ? ["pending_identity","NO_UNIQUE_ISSUER"] :
    ["excluded",companies.size?"NO_SUPPORTED_CLAIM":"NO_COMPANY_LINK"];
}

// A dated exchange batch can attest to its own closed publication day only.
// Neither a last headline nor a 304 advances the effective interval.
export function exchangeWindow(rows,run) {
  if(!Array.isArray(rows)||!rows.length||run.truncated||run.failed_count||
      rows.length!==run.upstream_item_count||rows.length!==run.processed_item_count) return null;
  const dates=new Set(),asof=new Set();
  for(const row of rows) {
    dates.add(String(row["發言日期"]).replaceAll("/",""));
    asof.add(String(row["出表日期"]??row.Date).replaceAll("/",""));
  }
  if(dates.size!==1||asof.size!==1) return null;
  function day(s) {
    const m=/^(\d{3,4})(\d\d)(\d\d)$/.exec(s);
    if(!m) return NaN;
    const year=Number(m[1])+(m[1].length===3?1911:0);
    const iso=year+"-"+m[2]+"-"+m[3];
    const date=Date.parse(iso);
    return Number.isFinite(date)&&new Date(date).toISOString().startsWith(iso)?date-8*3600000:NaN;
  }
  const begin=day([...dates][0]), end=day([...asof][0]);
  if(end-begin!==86400000||!(end<=Date.parse(run.finished_at))) return null;
  return {from:new Date(begin).toISOString(),to:new Date(end-1).toISOString()};
}

function scanWindow(db,at) {
  const run=sql(db,`SELECT r.* FROM ct_window w JOIN source_runs r ON r.id=w.run_id
    WHERE w.reason IS NULL AND r.trigger_kind<>'issuer_history' AND (w.retry_at IS NULL OR w.retry_at<=?) LIMIT 1`).get(at);
  if(!run) return false;
  let value=null,reason="BATCH_DATES_UNPROVEN",retry=null;
  try {
    const f=sql(db,`SELECT payload_text,payload_truncated FROM raw_fetches WHERE source_run_id=?
      AND source_id=? AND http_status=200`).get(run.id,run.source_id);
    if(f?.payload_text&&!f.payload_truncated) {
      value=exchangeWindow(JSON.parse(f.payload_text),run);
      if(value) reason="DATED_DISCLOSURE_BATCH";
    } else reason="ARCHIVE_INCOMPLETE";
  } catch(e) {
    if(e instanceof SyntaxError) reason="ARCHIVE_INVALID";
    else {reason=null;retry=plus(at,60000);}
  }
  sql(db,`UPDATE ct_window SET start_at=?,end_at=?,reason=?,attempt=attempt+1,retry_at=? WHERE run_id=?`)
    .run(value?.from??null,value?.to??null,reason,retry,run.id);
  return true;
}

export function coveredInterval(windows,start,end) {
  const ids=[];
  let through=null,first=null;
  for(const w of windows) {
    if(!w.start_at||!w.end_at||w.end_at<start||w.end_at<=through) continue;
    if(w.start_at>(through?plus(through,1):start)) break;
    first??=w.start_at;
    through=w.end_at;
    ids.push(w.run_id);
    if(through>=end) break;
  }
  return {from:first,to:through,ids,covered:!!first&&first<=start&&through>=end};
}

export function claimDue(store,owner,at,leaseMs=60000) {
  return store.transaction(()=>sql(store.db,`UPDATE ct_due SET owner=?,lease_until=?,generation=generation+1
    WHERE item_id=(SELECT item_id FROM ct_due WHERE next_at<=? AND (owner IS NULL OR lease_until<=?)
    ORDER BY next_at,item_id LIMIT 1) RETURNING *`).get(owner,plus(at,leaseMs),at,at));
}

export function finishDue(store,job,started,at) {
  const db=store.db;
  return store.transaction(()=>{
    const item=sql(db,"SELECT * FROM ct_item WHERE id=?").get(job.item_id);
    const prev=latest(db,item.id);
    if(!sql(db,`SELECT 1 FROM ct_due WHERE item_id=? AND generation=? AND owner=? AND lease_until>?
      AND expected_revision=?`).get(item.id,job.generation,job.owner,at,prev.revision)) return false;
    const source=sql(db,`SELECT s.enabled,s.cadence_ms,s.catchup_mode,s.coverage_json,h.*
      FROM sources s LEFT JOIN source_schedule_state h ON s.id=h.source_id WHERE s.id=?`).get(job.source_id);
    const target=sql(db,`SELECT * FROM source_targets WHERE source_id=? AND entity_id=? ORDER BY enabled DESC,id LIMIT 1`)
      .get(job.source_id,item.company_id);
    const targeted=["sec-issuer-submissions","yahoo-tw-stock-news","yahoo-us-stock-news"].includes(job.source_id);
    const scope=target||source;
    const backoff=[target?.backoff_until,source?.backoff_until].filter(x=>x>at).sort().at(-1);
    const targetRun=target && sql(db,`SELECT * FROM source_target_runs WHERE source_target_id=? AND finished_at<=?
      ORDER BY finished_at DESC LIMIT 1`).get(target.id,at);
    const run=targetRun ? sql(db,"SELECT * FROM source_runs WHERE id=? AND source_id=?").get(targetRun.source_run_id,job.source_id)
      : sql(db,"SELECT * FROM source_runs WHERE source_id=? AND trigger_kind<>'issuer_history' AND finished_at<=? ORDER BY finished_at DESC LIMIT 1").get(job.source_id,at);
    const attempt=target?targetRun:run;
    // HTTP 304 revalidates only the preceding complete response, never a missing window.
    const payload=run?.not_modified && !target
      ? sql(db,`SELECT * FROM source_runs WHERE source_id=? AND trigger_kind<>'issuer_history' AND finished_at<=? AND not_modified=0
        ORDER BY finished_at DESC LIMIT 1`).get(job.source_id,run.finished_at) : run;
    const evidence=sql(db,`SELECT e.* FROM ct_evidence e JOIN ct_support s ON s.evidence_id=e.id
      WHERE s.item_id=? AND s.association=?`).get(item.id,prev.association);
    const follow=sql(db,`SELECT count(distinct d.id) examined,count(distinct CASE WHEN w.disposition IS NULL
        OR w.disposition NOT IN ('accepted','excluded') THEN d.id END) pending
      FROM document_entity_mentions m JOIN documents d ON d.id=m.document_id
      LEFT JOIN ct_work w ON w.association=(SELECT max(seq) FROM ct_association WHERE document_id=d.id)
      WHERE m.entity_id=? AND d.source_id=? AND (d.published_at>=? OR d.last_seen_at>=? OR d.published_at IS NULL)`)
      .get(item.company_id,job.source_id,evidence?.published_at??"",evidence?.recorded_at??"");
    const last=attempt?.finished_at;
    const deadline=prev.target && Date.parse(prev.target.length===10?prev.target+"T23:59:59.999+08:00":prev.target);
    const due=deadline && deadline<=Date.parse(at);
    // Freeze the request on first claim. A retry never chases the wall clock.
    const checkTo=job.requested_to || (due&&!job.last_complete_at?new Date(deadline).toISOString():job.next_at);
    const checkFrom=job.requested_from || job.last_complete_at ||
      (due ? new Date(Math.min(deadline,Date.parse(evidence?.published_at||checkTo))).toISOString() : checkTo);
    const sec=target && job.source_id==="sec-issuer-submissions";
    const complete=JSON.parse(source.coverage_json).guarantee==="complete_snapshot";
    const windows=sec&&targetRun ? [{run_id:targetRun.id,start_at:plus(last,-90*86400000),end_at:targetRun.started_at}] :
      complete&&run ? [{run_id:run.id,start_at:checkFrom,end_at:run.started_at}] :
      sql(db,`SELECT * FROM ct_window WHERE source_id=? AND finished_at<=? AND end_at>=? AND start_at<=?
        AND reason='DATED_DISCLOSURE_BATCH' ORDER BY start_at,end_at DESC`).all(job.source_id,at,checkFrom,checkTo);
    const exchange=["twse-material-info","tpex-material-info"].includes(job.source_id);
    let history=[];
    if(exchange) {
      const period=issuerPeriods(db);
      history=sql(db,`SELECT * FROM ct_history_window
        WHERE source_id=? AND company_id=? AND finished_at<=? AND end_at>=? AND start_at<=? ORDER BY end_at DESC`)
        .all(job.source_id,item.company_id,at,checkFrom,checkTo);
      windows.push(...history.filter(w=>w.reason==="verified" && period(w)));
      windows.sort((a,b)=>a.start_at.localeCompare(b.start_at)||b.end_at.localeCompare(a.end_at));
    }
    const {from,to,ids,covered}=coveredInterval(windows,checkFrom,checkTo);
    const gap=!source.enabled?"SOURCE_DISABLED":targeted&&!target?"NOT_TARGETED":target&&!target.enabled?"TARGET_DISABLED":
      backoff?"SOURCE_BACKOFF":!evidence?"MISSING_EVIDENCE":follow.pending?"UNASSESSED_DOCUMENTS":
      exchange && covered ? null :
      !attempt || !run || !payload || attempt.status!=="success" || run.status!=="success" || payload.status!=="success" ||
      payload.truncated || payload.failed_count || (payload.gap_status && !["none","bounded"].includes(payload.gap_status)) ||
      /shorter_than|truncat|incomplete/i.test(attempt.warnings_json)?"SOURCE_INCOMPLETE":
      last<checkTo?"AWAITING_FRESH_RUN":
      !covered?"WINDOW_NOT_COVERED":null;
    // A newer latest-only response cannot prove the same historical day.
    // Calendar evidence, changed issuer links or an actual deadline wake the job.
    const missing=covered?null:to?plus(to,1):checkFrom;
    const failed=missing && history.find(w=>w.start_at<=missing&&w.end_at>=missing&&w.next_at==null);
    const proofStatus=covered?null:exchange?
      (failed?.reason==="verified"?"listing_conflict":failed?.reason??(missing>=midnight(taipeiDay(at))?"open_day":"awaiting_history")):
      !complete && job.source_id!=="sec-issuer-submissions"?"no_proof_writer":null;
    const suspended=proofStatus && !["open_day","awaiting_history"].includes(proofStatus) &&
      !backoff && evidence && !follow.pending;
    const nextRun=[scope?.next_due_at,source.next_due_at].filter(x=>x>at).sort().at(-1);
    let next=backoff || (gap && nextRun) || plus(at,gap?Math.max(60000,scope?.cadence_ms||86400000):86400000);
    // Bounded local reconciliation survives rollback to collectors without
    // capability triggers. It never schedules another provider request.
    if(suspended) next=plus(at,7*86400000);
    else if(exchange&&gap==="WINDOW_NOT_COVERED") next=plus(at,86400000);
    if(!due && deadline && Date.parse(next)>deadline && !backoff) next=new Date(deadline).toISOString();
    const result=gap?"partial":"no_change";
    const coverage={source_id:job.source_id,target_id:target?.id??null,run_id:run?.id??null,
      target_run_id:targetRun?.id??null,payload_run_id:payload?.id??null,requested_from:checkFrom,requested_to:checkTo,
      effective_runs:ids,collection_finished_at:last??null,proof_status:proofStatus,
      first_uncovered_at:missing,proof_run_id:failed?.run_id??null,
      observed_from:from??null,observed_to:to??null,examined:follow.examined,pending:follow.pending,
      evidence_id:prev.evidence_id,required_scope_complete:!gap,history_complete:false,
      last_success_at:scope?.last_success_at??null,reason:gap,backoff_until:backoff??null};
    let revision=prev.revision;
    const review=prev.review==="unmatched"?"unmatched":gap?"partial":"pending";
    const reason=due?"DUE_UNCONFIRMED":gap?"SOURCE_GAP":"SOURCE_RECOVERED";
    if((due && prev.reason!==reason)||prev.review!==review && prev.review!=="unmatched") {
      revision=append(db,item,prev,{...prev,reason,review,details:JSON.parse(prev.details)},at,prev,next);
    }
    const prior=gap && revision===prev.revision && job.requested_from ?
      sql(db,"SELECT revision,coverage FROM ct_check WHERE item_id=? ORDER BY seq DESC LIMIT 1").get(item.id):null;
    const before=prior && JSON.parse(prior.coverage);
    const duplicate=before && prior.revision===revision && ["source_id","target_id","requested_from","requested_to",
      "observed_from","observed_to","examined","pending","evidence_id","reason","effective_runs","backoff_until",
      "proof_status","first_uncovered_at","proof_run_id"]
      .every(key=>JSON.stringify(before[key])===JSON.stringify(coverage[key]));
    if(!duplicate) sql(db,`INSERT INTO ct_check(item_id,attempt,revision,due_at,started_at,finished_at,result,coverage,next_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(item.id,job.generation,revision,job.next_at,started,at,result,JSON.stringify(coverage),next);
    sql(db,`UPDATE ct_due SET owner=NULL,lease_until=NULL,expected_revision=?,next_at=?,
      last_complete_at=coalesce(?,last_complete_at),requested_from=?,requested_to=? WHERE item_id=?`)
      .run(revision,next,gap?null:checkTo,gap?checkFrom:null,gap?checkTo:null,item.id);
    return true;
  });
}

// Only the original job consumes these inputs. A restarted owner can repeat
// selection safely because successful work records the new rule atomically.
const upgraded=new WeakSet();
export function requeueConferenceReview(db) {
  return sql(db,`UPDATE ct_work SET disposition=NULL,retry_at=NULL WHERE rule='company-v1'
    AND disposition IS NOT NULL AND association IN (
      SELECT a.seq FROM documents d JOIN ct_association a ON d.id=a.document_id
      WHERE d.source_id IN ('twse-material-info','tpex-material-info')
        AND (d.title LIKE '%延期%' OR d.title LIKE '%延後%')
        AND (d.summary LIKE '%召開法人說明會%' OR replace(d.title,' ','') LIKE '%法人說明會%' OR d.title LIKE '%法說會%')
        AND a.seq=(SELECT max(seq) FROM ct_association WHERE document_id=d.id))`).run().changes;
}

// Revisit only current, previously accepted claims. The immutable support
// stays intact and processAssociation appends a compensating revision.
export function requeueDelegatedReview(db) {
  const rows=sql(db,`SELECT a.seq,d.title FROM ct_work w JOIN ct_association a ON a.seq=w.association
    JOIN documents d ON d.id=a.document_id WHERE w.rule IN ('company-v1','company-v2')
    AND w.disposition='accepted' AND d.title LIKE '%代%公%司%'
    AND a.seq=(SELECT max(seq) FROM ct_association WHERE document_id=d.id)`).all();
  const retry=sql(db,"UPDATE ct_work SET disposition=NULL,retry_at=NULL WHERE association=?");
  let changed=0;
  for(const row of rows) if(delegatedSubject(row.title)) changed+=retry.run(row.seq).changes;
  return changed;
}

// A wall-clock slice bounds write lock duration, never the size of the universe.
export function trackingSlice(store,owner,at,budget=12) {
  const db=store.db;
  const control=sql(db,"SELECT * FROM ct_control WHERE id=1").get();
  if(!control.enabled) return false;
  if(!upgraded.has(db)) {
    if(control.started_at) store.transaction(()=>{requeueConferenceReview(db); requeueDelegatedReview(db);});
    upgraded.add(db);
  }
  if(!control.started_at) store.transaction(()=>{
    if(!sql(db,"SELECT started_at FROM ct_control").get().started_at) start(db,at);
  });
  const end=performance.now()+budget;
  while(scanWindow(db,at)) if(performance.now()>=end) return true;
  if(sql(db,"SELECT 1 FROM ct_due WHERE next_at<=? AND (owner IS NULL OR lease_until<=?) LIMIT 1").get(at,at)) {
    do {
      const job=claimDue(store,owner,at);
      if(!job) break;
      finishDue(store,job,at,at);
    } while(performance.now()<end);
  }
  if(control.completed_at && !sql(db,"SELECT 1 FROM ct_work WHERE disposition IS NULL AND (retry_at IS NULL OR retry_at<=?) LIMIT 1").get(at))
    return !!sql(db,"SELECT 1 FROM ct_due WHERE next_at<=? AND owner IS NULL LIMIT 1").get(at);
  return store.transaction(()=>{
    let more=true;
    do {
      const row=sql(db,"SELECT * FROM ct_scope WHERE disposition IS NULL ORDER BY pos LIMIT 1").get();
      let seq;
      if(row) {
        preserveBaseline(db,row.document_id);
        seq=sql(db,"SELECT seq FROM ct_association WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(row.document_id)?.seq;
        if(!seq) {
          sql(db,"UPDATE ct_scope SET disposition='pending_identity',reason='AWAITING_RESOLUTION' WHERE pos=?").run(row.pos);
          continue;
        }
      } else {
        seq=sql(db,"SELECT association FROM ct_work WHERE disposition IS NULL AND (retry_at IS NULL OR retry_at<=?) ORDER BY association LIMIT 1").get(at)?.association;
        if(!seq) {
          // Once the last subsequent document has been assessed, retry the local
          // comparison immediately. This never advances a provider's schedule.
          if(!control.completed_at) sql(db,`UPDATE ct_due SET next_at=? WHERE owner IS NULL AND next_at>?
            AND item_id IN (SELECT item_id FROM ct_check WHERE json_extract(coverage,'$.reason')='UNASSESSED_DOCUMENTS'
            AND seq=(SELECT max(c.seq) FROM ct_check c WHERE c.item_id=ct_check.item_id))`).run(at,at);
          sql(db,"UPDATE ct_control SET completed_at=coalesce(completed_at,?),last_attempt=? WHERE id=1").run(at,at);
          more=!!sql(db,"SELECT 1 FROM ct_due WHERE next_at<=? AND owner IS NULL LIMIT 1").get(at);break;
        }
      }
      let disposition,reason;
      try {
        [disposition,reason]=store.transaction(()=>processAssociation(db,seq,at));
        sql(db,`UPDATE ct_work SET disposition=?,reason=?,rule=?,recorded_at=?,attempt=attempt+1,retry_at=NULL
          WHERE association=?`).run(disposition,reason,RULE,at,seq);
      } catch(error) {
        disposition="retry"; reason=String(error.code||error.name);
        sql(db,"UPDATE ct_work SET attempt=attempt+1,reason=?,retry_at=? WHERE association=?").run(reason,plus(at,60000),seq);
        sql(db,"UPDATE ct_control SET last_error=?,last_attempt=?").run(reason,at);
      }
      if(row) sql(db,"UPDATE ct_scope SET association=?,disposition=?,reason=? WHERE pos=?").run(seq,disposition,reason,row.pos);
      else sql(db,"UPDATE ct_scope SET disposition=?,reason=? WHERE association=?").run(disposition,reason,seq);
    } while(performance.now()<end);
    return more;
  });
}
