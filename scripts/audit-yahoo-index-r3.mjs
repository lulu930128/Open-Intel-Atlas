// Private read-only evidence. Never persist sitemap titles or unmatched video URLs.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
import { verificationRoot } from "./lib/verification-output.mjs";
import { parseFeedItems, readTag } from "../src/atlasParsers.js";
import { cleanText, contentHash } from "../src/core/utils.js";
import { openAtlasStore } from "../src/atlasStore.js";

const feed = "https://tw.stock.yahoo.com/rss?category=intl-markets";
const index = "https://tw.news.yahoo.com/video-sitemap-index.xml";
const source = "yahoo-tw-international";
const days = Array.from({length:6},(_,i)=>`2026-12-${21+i}`);
const save = (name, obj) => writeFileSync(join(verificationRoot(), name), JSON.stringify(obj,null,2), {flag:"wx"});
function utc(value) {
  return /(?:Z|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}

export function videoRows(xml) {
  assert.match(xml,/<\/urlset>/i);
  return [...xml.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)].map(([,raw])=>{
    const loc=cleanText(readTag(raw,"loc"),0);
    const title=cleanText(readTag(raw,"video:title"),0);
    return {linkHash:loc?contentHash(loc):null, at:utc(readTag(raw,"video:publication_date")),
      titleHash:title?contentHash(title):null};
  });
}

async function capture() {
  const requests=[];
  async function read(url) {
    if(requests.length) await pause(1700);
    const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{Accept:"application/xml, application/rss+xml, text/xml, */*"}});
    if(!response.ok) throw new Error(`Yahoo HTTP ${response.status} at ${url}`);
    const xml=await response.text();
    requests.push({url,at:new Date().toISOString(),sha256:contentHash(xml),bytes:Buffer.byteLength(xml)});
    return xml;
  }
  const xml=await read(index);
  const available=new Set([...xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc>/gi)].map(m=>cleanText(m[1],0)));
  const daily=[];
  for(const day of days) {
    const url=`https://tw.news.yahoo.com/video-sitemap-${day}.xml`;
    const listed=available.has(url);
    const rows=videoRows(await read(url));
    assert.ok(rows.length);
    daily.push({day,listed,rows});
    console.log(day,listed,rows.length);
  }
  const videos=new Set(daily.flatMap(group=>group.rows.map(r=>r.linkHash)));
  const rss=await read(feed);
  const items=parseFeedItems(rss).map(item=>{
    const linkHash=contentHash(item.link);
    return {linkHash,at:utc(item.publishedAt),hasTitle:!!item.title,
      ...(videos.has(linkHash)?{link:item.link}:{})};
  });
  assert.ok(items.length);
  save("capture.json",{requests,daily,items});
  console.log("RSS",items.length,"same URL",items.filter(i=>i.link).length);
}

function mapByLink(rows) {
  const index=new Map();
  for (const row of rows) {
    if (!row.linkHash) continue;
    if (!index.has(row.linkHash)) index.set(row.linkHash, []);
    index.get(row.linkHash).push(row);
  }
  return index;
}

export function exactVideos(capture, items) {
  const index=mapByLink(capture.daily.flatMap(day=>day.rows));
  const matches=[];
  for (const item of items) {
    const candidates=index.get(item.linkHash);
    if (!candidates) continue;
    const times=candidates.filter(row=>row.at && row.at===item.at && row.titleHash);
    matches.push({...item,confirmed:times.length===1 && candidates.length===1,
      exactDates:times.length,entries:candidates.length});
  }
  return matches;
}

export function aggregate() {
  return {runs:0,verified:0,upstream:0,accepted:0,failed:0,skipped:0,unidentified:0,
    exactFeedDigestRuns:0,exactFeedRejectedOccurrences:0,links:new Map(),acceptedVideoHits:0,
    acceptedVideoLinks:new Map(),unverifiedVideoMatches:0,recoveredIdentities:new Map()};
}

export function auditRun(group, capture, row, archive) {
  assert.equal(archive.representation,"publisher_feed_metadata");
  assert.equal(archive.items.length,row.document_count);
  assert.equal(row.upstream_item_count,row.document_count+row.failed_count+row.intentionally_skipped_count);
  group.runs++;
  group.verified++;
  group.upstream+=row.upstream_item_count;
  group.accepted+=archive.items.length;
  group.failed+=row.failed_count;
  group.skipped+=row.intentionally_skipped_count;
  group.unidentified+=row.failed_count-(archive.unresolved||[]).filter(i=>i.link).length;
  const accepted=archive.items.map(item=>({linkHash:contentHash(item.link),at:utc(item.publishedAt),link:item.link}));
  for(const item of accepted) group.links.set(item.linkHash,item.link);
  for(const video of exactVideos(capture,accepted)) {
    if(video.confirmed) {
      group.acceptedVideoHits++;
      group.acceptedVideoLinks.set(video.linkHash,video);
    } else group.unverifiedVideoMatches++;
  }
  // Absence from the archive is not a rejected URL. Require the original
  // decoded feed digest, matching counts, and every retained entry to agree.
  if (archive.decoded_feed_sha256 !== capture.requests.at(-1).sha256) return;
  group.exactFeedDigestRuns++;
  if (!row.failed_count || row.intentionally_skipped_count || capture.items.length!==row.upstream_item_count) return;
  const acceptedByUrl=mapByLink(accepted);
  const missing=capture.items.filter(item=>!acceptedByUrl.has(item.linkHash));
  if (missing.length!==row.failed_count || acceptedByUrl.size!==accepted.length ||
      mapByLink(capture.items).size!==capture.items.length ||
      capture.items.some(item=>acceptedByUrl.has(item.linkHash) && acceptedByUrl.get(item.linkHash)[0].at!==item.at)) return;
  for(const video of exactVideos(capture,missing)) {
    if(!video.confirmed || video.hasTitle) continue;
    group.exactFeedRejectedOccurrences++;
    group.recoveredIdentities.set(video.linkHash,video);
  }
}

