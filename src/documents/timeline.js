import { createHash, randomUUID } from "node:crypto";
import { CapabilityError } from "../contracts/consumer.js";
import { topicCatalog, TOPIC_VERSION } from "../atlasClassification.js";
import { projectionStatus, catalogObjects, reportedAnnouncementInstant } from "./projection.js";

const fail = () => { throw new CapabilityError(400,"invalid_filter","Invalid timeline filter or cursor"); };
const missing = () => { throw new CapabilityError(404,"not_found","Record not found"); };
const arrays = ["topics","objects","groups","exclude","sources"];
const keys = [...arrays,"q","from","to","mode","domain","language","type","status","active","upcoming"];
function filters(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k=>!keys.includes(k))) fail();
  const result = {};
  for (const k of keys) {
    let v = input[k];
    if (v === undefined) continue;
    if (arrays.includes(k)) {
      if (typeof v === "string") v = v.split(",");
      const maxItems = k==="topics" ? topicCatalog.length : 114;
      if (!Array.isArray(v) || v.length > maxItems || v.some(x=>typeof x !== "string" || !x.trim() || x.length>200)) fail();
      if (!v.length) continue;
      v = [...new Set(v.map(x=>x.trim()))].sort();
      if (["groups","topics"].includes(k) && v.some(id=>!topicCatalog.some(t=>id===(k==="groups"?t.groupId:t.id)))) fail();
    } else if (["active","upcoming"].includes(k)) {
      if (![true,false,"true","false"].includes(v)) fail();
      v = String(v)==="true";
    } else {
      if (typeof v !== "string" || !v.trim() || v.length>200) fail();
      v = v.trim();
      if (k==="mode" && !["all","events","leads"].includes(v)) fail();
      if (k==="from" || k==="to") {
        if (!/(?:Z|[+-]\d\d:\d\d)$/.test(v) || !Number.isFinite(Date.parse(v))) fail();
        v = new Date(v).toISOString();
      }
    }
    result[k] = v;
  }
  if (result.from && result.to && result.from>=result.to) fail();
  return result;
}
function watch(row) {
  if (!row) missing();
  return {id:row.id,name:row.name,filters:JSON.parse(row.filters),muted:!!row.muted,createdAt:row.created_at,updatedAt:row.updated_at};
}
function findWatch(db,id) {
  return watch(db.prepare("SELECT * FROM personal_watches WHERE id=?").get(id));
}
export function writeWatch(db,{method,id,body}) {
  const now = new Date().toISOString();
  if (method==="DELETE") return {deleted:!!db.prepare("DELETE FROM personal_watches WHERE id=?").run(id).changes};
  const {name,muted} = body;
  if (method==="POST") {
    id = randomUUID();
    db.prepare("INSERT INTO personal_watches VALUES(?,?,?,?,?,?)").run(id,name,JSON.stringify(body.filters),+muted,now,now);
  } else if (!db.prepare("UPDATE personal_watches SET name=?,filters=?,muted=?,updated_at=? WHERE id=?")
    .run(name,JSON.stringify(body.filters),+muted,now,id).changes) return null;
  return {item:findWatch(db,id)};
}

