"""Queue the five explicitly approved sources on the existing local owner, once per installation switch."""
from pathlib import Path
import argparse
import sqlite3
import json
import time
import urllib.request
import datetime

parser=argparse.ArgumentParser()
parser.add_argument("receipt",type=Path)
parser.add_argument("--queue",action="store_true",required=True)
sources=("gdelt-doc","bea-gdp-calendar","bea-gdp-release","tw-dgbas-calendar","yahoo-tw-international")
parser.add_argument("--source",action="append",choices=sources)
args=parser.parse_args()
v=args.receipt
post=json.loads((v/"post.json").read_text(encoding="utf-8-sig"))
base="http://127.0.0.1:8790/api/v1/"
db=sqlite3.connect(Path("data/db/atlas.sqlite").resolve().as_uri()+"?mode=ro",uri=True)
db.execute("PRAGMA query_only=1")
db.row_factory=sqlite3.Row


def latest():
    row=db.execute("""SELECT id,status,source_id,trigger_kind,started_at,finished_at,http_status,upstream_item_count,
        failed_count,document_count,inserted_count,updated_count,catchup_from,catchup_to,error_type
        FROM source_runs WHERE source_id=? ORDER BY started_at DESC LIMIT 1""",(source,)).fetchone()
    return dict(row) if row else {}


def attempt():
    with urllib.request.urlopen(base+"runtime",timeout=5) as res:
        if json.load(res)["instance_id"]!=post["instance_id"]:
            raise RuntimeError("runtime changed")
    now=datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00","Z")
    run=latest()
    if run.get("started_at","")>=post["started_at"] or run.get("status")=="running":
        return "already scheduled"
    state=db.execute("SELECT provider_retry_at,local_retry_at FROM source_recovery WHERE source_id=?",(source,)).fetchone()
    if state and any(t and t>now for t in state):
        return "retry deadline"
    with (v/(source+"-requested.json")).open("x") as record:
        json.dump(dict(before=run,at=now),record)
    request=urllib.request.Request(base+"collect?source="+source,method="POST")
    with urllib.request.urlopen(request,timeout=15) as res:
        if res.status!=202:
            raise RuntimeError("expected scheduler")
        return json.load(res)["data"]["queued_sources"]


for source in dict.fromkeys(args.source or sources):
    result=attempt()
    print(source,result,flush=True)
    if result=="retry deadline":
        continue
    for _ in range(100):
        row=latest()
        if row.get("started_at","")>=post["started_at"] and row.get("status")!="running":
            break
        time.sleep(1)
    with (v/"scheduled.jsonl").open("a") as f:
        print(json.dumps(dict(request=result,run=row)),file=f)
    print(row,flush=True)
db.close()
