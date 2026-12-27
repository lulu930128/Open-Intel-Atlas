"""Tiny malformed, relocation and interruption fixtures under ProjectTestTemp."""
from pathlib import Path
from contextlib import closing
import hashlib,json,sqlite3,runpy,os,shutil,gzip

root=Path(os.environ["PROJECT_TEST_TEMP"]).resolve()
assert root.parent==Path(__file__).resolve().parents[1]/"temp"
ops=runpy.run_path(str(Path(__file__).with_name("backup-p16.py")))
seed=root/"seed"
seed.mkdir()
raw=seed/"raw.db"
main=root/"sample.db"
out=root/"checkpoint"
d=hashlib.sha256(b"entry").hexdigest()
with closing(sqlite3.connect(raw)) as db:
    db.executescript("create table raw_payloads(digest primary key,payload_text);create table raw_archive_identity(archive_id);insert into raw_archive_identity values('A');")
(seed/"verified.json").write_text(json.dumps({"raw.db":[raw.stat().st_size,ops["digest"](raw)],"archive_id":"A"}))
live=root/"raw.sqlite"
shutil.copyfile(raw,live)
with closing(sqlite3.connect(live)) as db:
    db.execute("insert into raw_payloads values (?,'entry')",(d,))
    db.commit()
with closing(sqlite3.connect(main)) as db:
    db.executescript("""create table raw_archive_binding(archive_id,main_path,archive_path);
        create table raw_payloads(digest);create table documents(id);create table schema_migrations(version);
        create table topic_build(version,cursor,active);insert into topic_build values ('test',1,1);""")
    db.execute("insert into raw_archive_binding values('A',?,?)",(str(main),str(live)))
    db.execute("insert into raw_payloads values(?)",(d,))
    db.commit()
ops["snapshot"](main,seed,out)
def denied(fn):
    try:fn()
    except (OSError,ValueError,sqlite3.DatabaseError):return
    raise AssertionError("should fail closed")
denied(lambda:ops["snapshot"](main,seed,out))
new=root/"new"
new.mkdir()
raw=raw.rename(new/"raw.db")
pair=root/"pair"
restore=lambda:ops["materialize"](out,pair,raw,True)
denied(lambda:ops["materialize"](out,pair,None,True))
denied(lambda:ops["materialize"](out,pair,live,True))
delta=out/"payloads.jsonl.gz"
data=delta.read_bytes()
delta.write_bytes(gzip.compress(json.dumps([d,"YWJj"]).encode()))
r=out/"verified.json"
receipt=r.read_bytes()
r.write_text(json.dumps(dict(json.loads(receipt),**{delta.name:[delta.stat().st_size,ops["digest"](delta)]})))
denied(restore)
assert not pair.exists() and not list(root.glob(".ola-restore-*"))
r.write_bytes(receipt)
delta.write_bytes(data)
assert restore()["added"]==1
denied(restore)
print("checkpoint rerun, missing, wrong seed, corrupted delta rollback, relocation, collision: passed")
