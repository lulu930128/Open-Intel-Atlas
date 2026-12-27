"""Offline copy-only schema transformation. Original remains the recovery point.
Use a staged DB, never an installed or historical database. No automatic deletion."""
from pathlib import Path
import argparse, sqlite3, json, time, os, datetime
from contextlib import closing

def require(test,reason):
    if not test:
        raise ValueError(reason)

def compact(path, report, fault=None):
    path=path.resolve(strict=True)
    require(path.name=="trial.db" and path.parent.resolve()==Path(os.environ["PROJECT_TEST_TEMP"]).resolve(strict=True)
            and path.stat().st_nlink==1,"only isolated ProjectTestTemp copy")
    stamp=time.monotonic()
    log={"before":path.stat().st_size,"stages":{}}
    def mark(stage,**kw):
        log["stages"][stage]=dict(elapsed=round(time.monotonic()-stamp,2),**kw)
        report.write_text(json.dumps(log,indent=2))
        print(stage,log["stages"][stage],flush=True)
        if fault==stage: raise RuntimeError("injected "+stage)
    with closing(sqlite3.connect(path)) as db:
        def one(s):return db.execute(s).fetchone()[0]
        def apply(sql):
            # executescript would implicitly commit before the next migration.
            stmt=""
            for line in sql.splitlines(True):
                stmt+=line
                if sqlite3.complete_statement(stmt):
                    db.execute(stmt)
                    stmt=""
            require(not stmt.strip(),"incomplete SQL")
        require(one("select max(version) from schema_migrations")>=16,"schema 16 required")
        if os.getenv("OLA_STOPPED"):
            running=[r[0] for r in db.execute("select id from source_runs where status='running' order by id")]
            require(running==json.loads(os.getenv("OLA_RESUMABLE","[]")),"unverified lease")
        if one("select count(*) from sqlite_schema where name='raw_archive_binding'"):
            require(Path(one("select main_path from raw_archive_binding")).resolve()==path and
                Path(one("select archive_path from raw_archive_binding")).resolve().parent==path.parent,"isolation")
        db.execute("pragma journal_mode=delete")
        db.execute("pragma synchronous=FULL")
        db.execute("pragma cache_size=-524288")
        db.execute("pragma temp_store=memory")
        db.execute("pragma foreign_keys=off")
        db.execute("begin exclusive")
        before_checks=one("select count(*) from ct_check")
        before_runs=one("select count(*) from entity_resolution_runs")
        before_history=one("select count(*) from topic_history")+one("select count(*) from topic_projection")
        def audit():
            require(db.execute("pragma foreign_key_check").fetchone() is None,"foreign keys")
            require(one("select count(*) from ct_check")==before_checks and
                    one("select count(*) from entity_resolution_runs")==before_runs,"audit counts")
            require(one("select count(*) from topic_history")+one("select count(*) from topic_projection")==before_history,"observation count")
        mark("start",runs=before_runs,checks=before_checks,observations=before_history)
        if not one("select count(*) from sqlite_schema where name='resolution_record'"):
            # Rename with legacy_alter_table OFF so both real FKs follow the new
            # key table. No delete is ever issued on a referenced run.
            db.execute("pragma legacy_alter_table=off")
            ddl=(Path(__file__).resolve().parents[1]/"src/entities/researchStorage.sql").read_text(encoding="utf8")
            pre,post=ddl.split("-- verify runs")
            finish,checks=post.split("-- checks")
            require(not one("SELECT EXISTS(SELECT 1 FROM entity_resolution_runs WHERE finished_at='')"),"reserved finish sentinel")
            apply(pre)
            for table in ("unresolved_entity_mentions","document_entity_mentions"):
                require(any(r[2]=="resolution_record" for r in db.execute("pragma foreign_key_list("+table+")")),"parent rename")
            view=finish.split("CREATE VIEW entity_resolution_runs AS ")[1].split(";")[0]
            cols=[r[1] for r in db.execute("pragma table_info(resolution_record)")]
            test=view.replace("SELECT r.id","SELECT r.seq,r.id").replace("resolution_record r","resolution_compact r")
            require(not one("SELECT EXISTS(SELECT 1 FROM resolution_record a CROSS JOIN ("+test+
              ") b ON a.rowid=b.seq WHERE "+" OR ".join("a."+k+" IS NOT b."+k for k in cols)+")"),"lossy run")
            require(one("select count(*) from resolution_compact")==before_runs,"runs lost")
            apply(finish)
            mark("runs",scopes=one("select count(*) from resolution_scope"))
            require(not one("select exists(select 1 from ct_check where not json_valid(coverage))"),"invalid coverage")
            apply(checks)
            mark("checks")
        # Only stale derived lookup links can be discarded. The complete
        # observation stays in the same timeline journal, with its old revision.
        inactive="version IN (SELECT version FROM topic_build WHERE active=0 AND target=0)"
        retired=one("SELECT count(*) FROM topic_projection WHERE "+inactive)
        if retired:
            db.execute("insert into topic_history select * from topic_projection where "+inactive)
            for table in ("topic_links","object_links","claim_links","topic_projection"):
                db.execute("delete from "+table+" where "+inactive)
        mark("history",retired=retired)
        audit()
        db.commit()
        db.execute("pragma foreign_keys=on")
        if retired or one("pragma freelist_count")>100:db.execute("vacuum")
        require(db.execute("pragma quick_check").fetchall()==[("ok",)],"quick_check")
        audit()
        mark("done",after=path.stat().st_size,foreign_key_errors=0)
    return log

if __name__=="__main__":
    root=Path(os.environ["PROJECT_TEST_TEMP"]).resolve()
    compact(root/"trial.db",root/"compact.json")
