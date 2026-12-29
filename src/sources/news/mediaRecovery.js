import { canonicalizeUrl, contentHash, parseJson } from "../../core/utils.js";
import { parseFeedItems } from "../../atlasParsers.js";
import { normalizeDocumentMedia, applyEffectiveMediaPolicy } from "../../documents/media.js";
import { recoverArticleMedia } from "../../documents/mediaMetadata.js";
import { feedMedia, presidentMedia, presidentExcluded } from "./feedMedia.js";

const president = "tw-president-office-news";
const rss = /^(?:bbc-(?:business|world-rss)$|cna-|ltn-|yahoo-tw-|ttv-latest$)/;
const feedSource = source => rss.test(source.id) || source.mediaPolicy?.allowed_origins?.includes("feed");
const after = (now, ms) => new Date(Date.parse(now)+ms).toISOString();
const fields = "d.id,d.source_id,d.external_id,d.canonical_url,d.raw_fetch_id,d.last_seen_at";

export function articleDocument(doc) {
  // The Executive Yuan feed supplies two slashes before the UUID.
  if (doc.source_id !== "tw-executive-yuan-news") return doc;
  return {...doc,canonical_url:doc.canonical_url?.replace("/Page/9277F759E41CCD91//","/Page/9277F759E41CCD91/")};
}