export function timelineCapabilities(context,now) {
  const db = context.store.db, usage = context.config?.contentUsageContext || "unreviewed";
  return {
    watches:()=>({items:db.prepare("SELECT * FROM personal_watches ORDER BY updated_at DESC,id").all().map(watch)}),
    async saveWatch({method,id,body}) {
      if (method!=="DELETE") {
        if (typeof body?.name!=="string" || !body.name.trim() || body.name.length>80 ||
            (body.muted!==undefined && typeof body.muted!=="boolean")) fail();
        body = {name:body.name.trim(),filters:filters(body.filters),muted:body.muted??false};
      }
      const job = {method,id,body};
      const result = context.collector?.writeWatch ? await context.collector.writeWatch(job) : writeWatch(db,job);
      if (!result || result.deleted===false) missing();
      return result;
    },
    topics() {
      const index = projectionStatus(db), groups = new Map();
      for (const {id,name,groupId,groupName} of topicCatalog) {
        if (!groups.has(groupId)) groups.set(groupId,{id:groupId,name:groupName,topics:[]});
        groups.get(groupId).topics.push({id,name});
      }
      return {version:TOPIC_VERSION,index,groups:[...groups.values()],objects:catalogObjects(db,index.activeVersion,usage)};
    },
    timeline:input=>page(db,usage,now(),input),
    timelineDetail:({documentId})=>{
      const index = projectionStatus(db);
      if (db.prepare("SELECT 1 FROM topic_changes WHERE version=? AND document_id=? AND prior IS NULL").get(index.activeVersion,documentId))
        throw new CapabilityError(409,"snapshot_changed","Revision pending. Refresh the timeline");
      const item = entry(db,index.activeVersion,usage,documentId,now());
      const revisions = [];
      const eventChanges = item.eventId ? db.prepare(`SELECT sequence,story_version AS version,
        change_type AS changeType, verification_status AS verification, created_at AS recordedAt,
        json_extract(current_state_json,'$.lifecycle') lifecycle, evidence_ids_json
        FROM story_updates WHERE event_id=? ORDER BY sequence`).all(item.eventId)
        .map(({evidence_ids_json,...row})=>({...row,evidenceIds:JSON.parse(evidence_ids_json)})) : [];
      const ids = new Set([...item.evidence.map(e=>e.documentId),...eventChanges.flatMap(c=>c.evidenceIds)]);
      for (const id of ids) {
        for (const table of ["topic_history","topic_projection"]) {
          const rows = db.prepare(`SELECT version,document_id documentId, revision,title,url,source_id sourceId,published_at publishedAt,
            coalesce(observed_at,classified_at) observedAt,claims_json,coalesce(revision_hash,content_hash) contentHash,
            raw_fetch_id rawFetchId FROM ${table} WHERE version IN (SELECT version FROM topic_build) AND document_id=? AND (usage_context IS NULL OR usage_context=?)`)
            .all(id,usage);
          for (const {claims_json,...row} of rows) revisions.push({...row,claims:JSON.parse(claims_json)});
        }
      }
      // A rules-only rebuild can produce the same source observation in
      // several versions. Preserve distinct evidence and A -> B -> A edits.
      const observations = new Map();
      for (const row of revisions.sort((a,b)=>a.revision-b.revision)) {
        const key = JSON.stringify([row.documentId,row.rawFetchId,row.observedAt,row.contentHash,row.title,row.url,row.claims]);
        const prior = observations.get(key);
        if (prior?.version === row.version) observations.set(key+"-"+row.revision,row);
        else if (!prior || row.version===index.activeVersion) observations.set(key,row);
      }
      return {item,eventChanges,revisions:[...observations.values()].sort((a,b)=>a.observedAt.localeCompare(b.observedAt)||a.revision-b.revision)};
    }
  };
}

const mappedEvent = `(SELECT min(ee.event_id) FROM event_evidence ee JOIN events e ON e.id=ee.event_id
    WHERE ee.document_id=p.document_id AND ee.supports=1 AND e.publication_status='published')`;
