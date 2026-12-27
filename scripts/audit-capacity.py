"""Check old-to-new identities on a read-only snapshot. Never serialize personal rows."""
from pathlib import Path
import sqlite3,sys,json,time
from contextlib import closing

def compare(old,new,out,strict=True):
    with closing(sqlite3.connect(new.resolve().as_uri()+"?mode=ro",uri=True)) as db:
        db.execute("pragma temp_store=memory")
        db.execute("pragma query_only=1")
        db.execute("attach ? as prior",(old.resolve().as_uri()+"?mode=ro",))
        db.execute("begin")
        def one(q):return db.execute(q).fetchone()[0]
        report={}
        def measure(name,q):
            started=time.monotonic()
            n=one(q)
            report[name]={"differences":n,"seconds":round(time.monotonic()-started,3)}
            print(name,report[name],flush=True)
            out.write_text(json.dumps(report,indent=2))
        for table,key in (("ct_check","seq"),("raw_fetch_records","rowid"),("ct_revision","id"),
             ("ct_association","seq"),("personal_watches","id"),("ct_support","rowid"),
             ("ct_change","sequence"),("ct_listing","seq"),("atlas_change_sequence","sequence")):
            cols=[r[1] for r in db.execute("pragma main.table_info("+table+")")]
            if not cols:raise ValueError(table)
            if strict and one("select count(*) from prior."+table)!=one("select count(*) from main."+table):
                raise ValueError("count "+table)
            measure(table,"select count(*) from main."+table+" a left join prior."+table+" b on a."+key+"=b."+key+
                    " where b."+key+" is null or "+" or ".join("a."+c+" IS NOT b."+c for c in cols))
        if strict:
            for table in ("documents","document_observations","document_entity_mentions","unresolved_entity_mentions",
                          "source_runs","source_targets","ct_evidence","ct_item","ct_due","ct_input","ct_work","entity_resolution_runs"):
                measure(table,"select abs((select count(*) from main."+table+")-(select count(*) from prior."+table+"))")
            measure("documents_content","select count(*) from prior.documents d left join main.documents c on d.id=c.id where d.content_hash is not c.content_hash or d.first_seen_at is not c.first_seen_at")
            measure("missing_observations","""select count(*) from (select version,document_id,revision,content_hash,observed_at,claims_json,raw_fetch_id from prior.topic_projection
                 union all select version,document_id,revision,content_hash,observed_at,claims_json,raw_fetch_id from prior.topic_history) a where not exists
                 (select 1 from main.topic_history b where b.version=a.version and b.document_id=a.document_id and a.revision=b.revision and a.raw_fetch_id is b.raw_fetch_id and a.content_hash=b.content_hash and a.claims_json=b.claims_json and a.observed_at is b.observed_at)
                 and not exists (select 1 from main.topic_projection b where b.version=a.version and b.document_id=a.document_id and a.revision=b.revision and a.raw_fetch_id is b.raw_fetch_id and a.content_hash=b.content_hash and a.claims_json=b.claims_json and a.observed_at is b.observed_at)""")
        if any(item["differences"] for item in report.values()):raise ValueError("snapshot differences")
if __name__=="__main__":
    compare(Path(sys.argv[1]),Path(sys.argv[2]),Path(sys.argv[3]),"--prefix" not in sys.argv)
