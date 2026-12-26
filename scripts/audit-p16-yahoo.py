"""Read-only audit of selected Yahoo RSS metadata and same-source observations."""
from pathlib import Path
import sqlite3
import os
import json
import hashlib
import re
import html
import sys
import collections


def reader(path):
    c = sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)
    c.execute("PRAGMA query_only=ON")
    c.execute("PRAGMA temp_store=MEMORY")
    c.execute("BEGIN")
    return c


db = reader(Path(sys.argv[1]))
archive_id, archive_path = db.execute("SELECT archive_id,archive_path FROM raw_archive_binding").fetchone()
raw = reader(Path(archive_path))
assert raw.execute("SELECT archive_id FROM raw_archive_identity").fetchone() == (archive_id,)
get = "SELECT CAST(payload_text AS BLOB) FROM raw_payloads WHERE digest=?"
source = "yahoo-tw-international"
cutoff = sys.argv[2]
stats = collections.Counter()
urls = set()
titles = {}
rejected = set()
missing = []
runs = db.execute("""SELECT r.id,r.started_at,r.failed_count,r.document_count,f.payload_digest,r.upstream_item_count,
    r.intentionally_skipped_count, r.inserted_count,r.updated_count FROM source_runs r LEFT JOIN raw_fetch_records f
    ON r.id=f.source_run_id WHERE r.source_id=? AND r.started_at<=? AND r.status='partial' ORDER BY r.started_at""",(source,cutoff))
for rid,ts,fail,docs,digest,items,skips,added,updated in runs:
    stats["runs"] += 1
    stats["failed"] += fail
    stats["accepted"] += docs
    stats["insertions"] += added
    stats["updates"] += updated
    if not digest:
        missing.append(rid)
        continue
    data, = raw.execute(get,(digest,)).fetchone()
    assert hashlib.sha256(data).hexdigest() == digest
    feed = json.loads(data)
    assert feed["representation"] == "publisher_feed_metadata"
    stats["digestVerified"] += 1
    stats["archived"] += len(feed["items"])
    stats["unrepresented"] += items-skips-len(feed["items"])
    assert len(feed["items"]) == docs
    urls.update(item["link"] for item in feed["items"])
    rejected.update(item["link"] for item in feed.get("unresolved",[]) if item.get("link"))
    if len(feed.get("unresolved",[])) < fail:
        stats["withoutRejectedIdentity"] += fail-len(feed.get("unresolved",[]))
obs = {row[0] for row in db.execute("SELECT discovered_url FROM document_observations WHERE source_id=?", (source,))}
stats["uniqueAcceptedLinks"] = len(urls)
stats["linksWithoutObservation"] = len(urls-obs)
stats["uniqueUnresolvedLinks"] = len(rejected)
stats["sinceObserved"] = len(rejected & obs)
if len(sys.argv)>3:
    # Only compare exact URLs. Stock-target XML alone cannot prove inclusion in the international feed.
    aliases = [v for v in sys.argv[3:]]
    for digest, in db.execute("""SELECT DISTINCT payload_digest FROM raw_fetch_records WHERE source_id='yahoo-tw-stock-news'
        AND fetched_at>='2026-12-21' AND fetched_at<=? AND payload_digest IS NOT NULL AND payload_truncated=0""",(cutoff,)):
        data, = raw.execute(get,(digest,)).fetchone()
        assert hashlib.sha256(data).hexdigest() == digest
        stats['relatedPayloadsChecked'] += 1
        if not any(alias.encode() in data for alias in aliases):
            continue
        for block in re.findall(r'<item\b[^>]*>(.*?)</item>',data.decode(),re.I|re.S):
            link = re.search(r'<link>([^<>]+)</link>',block)
            title = re.search(r'<title>(.+?)</title>',block,re.S)
            if link and any(html.unescape(link[1]).endswith(a) for a in aliases):
                stats['relatedCandidates'] += 1
                if title:
                    stats['relatedTitles'] += 1
report = dict(cutoff=cutoff,stats=dict(stats),missing=missing,missingObservationIds=sorted(
    hashlib.sha256(u.encode()).hexdigest() for u in urls-obs))
print(stats)
(Path(os.environ['PROJECT_TEST_TEMP'])/'yahoo.json').write_text(json.dumps(report,indent=2))