const visible = " (p.usage_context IS NULL OR p.usage_context=?) ";
function entry(db,version,usage,id,at,eventId) {
  const p = db.prepare(`SELECT p.*,s.name,s.attribution,d.first_seen_at,d.last_seen_at,d.summary,
    CASE json_type(d.raw_metadata_json,'$.rights')
      WHEN 'object' THEN json_extract(d.raw_metadata_json,'$.rights')
      WHEN 'text' THEN json_object('notice',json_extract(d.raw_metadata_json,'$.rights')) END rights,json_extract(d.raw_metadata_json,'$.evidence_kind') evidenceKind,
    json_extract(d.raw_metadata_json,'$.original_url') originalUrl,
    json_extract(d.raw_metadata_json,'$.original_verified') originalVerified,
    json_extract(d.raw_metadata_json,'$.reported_announcement_at') reportedAnnouncementAt,
    json_extract(d.raw_metadata_json,'$.time_precision') timePrecision,
    coalesce(json_extract(d.raw_metadata_json,'$.original_timestamp'),json_extract(d.raw_metadata_json,'$.source_timestamp')) sourceTimestamp,
    json_extract(d.raw_metadata_json,'$.weekly_refresh_unchanged') weeklyRefreshUnchanged,
    (SELECT domain FROM document_domains WHERE document_id=p.document_id ORDER BY confidence DESC,domain LIMIT 1) domain
    FROM topic_projection p JOIN documents d ON d.id=p.document_id JOIN sources s ON s.id=p.source_id
    WHERE p.version=? AND p.document_id=? AND ${visible}`).get(version,id,usage);
  if (!p) missing();
  if (eventId===undefined) eventId = db.prepare(`SELECT ee.event_id FROM event_evidence ee JOIN events ev ON ev.id=ee.event_id
    WHERE ee.document_id=? AND ee.supports=1 AND ev.publication_status='published' ORDER BY ee.event_id LIMIT 1`).get(id)?.event_id??null;
  const e = eventId && db.prepare("SELECT * FROM events WHERE id=?").get(eventId);
  // Start from the one event. ORDER BY p.document_id otherwise encourages
  // a scan of every projected article for each event in a page.
  const evidence = e ? db.prepare(`SELECT p.document_id documentId,p.source_id sourceId,p.url,ee.evidence_role role,ee.supports,
      json_extract(d.raw_metadata_json,'$.evidence_kind') evidenceKind,json_extract(d.raw_metadata_json,'$.original_url') originalUrl,
      json_extract(d.raw_metadata_json,'$.original_verified') originalVerified, json_extract(d.raw_metadata_json,'$.reported_announcement_at') reportedAnnouncementAt
      FROM event_evidence ee CROSS JOIN topic_projection p ON ee.document_id=p.document_id
      CROSS JOIN documents d ON d.id=p.document_id
      WHERE ee.event_id=? AND p.version=? AND ${visible} ORDER BY ee.document_id`).all(eventId,version,usage)
    : [{documentId:id,sourceId:p.source_id,url:p.url,evidenceKind:p.evidenceKind,originalUrl:p.originalUrl,originalVerified:p.originalVerified,reportedAnnouncementAt:p.reportedAnnouncementAt}];
  const rights = JSON.parse(p.rights||"null");
  const cancelled = e?.lifecycle==="cancelled" || e?.verification_status==="retracted";
  const claims = JSON.parse(p.claims_json).map(c=>{
    const withdrawn = cancelled || c.status==="withdrawn";
    return {...c,active:withdrawn?false:c.startAt && c.endAt ? c.startAt<=at && at<c.endAt : null,
      upcoming:withdrawn?false:c.startAt?c.startAt>at:null};
  });
  const first = claims[0], topicEvidence = JSON.parse(p.topics_json);
  for (const link of evidence) link.originalVerified = link.originalVerified==null ? null : !!link.originalVerified;
  const dated = claims.filter(c=>c.startAt && c.status!=="withdrawn" && !cancelled);
  const bounded = dated.filter(c=>c.endAt);
  return {id:eventId||id,documentId:id,eventId,kind:e?"event":"lead",title:p.title,
    summary:rights?.verbatim_lead_text??(rights?.local_summary_allowed===false?null:p.summary),url:p.url,sourceId:p.source_id,sourceName:p.name,
    weeklyRefreshUnchanged:p.weeklyRefreshUnchanged==null?null:!!p.weeklyRefreshUnchanged,
    rights,attribution:p.attribution,language:p.language,domain:e?.primary_domain??p.domain,
    sortAt:p.sort_at,sortBasis:p.published_at?"published":
      reportedAnnouncementInstant(p.reportedAnnouncementAt,p.timePrecision)===p.sort_at?"reported_announcement":"first_seen",
    timePrecision:p.timePrecision,sourceTimestamp:p.sourceTimestamp,reportedAnnouncementAt:p.reportedAnnouncementAt,
    publishedAt:p.published_at,firstSeenAt:p.first_seen_at,lastCheckedAt:p.last_seen_at,
    topics:topicEvidence.map(t=>t.id),topicEvidence,objects:JSON.parse(p.objects_json),unknownReason:p.unknown_reason,
    status:cancelled?"withdrawn":e?.verification_status==="corrected"?"corrected":first?.status??e?.lifecycle??"unknown",verification:e?.verification_status??null,
    type:first?.type??e?.event_type??null,effectiveFrom:first?.effectiveFrom??null,effectiveTo:first?.effectiveTo??null,
    active:bounded.length?bounded.some(c=>c.startAt<=at && c.endAt>at):null,
    upcoming:dated.length?dated.some(c=>c.startAt>at):null,claims,evidence};
}


