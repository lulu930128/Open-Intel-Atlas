"""Offline release helper. The Tray guard owns the gate. Never copy an old DB over live data."""
from contextlib import closing
from pathlib import Path
import json, os, runpy, sys, sqlite3, shutil, subprocess, psutil
here=Path(__file__).resolve().parent
project=here.parent
main=project/"data/db/atlas.sqlite"
archive=Path("E:/data/Open Intel Atlas/database/raw/raw_payloads.sqlite")
gate=main.parent/".atlas-maintenance"
backup=runpy.run_path(str(here/"backup-p16.py"))
check=backup["check"]
digest=backup["digest"]

def offline():
    check(not any(c.laddr.port==8790 and c.status=="LISTEN" for c in psutil.net_connections(kind="tcp")))
def state():
    return json.loads(gate.read_text(encoding="utf-8-sig"))
def verify(path,expected,deep=False):
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as db:
        db.execute("pragma temp_store=memory")
        aid,m,a=db.execute("select archive_id,main_path,archive_path from raw_archive_binding").fetchone()
        check(Path(m)==main and Path(a)==archive and aid==expected)
        with closing(sqlite3.connect(archive.as_uri()+"?mode=ro",uri=True)) as raw:
            check(raw.execute("select archive_id from raw_archive_identity").fetchall()==[(aid,)])
        if deep:
            check(db.execute("pragma quick_check").fetchall()==[("ok",)])
            check(not db.execute("pragma foreign_key_check").fetchone())
        return dict(archive_id=aid,main=m,raw=a,documents=db.execute("select count(*) from documents").fetchone()[0],
            last_fetch=db.execute("select max(rowid) from raw_fetch_records").fetchone()[0],
            checks=db.execute("select max(seq) from ct_check").fetchone()[0],
            watches=db.execute("select count(*) from personal_watches").fetchone()[0])

def recover():
    # The gate is *never* removed by a clock. Only the verified original file
    # with the original OS identity may reopen after a staging interruption.
    s=state()
    offline()
    check(s["phase"]=="staging" and str(main.stat().st_ino)==s["original"])
    verify(main,s["archive"],True)
    check(state()==s)
    gate.unlink()

def resumable(db):
    runs=db.execute("""select r.id,r.source_id,r.started_at,r.scheduler_owner,s.lease_owner,s.lease_expires_at,r.trigger_kind
       from source_runs r left join source_schedule_state s on s.source_id=r.source_id where r.status='running'""").fetchall()
    check(all(owner and owner==lease and until and kind in ('catchup','scheduler')
              for _,_,_,owner,lease,until,kind in runs))
    check(len(set(row[3] for row in runs))<=1)
    return [dict(run_id=r[0],source_id=r[1],started=r[2],expires=r[5]) for r in runs]

def stage(receipts,seed,priority):
    root=Path(os.environ["PROJECT_TEST_TEMP"]).resolve(strict=True)
    check(root.parent==project/"temp" and root.name.startswith("run-"))
    previous=receipts/"pre-cap"
    s=state()
    check(s["phase"]=="staging" and str(main.stat().st_ino)==s["original"])
    offline()
    def save(name,data):
        (receipts/name).write_text(json.dumps(data,indent=2))
    with closing(sqlite3.connect(main.as_uri()+"?mode=rw",uri=True)) as db:
        check(db.execute("pragma wal_checkpoint(truncate)").fetchone()[0]==0)
        leases=resumable(db)
        check(not leases or s.get("resume") is True)
        save("leases.json",leases)
    before=verify(main,s["archive"])
    save("before-cap.json",before)
    backup["snapshot"](main,seed,previous)
    pair=root/"pair"
    save("latest-restore.json",backup["materialize"](previous,pair,None,True))
    path=root/"trial.db"
    (pair/"original.db").rename(path)
    raw=root/"raw.db"
    (pair/"raw.db").rename(raw)
    def bind(m,a):
        with closing(sqlite3.connect(path)) as db:
            check(db.execute("pragma journal_mode=delete").fetchone()[0]=="delete")
            check(db.execute("update raw_archive_binding set main_path=?,archive_path=?",(str(m),str(a))).rowcount==1)
            db.commit()
    bind(path,raw)
    os.environ["OLA_STOPPED"]="1"
    os.environ["OLA_RESUMABLE"]=json.dumps(sorted(r["run_id"] for r in leases))
    runpy.run_path(str(here/"compact-atlas.py"))["compact"](path,receipts/"migration.json")
    subprocess.run(["node",str(here/"verify-capacity.mjs"),"--priority",priority],
        env=dict(os.environ,TRIAL=str(path)),check=True,cwd=project)
    shutil.copyfile(root/"samples.json",receipts/"before-cutover.json")
    runpy.run_path(str(here/"audit-capacity.py"))["compare"](previous/"original.db",path,receipts/"audit.json")
    bind(main,archive)
    after=verify(path,s["archive"])
    check(after==before)
    check(state()==s)
    with closing(sqlite3.connect(main.as_uri()+"?mode=rw",uri=True)) as db:
        check(db.execute("pragma wal_checkpoint(truncate)").fetchone()[0]==0)
    for file in [path,main]:
        check(not any(Path(str(file)+suffix).exists() for suffix in ("-wal","-shm","-journal")))
    offline()
    save("staged.json",dict(before=before,after=after,bytes=path.stat().st_size,sha256=digest(path),
        original_sha256=digest(main),trial=str(path)))

if __name__=="__main__":
    op=sys.argv[1]
    if op=="stage":stage(Path(sys.argv[2]),Path(sys.argv[3]),sys.argv[4])
    elif op=="recover":recover()
    elif op=="leases":
        with closing(sqlite3.connect(main.as_uri()+"?mode=ro",uri=True)) as db:
            print(len(resumable(db)))
    elif op=="identify":
        print(json.dumps(dict(original=str(main.stat().st_ino),
              archive=sqlite3.connect(main.as_uri()+"?mode=ro",uri=True).execute("select archive_id from raw_archive_binding").fetchone()[0])))
    elif op=="inspect":
        offline()
        print(json.dumps(verify(main,state()["archive"],True)))
    else:raise ValueError(op)