function observations(db) {
  const observed = new Set(db.prepare("SELECT DISTINCT discovered_url FROM document_observations WHERE source_id=?")
    .all(source).map(row=>row.discovered_url));
  const lookup=db.prepare("SELECT id,published_at FROM documents WHERE canonical_url=?");
  return {
    observed,
    inspect(item) {
      const docs=lookup.all(item.link);
      return {sameFeed:observed.has(item.link),anyDocument:docs.length>0,
        sameUtc:docs.some(d=>d.published_at===item.at)};
    }
  };
}

function replay(input,snapshot,main,cutoff) {
  const capture=JSON.parse(readFileSync(input,"utf8"));
  assert.equal(utc(cutoff),cutoff);
  assert.deepEqual(capture.daily.map(day=>day.day),days);
  assert.equal(capture.requests[0].url,index);
  assert.equal(capture.requests.at(-1).url,feed);
  for(const item of capture.items) if(item.link) assert.equal(contentHash(item.link),item.linkHash);
  const frozen=new DatabaseSync(pathToFileURL(resolve(snapshot)).href+"?immutable=1&mode=ro",{readOnly:true});
  const live=openAtlasStore(resolve(main),{readOnly:true});
  try {
    for(const db of [frozen, live.db]) db.exec("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN");
    const binding="SELECT archive_id FROM raw_archive_binding WHERE singleton=1";
    assert.equal(frozen.prepare(binding).get().archive_id,live.db.prepare(binding).get().archive_id);
    assert.equal(live.externalRaw.status().available,true);
    const bytes=live.db.prepare("SELECT atlas_raw_bytes(?) AS payload");
    const groups={priorPartial:aggregate(),snapshotPartial:aggregate(),snapshotSuccess:aggregate()};
    const evidence=[];
    const rows=frozen.prepare(`SELECT r.id,r.started_at,r.status,r.failed_count,r.document_count,r.upstream_item_count,
      r.intentionally_skipped_count,f.payload_digest,f.payload_truncated,f.request_url,f.http_status
      FROM source_runs r LEFT JOIN raw_fetch_records f ON f.source_run_id=r.id AND f.source_id=r.source_id
      WHERE r.source_id=? AND r.status IN ('partial','success') ORDER BY r.started_at`).all(source);
    assert.equal(new Set(rows.map(row=>row.id)).size,rows.length);
    for(const row of rows) {
      assert.equal(row.http_status,200);
      assert.equal(row.request_url,feed);
      assert.equal(row.payload_truncated,0);
      const payload=Buffer.from(bytes.get(row.payload_digest).payload);
      assert.equal(contentHash(payload.toString("utf8")),row.payload_digest);
      const archive=JSON.parse(payload);
      const partial=row.status==="partial";
      auditRun(partial?groups.snapshotPartial:groups.snapshotSuccess,capture,row,archive);
      if(partial && row.started_at<=cutoff) auditRun(groups.priorPartial,capture,row,archive);
      evidence.push({id:row.id,at:row.started_at,status:row.status,failed:row.failed_count,
        archived:row.document_count,sha256:row.payload_digest,decodedFeedHash:archive.decoded_feed_sha256});
    }
    const past=observations(frozen), current=observations(live.db);
    const check=item=>({...item,snapshot:past.inspect(item),current:current.inspect(item)});
    const summary={};
    for(const [key,stats] of Object.entries(groups)){
      const {links,acceptedVideoLinks,recoveredIdentities,...counts}=stats;
      summary[key]={...counts,uniqueAccepted:links.size,
        missingObservations:[...links.values()].filter(link=>!past.observed.has(link)).map(contentHash),
        acceptedVideos:[...acceptedVideoLinks.values()].map(check),provenRejections:[...recoveredIdentities.values()].map(check),
        unidentifiedRemaining:stats.unidentified-stats.exactFeedRejectedOccurrences};
    }
    const matches=exactVideos(capture,capture.items).map(check);
    const videos=mapByLink(capture.daily.flatMap(d=>d.rows));
    const overlap=(links)=>[...links].filter(url=>url && videos.has(contentHash(url))).length;
    const report={source,cutoff,at:new Date().toISOString(),snapshotLastRun:rows.at(-1)?.started_at,
      days:capture.daily.map(day=>({date:day.day,listed:day.listed,count:day.rows.length})),
      videos:capture.daily.reduce((total,d)=>total+d.rows.length,0),distinctVideoLinks:videos.size,
      observationOverlap:{snapshot:overlap(past.observed),current:overlap(current.observed)},
      latest:capture.requests.at(-1),
      rssItems:capture.items.length,matches,summary};
    save("runs.json",evidence);
    save("report.json",report);
    console.log(JSON.stringify({videos:report.videos,summary,latest:matches.map(({link,...data})=>data)},(k,v)=>k==="link"?undefined:v));
  } finally {frozen.close();live.close();}
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  if(process.argv[2]==="capture") await capture();
  else if(process.argv[2]==="replay" && process.argv.length===7) replay(...process.argv.slice(3));
  else throw new Error("Expected capture or replay <capture.json> <snapshot.db> <original main> <cutoff UTC>");
}
