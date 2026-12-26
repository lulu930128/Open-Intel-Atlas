from pathlib import Path
import time,sqlite3,json
import sys
v=Path(sys.argv[1]).resolve()
def reader(path):return sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)
p=Path("data/db/atlas.sqlite").resolve()
m=reader(p)
aid,mp,ap=m.execute("select archive_id,main_path,archive_path from raw_archive_binding").fetchone()
assert Path(mp)==p and aid==json.loads((v/'pre112/verified.json').read_text())['archive_id']
a=reader(Path(ap))
assert a.execute("select archive_id from raw_archive_identity").fetchone()==(aid,)
assert not a.in_transaction and not m.in_transaction
for step in range(150):
 if not m.execute("select 1 from source_runs where status='running' limit 1").fetchone():break
 time.sleep(.1)
(v/'readers.ok').write_text(json.dumps(m.execute("select source_id,started_at,lease_expires_at from source_runs join source_schedule_state using(source_id) where status='running'").fetchall()))
for i in range(420):
 if (v/'post.json').exists():break
 time.sleep(1)
a.close()
m.close()
