from pathlib import Path
import sqlite3,json,sys,hashlib,datetime,time
v=Path(sys.argv[1]).resolve()
db=sqlite3.connect(Path('data/db/atlas.sqlite').resolve().as_uri()+'?mode=ro',uri=True)
db.execute("PRAGMA query_only=1")
db.execute("PRAGMA temp_store=MEMORY")
db.row_factory=sqlite3.Row
def one(sql,args=()):return db.execute(sql,args).fetchone()[0]
def row(sql,args=()):
 x=db.execute(sql,args).fetchone()
 return dict(x) if x else None
def utc():return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00","Z")
def state():
 return {'at':utc(),'build':row('select version,active,processed,baseline,cursor,errors,last_error from topic_build where target=1'),
 'active':one('select version from topic_build where active=1'),'pending':one('select count(*) from topic_changes'),
 'due':one("select count(*) from source_schedule_state where next_due_at<?",(utc(),)),
 'running':one("select count(*) from source_runs where status='running'"),
 'sources':[dict(x) for x in db.execute("SELECT source_id,last_outcome,last_success_at,next_due_at,backoff_until FROM source_schedule_state WHERE source_id IN ('gdelt-doc','bea-gdp-calendar','bea-gdp-release','tw-dgbas-calendar','yahoo-tw-international')")]}
def watch():
 h=hashlib.sha256()
 for w in db.execute("select * from personal_watches order by id"):h.update(json.dumps(tuple(w)).encode())
 return h.hexdigest()
def dump(name,data):
 (v/name).write_text(json.dumps(data,indent=2),encoding="utf8")
mode=sys.argv[2]
if mode=='before':
 r=state()
 r['watchDigest']=watch()
 r['oldRows']=one("select count(*) from topic_projection where version='1.1.1'")
 r['gdacsRows']=one("select count(*) from documents where source_id='gdacs-events'")
 dump('before-state.json',r)
 print(r['build'],r['due'],r['running'])
 sys.exit(0)
post=json.loads((v/'post.json').read_text(encoding='utf-8-sig'))
if mode=='monitor':
 for i in range(600):
  r=state()
  with (v/'monitor.jsonl').open('a') as f:print(json.dumps(r),file=f)
  if i%6==0: print(r['at'],r['pending'],r['active'],r['running'],flush=True)
  if r['active']=='1.1.2' and not r['pending']:break
  time.sleep(3)
elif mode=='after':
 db.execute("BEGIN")
 r=state()
 prev=json.loads((v/'before-state.json').read_text())
 r['watchUnchanged']=watch()==prev['watchDigest']
 r['oldRows']=one("select count(*) from topic_projection where version='1.1.1'")
 r['newDocuments']=one("select count(*) from documents where first_seen_at>=?",(post['started_at'],))
 r['freshProjected']=one("select count(*) from documents d join topic_projection p on p.document_id=d.id and p.version='1.1.2' and d.content_hash=p.content_hash where first_seen_at>=?",(post['started_at'],))
 r['runs']=dict(db.execute("select status,count(*) from source_runs where started_at>=? group by status",(post['started_at'],)))

 dump('after.json' if not (v/'after.json').exists() else 'settled.json',r)
 print(r["build"],r["pending"],r["runs"])
db.close()
