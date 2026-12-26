from pathlib import Path
import sqlite3,sys,json,hashlib
v=Path(sys.argv[1]).resolve()
p=Path('data/db/atlas.sqlite').resolve()
def reader(f):
 c=sqlite3.connect(f.as_uri()+'?mode=ro',uri=True)
 c.execute("PRAGMA query_only=ON")
 c.execute("PRAGMA temp_store=MEMORY")
 c.execute("BEGIN")
 return c
c=reader(p)
prior=json.loads((v/'pre112/verified.json').read_text())
c.execute("attach database ? as old",((v/'pre112'/prior['original']).as_uri()+'?mode=ro',))
aid,mp,ap=c.execute('select archive_id,main_path,archive_path from main.raw_archive_binding').fetchone()
assert aid==prior['archive_id'] and Path(mp)==p
ext=reader(Path(ap))
assert ext.execute('select archive_id from raw_archive_identity').fetchone()[0]==aid
report={}
def one(sql):return c.execute(sql).fetchone()[0]
first=dict(c.execute("select id,first_seen_at from old.documents not indexed"))
report['snapshotFirstSeenChanged']=0
for k,stamp in c.execute("select id,first_seen_at from main.documents not indexed"):
 if k in first and first.pop(k)!=stamp:report['snapshotFirstSeenChanged']+=1
report['snapshotIdsMissing']=len(first)
report['oldRawRefsMissing']=one('select count(*) from (select id,payload_digest from old.raw_fetch_records except select id,payload_digest from main.raw_fetch_records)')
report['priorVersionMissing']=one("""select count(*) from (select document_id,revision,content_hash from old.topic_projection where version='1.1.1'
 except select document_id,revision,content_hash from main.topic_projection where version='1.1.1'
 except select document_id,revision,content_hash from main.topic_history where version='1.1.1')""")
report['claimErrors']=one("""select count(*) from main.claim_links l join main.topic_projection p using(version,document_id)
 where l.version='1.1.2' and (l.type is not json_extract(p.claims_json,'$['||l.ordinal||'].type')
 or l.status is not json_extract(p.claims_json,'$['||l.ordinal||'].status')
 or l.effective_from is not json_extract(p.claims_json,'$['||l.ordinal||'].startAt')
 or l.effective_to is not json_extract(p.claims_json,'$['||l.ordinal||'].endAt'))""")
report['watchesEqual']=not one('select exists(select * from old.personal_watches except select * from main.personal_watches) or exists(select * from main.personal_watches except select * from old.personal_watches)')
report['gdacs']=[]
for id,t,digest in c.execute("select id,fetched_at,payload_digest from main.raw_fetch_records where source_id='gdacs-events' order by fetched_at desc limit 3"):
 b=ext.execute("select cast(payload_text as blob) from raw_payloads where digest=?",(digest,)).fetchone()[0]
 report['gdacs'].append(dict(id=id,t=t,sha256=digest,verified=hashlib.sha256(b).hexdigest()==digest))
print(report)
(v/'history.json').write_text(json.dumps(report,indent=2))
c.close();ext.close()