function decode(source,raw) {
  if (!raw || raw.payload_truncated || !raw.payload_text) return {reason:"raw_unavailable"};
  const text = raw.payload_text;
  if (raw.payload_digest && contentHash(text)!==raw.payload_digest) return {reason:"digest_mismatch"};
  let items,revision;
  if (source.id===president) items=JSON.parse(text);
  else if (/^\s*\{/.test(text)) {
    const data=JSON.parse(text);
    if (data.representation!=="publisher_feed_metadata" || !data.items?.some(i=>i.media?.length))
      return {reason:"metadata_only"};
    items=data.items;
    revision=data.media_revision;
  } else {
    // A channel icon does not establish an item image.
    if (!/<(?:media:(?:content|thumbnail)|enclosure|img)\b|<link\s+[^>]*rel=["\x27]enclosure["\x27]|&lt;img\b/i.test(text)) return {reason:"feed_no_image"};
    items=parseFeedItems(text);
  }
  const byLink=new Map();
  for (const item of items) {
    const url=canonicalizeUrl(source.id===president ? item.URL : item.link);
    if (url) byLink.set(url,byLink.has(url)?null:item);
  }
  return {byLink,revision};
}

// Never promote a stored candidate by editing its policy. Reconstruct the
// evidence from the document's own bound original and use the current adapter.
export function recoverArchivedMedia(source,doc,read,now,cache=new Map()) {
  if (!source?.enabled) return {reason:"disabled"};
  const article=source.mediaArticleRule && source.mediaPolicy.default_display_policy==="remote_embed";
  if (source.id!==doc.source_id) return {reason:"wrong_source"};
  if (source.id!==president && !feedSource(source))
    return {reason:article?"article_pending":"no_reviewed_origin"};
  if (!doc.raw_fetch_id) return {reason:"raw_unavailable"};
  let decoded=cache.get(doc.raw_fetch_id);
  if (!decoded) {
    const raw=read(doc.raw_fetch_id,doc.source_id);
    if (!raw || raw.source_id!==doc.source_id || raw.id!==doc.raw_fetch_id) return {reason:"raw_unavailable"};
    try { decoded=decode(source,raw); } catch { return {reason:"raw_invalid"}; }
    if (cache.size>=64) cache.delete(cache.keys().next().value);
    cache.set(doc.raw_fetch_id,decoded);
  }
  if (decoded.reason) return decoded;
  const item=decoded.byLink.get(doc.canonical_url);
  if (!item) return {reason:"no_unique_link"};
  const official=source.id===president;
  const images=official?presidentMedia(item):feedMedia(source,item);
  if (!images.length) {
    if (official && article && Array.isArray(item.Images) && !item.Images.length && !presidentExcluded(item))
      return {reason:"article_pending"};
    return {reason:(official?item.Images:item.media)?.length?"excluded":"feed_no_image"};
  }
  const media=normalizeDocumentMedia(source,images,doc.id,now);
  return {media,reason:!media.length?"quality_rejected":
    media.some(m=>m.display_policy==="remote_embed")?"archive_embed":"candidate_only"};
}

export function createMediaRecovery(store,registry,http,options={}) {
  const db=store.db, cache=new Map();
  const sources=new Map(registry.all.map(s=>[s.id,s]));
  const revision=contentHash(JSON.stringify(["media-2",...registry.all
    .filter(s=>feedSource(s)||s.mediaArticleRule).map(s=>[s.id,s.enabled,s.mediaPolicy])]));
  const records=db.prepare("SELECT r.id,r.source_id,r.payload_text,f.payload_digest,r.payload_truncated FROM raw_fetches r JOIN raw_fetch_records f ON f.id=r.id WHERE r.id=? AND r.source_id=?");
  const read=(id,sourceId)=>records.get(id,sourceId);
  // Business moved from RSS originals to compact metadata. Some documents
  // now point only to the latter. Keep the corroborating raw ID separately,
  // never relink a document, borrow a World item or synthesize a source run.
  let business;
  function olderBusiness(source,d,now) {
    if (!business) {
      const byArticle=new Map();
      const xml=db.prepare(`SELECT id FROM raw_fetch_records WHERE source_id='bbc-business'
        AND request_url='https://feeds.bbci.co.uk/news/business/rss.xml'
        AND http_status=200 AND content_type LIKE '%xml%' AND payload_truncated=0 ORDER BY fetched_at DESC`);
      for (const {id} of xml.iterate()) {
        const bundle=decode(source,read(id,source.id));
        for (const [url,item] of bundle.byLink||[]) {
          if (item?.id && item.media?.length && !byArticle.has(url)) byArticle.set(url,{id,guid:item.id});
        }
      }
      business=byArticle;
    }
    const match=business.get(d.canonical_url);
    if (match && d.external_id===match.guid) {
      const r=recoverArchivedMedia(source,{...d,raw_fetch_id:match.id},read,now,cache);
      if (r.media?.length) return {...r,original:match.id};
    }
  }
  const state=db.prepare("SELECT last_row FROM media_progress WHERE singleton=1 AND revision=?");
  const advance=db.prepare("INSERT OR REPLACE INTO media_progress VALUES(1,?,?)");
  const next=db.prepare(`SELECT d.rowid seq,${fields} FROM documents d WHERE d.rowid>? ORDER BY d.rowid LIMIT 96`);
  const save=db.prepare("INSERT OR REPLACE INTO media_recovery VALUES(?,?,?,?,?)");
  const existing=db.prepare("SELECT * FROM document_media WHERE document_id=? AND source_id=? AND is_representative=1");
  const visible=(d,s)=>applyEffectiveMediaPolicy(existing.get(d.id,d.source_id),s.mediaPolicy)?.display_policy==="remote_embed";
  const pending=db.prepare("SELECT reason,checked_at,due_at,attempts FROM media_recovery WHERE document_id=?");
  const failed=db.prepare(`SELECT 1 FROM document_media m JOIN media_failure f ON f.media_id=m.id
    WHERE m.document_id=? LIMIT 1`);
  function needsReplay(d,source) {
    const row=pending.get(d.id);
    if (!row) return true;
    // Preserve stale-URL reports, leases and retry budgets. Only a newer
    // source review can reopen terminal metadata from a previous policy.
    if (row.due_at || !source.enabled || failed.get(d.id) ||
        ["withdrawn","alternate","failed_terminal","browser_retry","await_fresh_feed"].includes(row.reason)) return false;
    const policy=source.mediaPolicy;
    if (row.attempts) return source.mediaArticleRule && policy?.default_display_policy==="remote_embed"
      && row.checked_at<policy.reviewed_at
      && ["article_not_authorized","article_no_image","article_invalid_metadata","changed_during_fetch"].includes(row.reason);
    const prior=existing.get(d.id,d.source_id);
    return prior ? prior.policy_version!==policy?.version || (prior.display_policy!=="remote_embed" &&
      policy?.default_display_policy==="remote_embed") : row.checked_at<policy?.reviewed_at;
  }
  const due=db.prepare(`SELECT ${fields},d.title,d.summary,d.raw_metadata_json,r.reason,r.attempts,r.due_at
    FROM media_recovery r INDEXED BY media_due CROSS JOIN documents d ON d.id=r.document_id
    LEFT JOIN media_throttle t ON t.source_id=d.source_id
    LEFT JOIN source_schedule_state s ON s.source_id=d.source_id
    LEFT JOIN source_recovery sr ON sr.source_id=d.source_id
    WHERE r.due_at<=? AND (t.next_at IS NULL OR t.next_at<=?) AND s.lease_owner IS NULL
      AND (s.backoff_until IS NULL OR s.backoff_until<=?)
      AND (sr.provider_retry_at IS NULL OR sr.provider_retry_at<=?)
      AND (sr.local_retry_at IS NULL OR sr.local_retry_at<=?) ORDER BY r.due_at LIMIT 1`);
  const defer=db.prepare(`INSERT INTO media_throttle VALUES(?,?) ON CONFLICT(source_id)
    DO UPDATE SET next_at=max(next_at,excluded.next_at)`);
  const interrupted=new Map();

  // A syndicated entry is usable only for a confirmed same-publisher
  // observation of the exact document. Keep the owning feed and its raw ID.
  let editionCheck=true;
  const editions=db.prepare(`SELECT ${fields},d.title,d.published_at,o.source_id edition,o.raw_fetch_id original
    FROM documents d CROSS JOIN document_observations o ON o.document_id=d.id
    JOIN media_recovery r ON r.document_id=d.id
    WHERE d.source_id IN ('yonhap-politics','yonhap-local','yonhap-society','yonhap-international')
      AND d.publisher_key='yna.co.kr' AND d.external_id=d.canonical_url
      AND o.discovered_url=d.canonical_url AND o.source_id<>d.source_id
      AND o.observed_at>d.last_seen_at AND o.raw_fetch_id IS NOT NULL
      AND json_extract(d.raw_metadata_json,'$.media_review') IS NULL
      AND r.attempts=0 AND r.due_at IS NULL AND (r.reason IN ('metadata_only','edition_recheck') OR
        (r.reason='edition_unmatched' AND r.checked_at<o.observed_at))
      AND NOT EXISTS (SELECT 1 FROM document_media m LEFT JOIN media_failure f ON f.media_id=m.id
        WHERE m.document_id=d.id AND (f.media_id IS NOT NULL OR m.policy_reason IS NOT 'Edition superseded'))
      AND o.id=(SELECT z.id FROM document_observations z WHERE z.document_id=d.id
        AND z.source_id LIKE 'yonhap-%' ORDER BY z.observed_at DESC,z.id DESC LIMIT 1)
    LIMIT 32`);
  function scanEditions(now) {
    if (!editionCheck && !store.editionChanged) return false;
    const batch=editions.all();
    store.transaction(()=>{
      for (const d of batch) {
        const owner=sources.get(d.source_id),other=sources.get(d.edition);
        const policy=owner?.mediaPolicy;
        if (!owner?.enabled || !other?.enabled || !/^yonhap-(politics|local|society|international)$/.test(d.edition)
            || owner.attribution!==other.attribution || !policy?.version ||
            JSON.stringify(policy)!==JSON.stringify(other.mediaPolicy)) {
          save.run(d.id,"edition_unmatched",0,null,now);
          continue;
        }
        const result=recoverArchivedMedia(other,{...d,source_id:d.edition,raw_fetch_id:d.original},read,now,cache);
        const decoded=cache.get(d.original), item=decoded?.byLink?.get(d.canonical_url);
        if (!result.media?.length || decoded.revision!==policy.version ||
            item?.link!==d.canonical_url || item.title!==d.title || !d.published_at || item.publishedAt!==d.published_at) {
          save.run(d.id,"edition_unmatched",0,null,now);
          continue;
        }
        const media=normalizeDocumentMedia(owner,feedMedia(owner,item),d.id,now);
        if (!media.length) { save.run(d.id,"edition_unmatched",0,null,now); continue; }
        store.upsertDocumentMedia(d.id,d.source_id,media,now,{archive:true});
        db.prepare("INSERT OR REPLACE INTO media_original VALUES(?,?)").run(d.id,d.original);
        save.run(d.id,visible(d,owner)?"edition_embed":"edition_candidate",0,null,now);
      }
    });
    editionCheck=batch.length===32;
    store.editionChanged=false;
    return batch.length>0;
  }

  function scan(now) {
    if (scanEditions(now)) return true;
    if (!state.get(revision)) store.transaction(()=>{
      // Revisit the cursor in small transactions, without deleting global
      // results or reopening unchanged feeds on every policy revision.
      advance.run(revision,0);
    });
    let cursor=state.get(revision).last_row;
    const batch=next.all(cursor);
    if (!batch.length) return false;
    const changes=[], start=performance.now();
    for (const d of batch) {
      const source=sources.get(d.source_id);
      if (source && (feedSource(source)||source.mediaArticleRule) && needsReplay(d,source)) {
        let result=visible(d,source)?{reason:"already_visible"}:
          recoverArchivedMedia(source,d,read,now,cache);
        if (source.id==="bbc-business" && result.reason==="metadata_only")
          result=olderBusiness(source,d,now)||result;
        changes.push([d,result]);
      }
      cursor=d.seq;
      if (performance.now()-start>=12) break;
    }
    store.transaction(()=>{
      for (const [d,r] of changes) {
        if (r.media?.length) store.upsertDocumentMedia(d.id,d.source_id,r.media,now,{archive:true});
        if (r.media?.length) db.prepare("INSERT OR REPLACE INTO media_original VALUES(?,?)").run(d.id,r.original||d.raw_fetch_id);
        save.run(d.id,r.reason,0,r.reason==="article_pending"?now:null,now);
      }
      advance.run(revision,cursor);
    });
    return true;
  }

  async function refresh(now) {
    const d=due.get(now,now,now,now,now);
    if (!d) return;
    const source=sources.get(d.source_id);
    if (d.reason==="failed_url" && (!source?.mediaArticleRule || (source.id===president && parseJson(d.raw_metadata_json,{}).image_count>0)) && source?.enabled && store.retryReportedMedia(d.id,now)) {
      save.run(d.id,"browser_retry",d.attempts,null,now);
      return true;
    }
    if (!source?.enabled || !source.mediaArticleRule || visible(d,source)) {
      // RSS re-observation belongs to its natural schedule, with all existing
      // validators and TTLs. A stale archived URL is never a successful retry.
      save.run(d.id,!source?.enabled?"disabled":visible(d,source)?"fresh_metadata":"await_fresh_feed",d.attempts,null,now);
      return true;
    }
    // Claim before yielding to HTTP. Interrupted work becomes due again.
    const lease=after(now,options.leaseMs||300000);
    store.transaction(()=>{
      save.run(d.id,"article_claimed",d.attempts,lease,now);
    });
    const start=performance.now();
    const result=await recoverArticleMedia({source,document:articleDocument(d),http,now});
    const finished=after(now,Math.ceil(performance.now()-start));
    store.transaction(()=>{
      const attempts=d.attempts+1;
      const poll=options.pollMs||5000, cap=options.maxBackoffMs||86400000;
      // Use the configured per-feed cadence only for explicit provider pressure.
      // A single deadline miss spends only this article's own transport budget.
      const providerBusy=result.httpStatus===429 || result.httpStatus===503;
      const base=providerBusy ? Math.max(60000,source.cadenceMs) : Math.max(poll,source.timeoutMs||3500);
      const backoff=after(finished,Math.min(cap,base*2**(attempts-1)));
      const providerAt=result.retryAfterAt ? new Date(result.retryAfterAt).toISOString() : null;
      const nextAt=providerAt>backoff ? providerAt : backoff;
      if (result.sourceWide) {
        const deadline=providerBusy?nextAt:providerAt;
        if (deadline>now) defer.run(d.source_id,deadline);
      }
      // Sustained transport errors slow this host only, never the news queue.
      const streak=result.retryable && !result.sourceWide ? (interrupted.get(source.id)||0)+1 : 0;
      interrupted.set(source.id,streak);
      if(streak>=2) defer.run(d.source_id,after(finished,Math.min(cap,base,poll*2**Math.min(8,streak-2))));
      if (pending.get(d.id)?.reason!=="article_claimed") return;
      const current=db.prepare("SELECT source_id,canonical_url,raw_fetch_id FROM documents WHERE id=?").get(d.id);
      if (current?.source_id!==d.source_id || current.canonical_url!==d.canonical_url || current.raw_fetch_id!==d.raw_fetch_id) {
        save.run(d.id,"changed_during_fetch",attempts,attempts<3?nextAt:null,now);
        return;
      }
      if (result.media.length) store.upsertDocumentMedia(d.id,d.source_id,result.media,now);
      const retry=result.retryable && attempts<3;
      const reason=result.retryable&&!retry?result.reason+"_exhausted":result.media.length&&!visible(d,source)?"failed_url":result.reason;
      save.run(d.id,reason,attempts,retry?nextAt:null,now);
    });
    return true;
  }
  return {scan,refresh};
}