// Seek on the winning document in each event, after matching all filters.
// The projection sequence excludes later inserts even when their dateline is old.
function page(db,usage,now,input={}) {
  const {limit=30,cursor,watchId,...requested}=input;
  const size=Number(limit);
  if (!Number.isInteger(size)||size<1||size>100) fail();
  const f=filters(watchId ? {...findWatch(db,watchId).filters,...requested} : requested);
  const index=projectionStatus(db), version=index.activeVersion;
  const scope=createHash("sha256").update(JSON.stringify([version,usage,watchId,f])).digest("base64url");
  let boundary=index.ready?index.cursor:(db.prepare("SELECT cursor FROM topic_build WHERE active=1").get()?.cursor??0), at=now, last=null;
  if (cursor) {
    if (typeof cursor!=="string" || cursor.length>4096) fail();
    let data;
    try { data=JSON.parse(Buffer.from(cursor,"base64url")); } catch { fail(); }
    if (data?.scope!==scope || !Number.isSafeInteger(data.boundary) || data.boundary>boundary ||
        typeof data.sort!=="string" || typeof data.id!=="string" || !Number.isFinite(Date.parse(data.at))) fail();
    boundary=data.boundary; at=data.at; last=data;
  }
  const args=[version,boundary,usage];
  const where=["p.version=?","p.revision<=?",visible,
    "p.document_id NOT IN (SELECT c.document_id FROM topic_changes c WHERE c.version=? AND c.prior IS NULL)"];
  args.push(version);
  function add(sql,...values) { where.push(sql); args.push(...values); }
  const any=values=>values.map(()=>"?").join(",");
  if (f.sources) add(`p.source_id IN (${any(f.sources)})`,...f.sources);
  if (f.language) add("p.language=?",f.language);
  if (f.from) add("p.sort_at>=?",f.from);
  if (f.to) add("p.sort_at<?",f.to);
  if (f.domain) add("p.document_id IN (SELECT document_id FROM document_domains WHERE domain=?)",f.domain);
  for (const ids of [f.topics,f.groups && topicCatalog.filter(t=>f.groups.includes(t.groupId)).map(t=>t.id)]) {
    if (ids) add(`p.document_id IN (SELECT document_id FROM topic_links WHERE version=? AND topic_id IN (${any(ids)}))`,version,...ids);
  }
  if (f.objects) add(`p.document_id IN (SELECT document_id FROM object_links WHERE version=? AND object_id IN (${any(f.objects)})
    UNION SELECT document_id FROM document_entity_mentions WHERE entity_id IN (${any(f.objects)}))`,version,...f.objects,...f.objects);
  if (f.mode==="events") add("m.event_id IS NOT NULL");
  if (f.mode==="leads") add("m.event_id IS NULL");
  const text=!!(f.q||f.exclude);
  // For an unrestricted search, walk the document table once in physical
  // order instead of fetching every article in hashed document-ID order.
  // Current projection titles and URLs mirror documents for non-dirty rows.
  // During a rebuild the prior version can differ, so use its own fields.
  const fullText = text && !f.sources && !f.objects && !f.topics && !f.groups
    && !f.type && !f.domain && !f.from && !f.to && f.active===undefined && f.upcoming===undefined;
  const sequential = fullText && index.ready;
  const splitScan = fullText && !index.ready && f.q && !f.exclude && !/[\r\n]/.test(f.q);
  if (splitScan) {
    // During a rebuild the article may have been amended. Scan the old
    // projection for title/URL and read large excerpts in physical order.
    // A single-line needle cannot straddle the field separators.
    add(`(instr(lower(p.title||char(10)||coalesce(p.url,'')),lower(?))>0 OR
      p.document_id IN (SELECT d.id FROM documents d NOT INDEXED WHERE
        instr(lower(coalesce(d.summary,'')||char(10)||coalesce(d.body_excerpt,'')),lower(?))>0))`,f.q,f.q);
  } else if (text) {
    const title=sequential?"d.title":"p.title", url=sequential?"d.canonical_url":"p.url";
    const haystack=`lower(${title}||char(10)||coalesce(d.summary,'')||char(10)||coalesce(d.body_excerpt,'')||char(10)||coalesce(${url},''))`;
    const tests=[], words=[];
    if(f.q){tests.push(`instr(${haystack},lower(?))>0`);words.push(f.q);}
    for(const word of f.exclude||[]){tests.push(`instr(${haystack},lower(?))=0`);words.push(word);}
    const match=tests.join(" AND ");
    add(sequential ? `p.document_id IN (SELECT d.id FROM documents d NOT INDEXED WHERE ${match})` : match,...words);
  }
  const clauses=["c.version=p.version","c.document_id=p.document_id"], values=[];
  if(f.type){clauses.push("c.type=?");values.push(f.type);}
  if(f.status){clauses.push("c.status=?");values.push(f.status);}
  const timed=f.upcoming!==undefined||f.active!==undefined;
  if(timed) {
    add("NOT EXISTS(SELECT 1 FROM events WHERE id=m.event_id AND (lifecycle='cancelled' OR verification_status='retracted'))");
    clauses.push("c.status!='withdrawn'");
    if(f.upcoming!==undefined){clauses.push("c.effective_from"+(f.upcoming?">?":"<=?"));values.push(at);}
    if(f.active!==undefined){
      clauses.push("c.effective_from IS NOT NULL AND c.effective_to IS NOT NULL AND "+(f.active?"":"NOT ")+"(c.effective_from<=? AND c.effective_to>?)");
      values.push(at,at);
    }
  }
  if (clauses.length>2) {
    let sql=`EXISTS(SELECT 1 FROM claim_links c WHERE ${clauses.join(" AND ")})`;
    if(!timed){
      const event=["id=m.event_id"];
      if(f.type){event.push("event_type=?");values.push(f.type);}
      if(f.status){event.push("(lifecycle=? OR verification_status=?)");values.push(f.status,f.status);}
      sql+=" OR EXISTS(SELECT 1 FROM events WHERE "+event.join(" AND ")+")";
      if(f.status==="unknown"&&!f.type) sql+=" OR (m.event_id IS NULL AND p.claims_json='[]')";
    }
    add("("+sql+")",...values);
  }
  // A later insert cannot enter this snapshot. If a previous match was revised
  // or reassigned, refuse to silently continue on a different result set.
  // Resolve only the selected evidence for narrow requests.
  const narrow = f.sources || f.objects || f.topics || f.groups || f.type || timed || text;
  if (timed) add("p.document_id IN (SELECT document_id FROM claim_links WHERE version=? AND effective_from IS NOT NULL)",version);
  else if (f.type) add(`p.document_id IN (SELECT document_id FROM claim_links WHERE version=? AND type=?
    UNION SELECT ee.document_id FROM events e JOIN event_evidence ee ON ee.event_id=e.id
      WHERE e.event_type=? AND ee.supports=1 AND e.publication_status='published')`,version,f.type,f.type);
  // Event-only reads start from evidence and seek the corresponding projection.
  // All-mode searches can reject unmatched text before touching event tables.
  const eventsOnly = f.mode==="events" && !narrow;
  const needJoin = f.mode==="events" || f.mode==="leads" || timed || f.status || f.type;
  const join = eventsOnly ? `(
      SELECT ee.document_id,min(ee.event_id) event_id FROM event_evidence ee JOIN events e ON e.id=ee.event_id
      WHERE ee.supports=1 AND e.publication_status='published' GROUP BY ee.document_id
    ) m CROSS JOIN topic_projection p ON m.document_id=p.document_id`
    : needJoin ? `LEFT JOIN event_evidence m ON m.document_id=p.document_id AND m.event_id=${mappedEvent}` : "";
  const hasIndex = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND tbl_name='topic_projection' AND name=?").get(name);
  const ordered = !narrow && !eventsOnly && hasIndex("timeline_order");
  const bySource = f.sources && hasIndex("topic_by_source");
  const scan = bySource ? "INDEXED BY topic_by_source" : ordered ? "INDEXED BY timeline_order" : "";
  const query=`
    SELECT p.document_id id,p.sort_at sort,${needJoin?"m.event_id":mappedEvent} eid,p.revision
    FROM ${eventsOnly?join:`topic_projection p ${scan} ${join}`}
    ${text&&!sequential&&!splitScan?"CROSS JOIN documents d ON d.id=p.document_id":""} WHERE ${where.join(" AND ")}
    ORDER BY ${ordered?"":"+"}p.sort_at DESC,p.document_id DESC`;
  const rows=[], seen=new Set(), hash=createHash("sha256");
  let total=0, rest=0;
  const matches=db.prepare(query);
  matches.setReturnArrays(true);
  for (const [id,sort,eid,revision] of matches.iterate(...args)) {
    hash.update(eid===null ? "["+revision+",null]" : JSON.stringify([revision,eid]));
    if (eid && seen.has(eid)) continue;
    if (eid) seen.add(eid);
    total++;
    if (last && (sort>last.sort || (sort===last.sort && id>=last.id))) continue;
    rest++;
    if(rows.length<size) rows.push({id,sort,eid});
  }
  const fingerprint=hash.digest("base64url");
  if(last && last.fingerprint!==fingerprint) throw new CapabilityError(409,"snapshot_changed","Refresh from the first page");
  const items=rows.map(r=>entry(db,version,usage,r.id,at,r.eid));
  const remaining=rest-rows.length, end=rows.at(-1);
  const nextCursor=remaining?Buffer.from(JSON.stringify({scope,boundary,at,fingerprint,sort:end.sort,id:end.id})).toString("base64url"):null;
  return {items,total,remaining,nextCursor,snapshot:at,index};
}
