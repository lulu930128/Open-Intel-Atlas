import { reportPublisher } from "../newsroom/storyGroups.js";
import { parseJson } from "../core/utils.js";
import { applyEffectiveMediaPolicy, projectMedia } from "./media.js";
import { bindReports, hasProgression, reportRelation, reportAliases, reportSet, taipeiDay } from "./readerStories.js";
import { readerHighlights } from "../atlasNewsroom.js";
import { recommendedPage } from "./readerRanking.js";
import { readerFilterCodes as categoryCodes } from "./readerCategories.js";
import { readerGeo, regionCodes, titleRegions } from "./readerGeo.js";
import { followSchema, officialReaderSource, readerOrigin, semanticSchema, readerEvidence, readerEventGate, readerReportSchema, unpack } from "./readerIndex.js";
import { createHash, randomUUID } from "node:crypto";
import { CapabilityError } from "../contracts/consumer.js";
import { topicCatalog, TOPIC_VERSION } from "../atlasClassification.js";
import { projectionStatus, catalogObjects, publicationDay, reportedAnnouncementInstant } from "./projection.js";

const fail = () => { throw new CapabilityError(400,"invalid_filter","Invalid timeline filter or cursor"); };
const missing = () => { throw new CapabilityError(404,"not_found","Record not found"); };
const arrays = ["topics","objects","groups","exclude","sources","regions"];
const keys = [...arrays,"q","from","to","mode","domain","language","type","status","active","upcoming","category","includeRelated"];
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
      if (k==="regions" && v.some(id=>!regionCodes.has(id))) fail();
      if (["groups","topics"].includes(k) && v.some(id=>!topicCatalog.some(t=>id===(k==="groups"?t.groupId:t.id)))) fail();
    } else if (["active","upcoming","includeRelated"].includes(k)) {
      if (![true,false,"true","false"].includes(v)) fail();
      v = String(v)==="true";
    } else {
      if (typeof v !== "string" || !v.trim() || v.length>200) fail();
      v = v.trim();
      if (k==="category" && !categoryCodes.has(v)) fail();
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

// Hydrate only the visible winners, including off-page highlights. An event's
// evidence and related reports never supply the image for another document.
function attachMedia(db, items) {
  if (!items.length) return;
  const ids = [...new Set(items.map(item => item.documentId))];
  const rows = db.prepare(`
    SELECT dm.*, s.media_policy_json FROM json_each(?) wanted
    CROSS JOIN document_media dm ON dm.document_id=wanted.value
    CROSS JOIN documents d ON d.id=dm.document_id AND d.source_id=dm.source_id
    CROSS JOIN sources s ON s.id=dm.source_id
    WHERE dm.is_representative=1 AND dm.display_policy='remote_embed' AND s.enabled=1
  `).all(JSON.stringify(ids));
  const images = new Map();
  for (const row of rows) {
    const effective = applyEffectiveMediaPolicy(row, parseJson(row.media_policy_json, {}));
    const image = projectMedia(effective);
    if (image?.id && image.display_policy === "remote_embed" && image.attribution?.trim()) images.set(row.document_id, image);
  }
  for (const item of items) {
    const image = images.get(item.documentId);
    if (image && image.source_id === item.sourceId) item.representative_media = image;
  }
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
    timeline(input) {
      const result = page(db,usage,now(),input);
      if (result.items) attachMedia(db, [...result.items, ...(result.highlights ?? [])]);
      if (!result.items || !Object.hasOwn(result,"focus")) return result;
      // R4 page evidence only. Neither a ready projection nor pagination
      // establishes the completeness of the upstream category.
      const items = result.items;
      return {...result, coverage:{
        scope:"reader_page", status:"unknown", category:input.category ?? null,
        returned:items.length, classified:items.filter(item=>item.categories?.length).length,
        warnings:result.index.ready ? ["QUERY_COVERAGE_UNKNOWN"] : ["INDEX_NOT_READY","QUERY_COVERAGE_UNKNOWN"]
      }};
    },
    // Keep canonical membership unchanged. Both Story profiles and the raw
    // Story resource follow these reversible edges through the same gate.
    storyWithRelations(storyId) {
      const story=context.store.getStory(storyId);
      if (!story || !readerReportSchema(db)) return story;
      const version=projectionStatus(db).activeVersion,at=now();
      const candidates=db.prepare(`SELECT p.document_id,p.event_id FROM story_documents sd
        JOIN reader_reports k ON k.document_id=sd.document_id AND k.version=?
        JOIN reader_rows p USING(version,document_id) WHERE sd.story_id=? AND
          ((k.paired=1${semanticSchema(db)?" OR k.cross_key IS NOT NULL":""}) AND k.origin IS NULL
          ${followSchema(db)?`OR k.follow_id IS NOT NULL OR EXISTS(SELECT 1 FROM reader_reports f
            WHERE f.version=k.version AND f.follow_id=k.document_id)`:""})`).all(version,storyId);
      const links=new Map();
      for (const {document_id:documentId,event_id:eventId} of candidates) {
        const id=eventId && db.prepare(`SELECT 1 FROM reader_reports WHERE version=? AND document_id=? AND origin IS NOT NULL`)
          .get(version,documentId) ? documentId : eventId??documentId;
        for (const step of storyTimeline(db,version,usage,at,{documentId,eventId,id})) {
          if (!step.storyId || step.storyId===storyId) continue;
          const key=JSON.stringify([documentId,step.documentId]);
          if (!links.has(key)) links.set(key,{document_id:documentId,related_story_id:step.storyId,
            related_document_id:step.documentId,source_id:step.sourceId,url:step.url,raw_fetch_id:step.rawFetchId,
            relation:step.relation,rule_version:step.ruleVersion,revision:step.revision});
        }
      }
      if (links.size) story.related_stories=[...links.values()];
      return story;
    },
    timelineDetail:({documentId})=>{
      const index = projectionStatus(db);
      if (db.prepare("SELECT 1 FROM topic_changes WHERE version=? AND document_id=? AND prior IS NULL").get(index.activeVersion,documentId))
        throw new CapabilityError(409,"snapshot_changed","Revision pending. Refresh the timeline");
      const item = entry(db,index.activeVersion,usage,documentId,now());
      attachMedia(db, [item]);
      const revisions = [];
      const eventChanges = item.eventId && item.id===item.eventId ? readerJournal(db,item.eventId) : [];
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
      const observations = new Map(), latest = new Map();
      for (const row of revisions.sort((a,b)=>a.revision-b.revision)) {
        const key = JSON.stringify([row.documentId,row.rawFetchId,row.observedAt,row.contentHash,row.title,row.url,row.claims]);
        // Collapse consecutive rule replays only, never A -> B -> A.
        const previous=latest.get(row.documentId);
        if(previous?.key===key) {
          if(row.version===index.activeVersion) observations.set(previous.seq,row);
        } else {
          latest.set(row.documentId,{key,seq:row.revision});
          observations.set(row.revision,row);
        }
      }
      return {item,eventChanges,storyTimeline:storyTimeline(db,index.activeVersion,usage,now(),item,eventChanges),revisions:[...observations.values()].sort((a,b)=>a.observedAt.localeCompare(b.observedAt)||a.revision-b.revision)};
    }
  };
}

const mappedEvent = `(SELECT min(ee.event_id) FROM event_evidence ee JOIN events e ON e.id=ee.event_id
    WHERE ee.document_id=p.document_id AND ee.supports=1 AND e.publication_status='published')`;
const visible = " (p.usage_context IS NULL OR p.usage_context=?) ";
function entry(db,version,usage,id,at,eventId,split) {
  const p = db.prepare(`SELECT p.*,s.name,s.attribution,d.event_key,d.first_seen_at,d.last_seen_at,d.summary,
    CASE json_type(d.raw_metadata_json,'$.rights')
      WHEN 'object' THEN json_extract(d.raw_metadata_json,'$.rights')
      WHEN 'text' THEN json_object('notice',json_extract(d.raw_metadata_json,'$.rights')) END rights,json_extract(d.raw_metadata_json,'$.evidence_kind') evidenceKind,
    json_extract(d.raw_metadata_json,'$.original_url') originalUrl,
    json_extract(d.raw_metadata_json,'$.original_verified') originalVerified,
    json_extract(d.raw_metadata_json,'$.reported_announcement_at') reportedAnnouncementAt,
    json_extract(d.raw_metadata_json,'$.time_precision') timePrecision,
    json_extract(d.raw_metadata_json,'$.publication_day') publicationDay,
    coalesce(json_extract(d.raw_metadata_json,'$.original_timestamp'),json_extract(d.raw_metadata_json,'$.source_timestamp')) sourceTimestamp,
    json_extract(d.raw_metadata_json,'$.weekly_refresh_unchanged') weeklyRefreshUnchanged,
    (SELECT domain FROM document_domains WHERE document_id=p.document_id ORDER BY confidence DESC,domain LIMIT 1) domain
    FROM topic_projection p JOIN documents d ON d.id=p.document_id JOIN sources s ON s.id=p.source_id
    WHERE p.version=? AND p.document_id=? AND ${visible}`).get(version,id,usage);
  if (!p) missing();
  if (eventId===undefined) eventId = db.prepare(`SELECT ee.event_id FROM event_evidence ee JOIN events ev ON ev.id=ee.event_id
    WHERE ee.document_id=? AND ee.supports=1 AND ev.publication_status='published' ORDER BY ee.event_id LIMIT 1`).get(id)?.event_id??null;
  const origin=readerOrigin({source_id:p.source_id,event_key:p.event_key,id});
  if (split===undefined && eventId && officialReaderSource(p.source_id)) {
    split=!!db.prepare(`SELECT 1 FROM event_evidence ee JOIN documents d ON d.id=ee.document_id
      WHERE ee.event_id=? AND ee.supports=1 AND coalesce(nullif(trim(d.event_key),''),d.id)<>? LIMIT 1`).get(eventId,origin);
  }
  const e = eventId && db.prepare("SELECT * FROM events WHERE id=?").get(eventId);
  // Start from the one event. ORDER BY p.document_id otherwise encourages
  // a scan of every projected article for each event in a page.
  const seekOrigin=split && readerReportSchema(db);
  const evidence = e ? db.prepare(`SELECT p.document_id documentId,p.source_id sourceId,p.url,ee.evidence_role role,ee.supports,
      json_extract(d.raw_metadata_json,'$.evidence_kind') evidenceKind,json_extract(d.raw_metadata_json,'$.original_url') originalUrl,
      json_extract(d.raw_metadata_json,'$.original_verified') originalVerified, json_extract(d.raw_metadata_json,'$.reported_announcement_at') reportedAnnouncementAt
      FROM ${seekOrigin?"reader_reports k INDEXED BY reader_origin CROSS JOIN event_evidence ee ON ee.document_id=k.document_id":"event_evidence ee"}
      CROSS JOIN topic_projection p ON ee.document_id=p.document_id
      CROSS JOIN documents d ON d.id=p.document_id
      WHERE ${seekOrigin?"k.version=? AND k.origin=? AND ":""}ee.event_id=? AND p.version=? AND ${visible}
        ${split?`AND coalesce(nullif(trim(d.event_key),''),d.id)=?
          AND p.sort_at<=? AND NOT EXISTS (SELECT 1 FROM topic_changes WHERE version=p.version AND document_id=p.document_id AND prior IS NULL)
          AND p.source_id IN (SELECT id FROM sources WHERE enabled=1)`:""}
      ORDER BY ee.document_id`).all(...(seekOrigin?[version,origin]:[]),eventId,version,usage,...(split?[origin,at]:[]))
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
  const day=publicationDay(p.publicationDay,p.timePrecision);
  const facets=version===TOPIC_VERSION && db.prepare("SELECT categories,direct,related FROM reader_rows WHERE document_id=? AND version=?").get(id,version);
  const places=facets && eventId && !split ? db.prepare("SELECT country_code FROM event_locations WHERE event_id=?").all(eventId) : [];
  const directRegions=facets ? [...new Set([...unpack(facets.direct),...readerGeo({locations:places}).directRegions])] : [];
  return {...(facets?readerEvidence(db,version,id):{}),categories:facets?unpack(facets.categories):[],directRegions,
    relatedRegions:facets?unpack(facets.related).filter(code=>!directRegions.includes(code)):[],
    titleRegions:titleRegions(p.title,p.source_id).filter(code=>directRegions.includes(code)),publicationDay:day,
    id:split?id:eventId||id,documentId:id,eventId,kind:e?"event":"lead",title:p.title,
    summary:rights?.verbatim_lead_text??(rights?.verbatim_lead===true?p.summary:rights?.requires_unmodified_display||rights?.local_summary_allowed===false?null:p.summary),url:p.url,sourceId:p.source_id,sourceName:p.name,
    weeklyRefreshUnchanged:p.weeklyRefreshUnchanged==null?null:!!p.weeklyRefreshUnchanged,
    rights,attribution:p.attribution,language:p.language,domain:e?.primary_domain??p.domain,
    sortAt:p.sort_at,sortBasis:p.published_at?"published":day && p.sort_at===day+"T00:00:00.000Z"?"publication_day":
      reportedAnnouncementInstant(p.reportedAnnouncementAt,p.timePrecision)===p.sort_at?"reported_announcement":"first_seen",
    timePrecision:p.timePrecision,sourceTimestamp:p.sourceTimestamp,reportedAnnouncementAt:p.reportedAnnouncementAt,
    publishedAt:p.published_at,firstSeenAt:p.first_seen_at,lastCheckedAt:p.last_seen_at,
    topics:topicEvidence.map(t=>t.id),topicEvidence,objects:JSON.parse(p.objects_json),unknownReason:p.unknown_reason,
    status:cancelled?"withdrawn":e?.verification_status==="corrected"?"corrected":first?.status??e?.lifecycle??"unknown",verification:split?null:e?.verification_status??null,
    type:first?.type??e?.event_type??null,effectiveFrom:first?.effectiveFrom??null,effectiveTo:first?.effectiveTo??null,
    active:bounded.length?bounded.some(c=>c.startAt<=at && c.endAt>at):null,
    upcoming:dated.length?dated.some(c=>c.startAt>at):null,claims,evidence};
}


// Seek on the winning document in each event, after matching all filters.
// The projection sequence excludes later inserts even when their dateline is old.
function page(db,usage,now,input={}) {
  if (input.reader===true || input.reader==="true" || input.category!==undefined || input.regions!==undefined ||
      input.includeRelated!==undefined || input.watchId==="all") return readerPage(db,usage,now,input);
  const {limit=30,cursor,watchId,reader=false,...requested}=input;
  if (![false,"false"].includes(reader)) fail();
  const size=Number(limit);
  if (!Number.isInteger(size)||size<1||size>100) fail();
  const saved=watchId ? findWatch(db,watchId).filters : null;
  if (saved?.category || saved?.regions || saved?.includeRelated) return readerPage(db,usage,now,input);
  const f=filters(saved ? {...saved,...requested} : requested);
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
  const {text,sequential,splitScan,timed,narrow}=conditions(f,version,at,index,add);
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


function conditions(f,version,at,index,add,reader=false,seekText=false) {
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
  const sequential = (reader || fullText) && index.ready;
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
    if (sequential && seekText) add(`EXISTS(SELECT 1 FROM documents d WHERE d.id=p.document_id AND ${match})`,...words);
    else add(sequential ? `p.document_id IN (SELECT d.id FROM documents d NOT INDEXED WHERE ${match})` : match,...words);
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
  return {text,sequential,splitScan,timed,narrow};
}

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const changed=()=>{throw new CapabilityError(409,"snapshot_changed","Refresh from the first page");};
function selection(value) {
  if (value===undefined) return null;
  if (typeof value==="string") value=value.split(",");
  if (!Array.isArray(value) || value.some(v=>typeof v!=="string" || !v || v.length>256)) fail();
  return [...new Set(value)].sort();
}

// Collapse simple legacy topic subscriptions into one indexed membership lookup.
// Expressions with more than one condition remain independent AND groups.
function subscriptionTopics(f) {
  if (Object.keys(f).length!==1) return null;
  return f.topics || (f.groups ? topicCatalog.filter(t=>f.groups.includes(t.groupId)).map(t=>t.id) : null);
}

function unionFilters(watches) {
  const list=[], topics=new Set();
  for (const {filters:raw,muted} of watches) {
    if (muted) continue;
    const f=filters(raw);
    const ids=subscriptionTopics(f);
    if (!ids) list.push(f);
    else for (const id of ids) topics.add(id);
  }
  if (topics.size) list.push({topics:[...topics]});
  return list;
}

// Run substring matching once, including on an epoch recheck. Stream in
// winner order, hashing every member (even losing evidence) in exactly the
// same format as group_concat(json_array(...)) used by existing cursors.
function searchPage(db,cte,args,last,size,recheck) {
  const after=last?"(sort_at,document_id)<(?,?)":"1";
  const stmt=db.prepare(cte+` SELECT document_id,event_id,grouping,sort_at,${after},
    ${recheck?"json_array(revision,grouping)":"NULL"} FROM eligible ORDER BY sort_at DESC,document_id DESC`);
  stmt.setReturnArrays(true);
  const rows=[], seen=new Set(), hash=createHash("sha256");
  let total=0;
  for (const [document_id,event_id,grouping,sort_at,inPage,member] of stmt.iterate(...args,...(last?[last.sort,last.id]:[]))) {
    if (recheck) {
      if (total) hash.update(",");
      hash.update(member);
    }
    if (grouping!==null) {
      if (seen.has(grouping)) continue;
      seen.add(grouping);
    }
    total++;
    if (inPage && rows.length<size) rows.push({document_id,event_id,sort_at});
    if (!recheck && rows.length===size) break;
  }
  if (!recheck) return {rows,total:last.total,fingerprint:last.fingerprint};
  const fingerprint=hash.digest("base64url");
  if (last && (last.fingerprint!==fingerprint || last.total!==total)) changed();
  return {rows,total,fingerprint};
}

// A published Event is still the gate for every row. Only its reader
// identity changes when the archive combined incompatible official keys.
function officialGroups(db,version,indexed,where,args) {
  const sources=db.prepare("SELECT id FROM sources").all().map(r=>r.id).filter(id=>officialReaderSource(id));
  const split=new Set(), aliases=new Map();
  if (!sources.length) return {split,aliases};
  const origin=indexed?"k.origin":"coalesce(nullif(trim(k.event_key),''),p.document_id)";
  const records=indexed
    ? "reader_reports k INDEXED BY reader_origin CROSS JOIN reader_rows p INDEXED BY reader_document ON p.version=k.version AND p.document_id=k.document_id"
    : "reader_rows p INDEXED BY reader_event CROSS JOIN documents k ON k.id=p.document_id";
  const base=`FROM ${records} WHERE p.event_id IS NOT NULL AND p.version=?
    AND ${indexed?"k.version=? AND k.origin IS NOT NULL":"p.source_id IN (SELECT value FROM json_each(?))"}`;
  const bindings=[version,indexed?version:JSON.stringify(sources)];
  const rows=indexed ? db.prepare(`SELECT event_ref event_id FROM reader_reports INDEXED BY reader_origin_event
    WHERE version=? AND event_ref IS NOT NULL GROUP BY event_ref
    HAVING min(origin)<>max(origin) OR (count(origin)>0 AND count(origin)<count(*))`).all(version)
    :db.prepare(`SELECT p.event_id ${base} GROUP BY p.event_id HAVING min(${origin})<>max(${origin})
      OR count(*)<>(SELECT count(*) FROM reader_rows x INDEXED BY reader_event
        WHERE x.event_id=p.event_id AND x.version=p.version)`).all(...bindings);
  for (const row of rows) split.add(row.event_id);
  if (!split.size) return {split,aliases};
  const ids=JSON.stringify([...split]);
  const duplicates=indexed ? db.prepare(`SELECT origin FROM reader_reports INDEXED BY reader_origin_event
    WHERE version=? AND event_ref IN (SELECT value FROM json_each(?)) AND origin IS NOT NULL
    GROUP BY event_ref,origin HAVING count(*)>1`).all(version,ids)
    :db.prepare(`SELECT ${origin} origin ${base} AND p.event_id IN (SELECT value FROM json_each(?))
      GROUP BY p.event_id,${origin} HAVING count(*)>1`).all(...bindings,ids);
  const repeated=duplicates.map(r=>r.origin);
  if (repeated.length) {
    const first=new Map();
    const matches=db.prepare(`SELECT p.document_id,p.event_id,${origin} origin ${base}
      AND ${origin} IN (SELECT value FROM json_each(?)) AND ${where.join(" AND ")}
      ORDER BY p.sort_at DESC,p.document_id DESC`);
    for (const row of matches.iterate(...bindings,JSON.stringify(repeated),...args)) {
      if (!split.has(row.event_id)) continue;
      const id=JSON.stringify([row.event_id,row.origin]);
      if (first.has(id)) aliases.set(row.document_id,first.get(id));
      else first.set(id,row.document_id);
    }
  }
  return {split,aliases};
}

// Full buckets can reuse the projection decision. Any incomplete bucket
// goes back through the newsroom using only currently authorized members.
function readerAliases(db,where,args,indexed,f,scope) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_reports'").get()) return new Map();
  const range=[], times=[];
  if (scope) {
    if (!scope.signatures.size && !scope.cross?.size) return new Map();
    range.push("k.signature IN (SELECT value FROM json_each(?))");
    times.push(JSON.stringify([...scope.signatures]));
  }
  if (f.from) {range.push("p.sort_at>=?");times.push(new Date(Date.parse(taipeiDay(f.from)+"T00:00:00+08:00")-2*86400000).toISOString());}
  if (f.to) {range.push("p.sort_at<?");times.push(new Date(Date.parse(taipeiDay(f.to)+"T00:00:00+08:00")+3*86400000).toISOString());}
  const pairs=db.prepare(`SELECT k.signature,p.document_id,p.event_id,p.sort_at,
    CASE WHEN p.event_id IS NOT NULL THEN NOT EXISTS(SELECT 1 FROM reader_rows peer INDEXED BY reader_event
      WHERE peer.event_id=p.event_id AND peer.version=p.version AND peer.document_id<>p.document_id) END event_single,${indexed?"k.hint":"NULL"} hint
    FROM reader_reports k INDEXED BY ${indexed?"reader_hint":"reader_pairs"}
    CROSS JOIN reader_rows p INDEXED BY ${indexed?"reader_link_check":"reader_document"} ON p.document_id=k.document_id AND p.version=k.version
    WHERE k.version=? AND k.paired=1 AND ${[...where,...range].join(" AND ")}
    ORDER BY p.sort_at DESC,p.document_id DESC`);
  const buckets=new Map(), aliases=new Map();
  for (const row of pairs.iterate(args[0],...args,...times)) {
    if (!buckets.has(row.signature)) buckets.set(row.signature,[]);
    buckets.get(row.signature).push(row);
  }
  const article=db.prepare(`SELECT source_id,publisher_key,title,canonical_url representative_url,
    published_at,summary FROM documents WHERE id=?`);
  const pending=[];
  for (const rows of buckets.values()) {
    if (rows.length<2) continue;
    const set=reportSet(rows);
    const hints=rows.map(r=>r.hint?.startsWith("[")?JSON.parse(r.hint):null);
    if (hints.every(h=>h?.[0]===set && rows.some(r=>r.document_id===h[1]))) {
      const links=new Map();
      rows.forEach((row,i)=>{
        const anchor=hints[i][1];
        if (!links.has(anchor)) links.set(anchor,[]);
        links.get(anchor).push(row);
      });
      for (const group of links.values()) bindReports(group,aliases);
    } else {
      for (const row of rows) pending.push({...row,...article.get(row.document_id)});
    }
  }
  for (const [id,anchor] of reportAliases(pending)) aliases.set(id,anchor);
  if (indexed && (!scope || scope.cross?.size) && semanticSchema(db)) {
    const extra=range.map(clause=>clause.replace("k.signature","k.cross_key"));
    const params=scope?[JSON.stringify([...scope.cross]),...times.slice(1)]:times;
    const edges=db.prepare(`SELECT k.cross_key,p.document_id,p.event_id,p.sort_at,
      CASE WHEN p.event_id IS NOT NULL THEN NOT EXISTS(SELECT 1 FROM reader_rows peer INDEXED BY reader_event
        WHERE peer.event_id=p.event_id AND peer.version=p.version AND peer.document_id<>p.document_id) END event_single
      FROM reader_reports k INDEXED BY reader_cross CROSS JOIN reader_rows p INDEXED BY reader_link_check
        ON p.document_id=k.document_id AND p.version=k.version
      WHERE k.version=? AND k.cross_key IS NOT NULL AND k.paired=0 AND ${[...where,...extra].join(" AND ")}
      ORDER BY k.cross_key,p.sort_at DESC,p.document_id DESC`);
    let previous;
    for (const row of edges.iterate(args[0],...args,...params)) {
      if (previous?.cross_key===row.cross_key && [row,previous].every(r=>!r.event_id || r.event_single)) {
        bindReports([previous,row],aliases);
      }
      previous=row;
    }
  }
  return aliases;
}

// Seek just the requested document/event IDs, applying the original predicates
// to each sibling. This also covers unrelated reports in a canonical event.
function matchingReports(db,where,args,ids) {
  if (!ids.size) return [];
  const selected=JSON.stringify([...ids]);
  return db.prepare(`WITH ids AS (SELECT value FROM json_each(?)),
    candidates AS (
      SELECT document_id FROM reader_rows INDEXED BY reader_document WHERE document_id IN ids
      UNION SELECT document_id FROM reader_rows INDEXED BY reader_event WHERE event_id IN ids
    ), members AS (SELECT p.document_id,p.event_id,p.sort_at,p.source_id,p.revision,p.version
      FROM candidates c CROSS JOIN reader_rows p INDEXED BY reader_document ON p.document_id=c.document_id
      WHERE ${where.join(" AND ")})
    SELECT * FROM members ORDER BY sort_at DESC,document_id DESC`).all(selected,...args);
}

// Narrow *candidate buckets*, never their evidence, when every active
// subscription has an indexed subject. An excluded ID may be outside the
// selected subject, so that scope still resolves the full aliases.
function subjectScope(db,version,f,watches) {
  const subscriptions=watches.filter(w=>!w.muted).map(w=>subscriptionTopics(filters(w.filters)));
  const topics=f.topics??(subscriptions.length && subscriptions.every(Boolean)?subscriptions.flat():null);
  if (!topics) return null;
  const signatures=new Set(),cross=new Set(), upgraded=semanticSchema(db);
  let official=false;
  const matches=db.prepare(`SELECT k.signature,k.origin${upgraded?",k.cross_key":""} FROM json_each(?) t
    CROSS JOIN topic_links l ON l.version=? AND l.topic_id=t.value
    CROSS JOIN reader_reports k ON k.version=l.version AND k.document_id=l.document_id
    WHERE k.paired=1 OR k.origin IS NOT NULL${upgraded?" OR k.cross_key IS NOT NULL":""}`);
  for (const row of matches.iterate(JSON.stringify([...new Set(topics)]),version)) {
    if (row.signature) signatures.add(row.signature);
    if (row.cross_key) cross.add(row.cross_key);
    if (row.origin) official=true;
  }
  return {signatures,official,cross};
}

// Reuse the Reader's authorized relationship set. Never persist a cross-story
// alias as evidence, or attribute a shared event update to a split alert.
// A legacy NWS evidence id can refer to successive unrelated alerts.
// Never attach today's headline to old observations contradicted by both
// the alert clock and the warning area. The durable feed stays lossless.
export function readerJournal(db,eventId) {
  const anchor=db.prepare(`SELECT story_id,evidence_ids_json,current_state_json
    FROM story_updates WHERE event_id=? ORDER BY sequence DESC LIMIT 1`).get(eventId);
  if (!anchor) return [];
  const ids=JSON.parse(anchor.evidence_ids_json);
  const latest=ids.some(id=>id.startsWith("doc:nws-alerts:")) && JSON.parse(anchor.current_state_json);
  const rows=db.prepare(`SELECT sequence,story_version version,change_type changeType,
    verification_status verification,created_at recordedAt,evidence_ids_json,story_id,
    event_severity severity,reason_codes_json,
    json_extract(current_state_json,'$.lifecycle') lifecycle,
    CASE WHEN ? THEN current_state_json END state
    FROM story_updates WHERE event_id=? ORDER BY sequence`);
  const result=[];
  let block;
  for (const {state,story_id,severity,reason_codes_json,evidence_ids_json,...row} of rows.iterate(latest?1:0,eventId)) {
    const evidenceIds=JSON.parse(evidence_ids_json);
    const old=state && JSON.parse(state);
    const displaced=old && story_id===anchor.story_id && evidenceIds.length===1 &&
      evidenceIds[0].startsWith("doc:nws-alerts:") && ids.includes(evidenceIds[0]) &&
      row.verification==="official_confirmed" &&
      ["story_updated","event_escalated","severity_changed"].includes(row.changeType) &&
      old.location?.id && latest.location?.id && old.location.id!==latest.location.id &&
      old.occurred_at && latest.occurred_at && old.occurred_at!==latest.occurred_at &&
      old.title && latest.title && old.title!==latest.title &&
      !/correct|retract|withdraw|evidence|verification|publication/i.test(reason_codes_json) &&
      !/\b(correct(ed|ion)?|retracted|withdrawn)\b/i.test(old.title);
    if (!displaced) {
      block=null;
      result.push({...row,evidenceIds});
      continue;
    }
    if (!block || block.evidenceIds[0]!==evidenceIds[0]) {
      block={...row,evidenceIds,historySummary:{storyId:story_id,count:0,
        firstSequence:row.sequence,firstVersion:row.version,firstRecordedAt:row.recordedAt,
        changes:{},severities:{},lifecycles:{}}};
      result.push(block);
    }
    const h=block.historySummary;
    h.count++;
    h.lastSequence=row.sequence;
    h.lastVersion=row.version;
    h.lastRecordedAt=row.recordedAt;
    for (const [counts,key] of [[h.changes,row.changeType],[h.severities,severity],[h.lifecycles,row.lifecycle]])
      counts[key]=(counts[key]??0)+1;
  }
  return result;
}

function storyTimeline(db,version,usage,at,item,journal) {
  if (version!==TOPIC_VERSION || !readerReportSchema(db)) return [];
  const gate=readerEventGate(at);
  const where=["p.version=?",visible,"p.eligible=1","p.sort_at<=?",gate.sql,
    "p.source_id IN (SELECT id FROM sources WHERE enabled=1)",
    "NOT EXISTS (SELECT 1 FROM topic_changes WHERE version=p.version AND document_id=p.document_id AND prior IS NULL)"];
  const args=[version,usage,at,...gate.values];
  const split=item.eventId && item.id!==item.eventId;
  const meta=db.prepare("SELECT * FROM reader_reports WHERE version=? AND document_id=?").get(version,item.documentId);
  if (!meta) return [];
  const aliases=(meta.paired || meta.cross_key) && !split ? readerAliases(db,where,args,true,{},{
    signatures:new Set(meta.paired?[meta.signature]:[]),cross:new Set(meta.cross_key?[meta.cross_key]:[])
  }) : new Map();
  const identity=split?item.eventId:item.id, anchor=aliases.get(identity)??identity;
  const ids=new Set([anchor]);
  for (const [id,key] of aliases) if (key===anchor) ids.add(id);
  const article=db.prepare(`SELECT a.title,a.url,s.name sourceName,s.authority_class,d.publisher_key,
    d.summary,a.published_at,k.origin,a.url representative_url,a.raw_fetch_id,a.revision,
    (SELECT story_id FROM story_documents WHERE document_id=a.document_id) story_id FROM topic_projection a
    JOIN documents d ON d.id=a.document_id JOIN sources s ON s.id=a.source_id
    JOIN reader_reports k USING(version,document_id) WHERE a.version=? AND a.document_id=?`);
  const members=matchingReports(db,where,args,ids).map(r=>({...r,...article.get(version,r.document_id)}))
    .filter(r=>!split || r.origin===meta.origin);
  if (!members.some(r=>r.document_id===item.documentId)) return [];
  const steps=[], seen=new Set(), events=new Map();
  const ordered=[...members].sort((a,b)=>b.sort_at.localeCompare(a.sort_at)||b.document_id.localeCompare(a.document_id));
  const semantic=meta.cross_key && aliases.size && members.length===2;
  const relation=semantic ? meta.cross_kind : reportRelation(ordered)??(aliases.size?"event":"canonical");
  // One-hop evidence only. These reports never participate in card counts,
  // evidence aggregation or canonical event ownership. Apply both gates.
  const adjacent=new Map();
  if (followSchema(db)) {
    const neighbors=db.prepare(`WITH neighbors(id,kind) AS (
        SELECT follow_id,follow_kind FROM reader_reports WHERE version=? AND document_id=? AND follow_id IS NOT NULL
        UNION ALL SELECT document_id,follow_kind FROM reader_reports INDEXED BY reader_follow
          WHERE version=? AND follow_id=?)
      SELECT p.document_id,p.event_id,p.source_id,p.sort_at,n.kind
        FROM neighbors n CROSS JOIN reader_rows p INDEXED BY reader_document ON p.document_id=n.id
        WHERE ${where.join(" AND ")}`);
    for (const r of neighbors.iterate(version,item.documentId,version,item.documentId,...args)) {
      if (members.some(m=>m.document_id===r.document_id)) continue;
      adjacent.set(r.document_id,r.kind);
      members.push({...r,...article.get(version,r.document_id)});
    }
  }
  const roles=new Map();
  function roleOf(r) {
    if (roles.has(r)) return roles.get(r);
    const publisher=reportPublisher(r);
    const role=["official","primary_statement"].includes(r.authority_class) ? "official"
      : ordered.some(other=>other!==r && other.sort_at<=r.sort_at && reportPublisher(other)!==publisher &&
        reportRelation([r,other])==="dispatch") ? "reprint"
      : r.authority_class==="professional_media" && publisher && r.summary &&
        ordered.some(other=>reportPublisher(other) && reportPublisher(other)!==publisher && other.summary &&
          other.summary!==r.summary && ["event","progression"].includes(reportRelation([r,other]))) ? "independent"
      : "unconfirmed";
    roles.set(r,role);
    return role;
  }
  function emit(r,c) {
    const role=c?.verification==="corrected" || /correct|retract/i.test(c?.changeType??"") ||
      /^(?:\[(?:정정|更正|修正)\]|(?:CORRECTED|CORRECTION)\s*[-:])|\((?:정정|更正|修正)\)$/i.test(r.title.normalize("NFKC")) ? "correction"
      : ["unverified","disputed"].includes(c?.verification) ? "unconfirmed" : roleOf(r);
    steps.push({storyId:r.story_id,rawFetchId:r.raw_fetch_id,revision:r.revision,ruleVersion:adjacent.has(r.document_id) || relation==="dispatch" && ordered.some(o=>o.source_id.startsWith("yahoo-tw-")) ?
        122906:semantic?122905:122904,
      relation:adjacent.get(r.document_id)??relation,
      documentId:r.document_id,sourceId:r.source_id,sourceName:r.sourceName,url:r.url,title:r.title,
      sortAt:r.sort_at,eventId:split && !adjacent.has(r.document_id)?null:r.event_id,role,sequence:c?.sequence??null,version:c?.version??null,
      changeType:c?.changeType??null,recordedAt:c?.recordedAt??null});
    seen.add(r.document_id);
  }
  for (const r of members) if (r.event_id && (!split || adjacent.has(r.document_id))) {
    if (!events.has(r.event_id)) events.set(r.event_id,new Map());
    events.get(r.event_id).set(r.document_id,r);
  }
  for (const [event,byId] of events) for (const c of (journal && event===item.id ? journal : readerJournal(db,event))) {
    if (c.historySummary) continue;
    const evidence=c.evidenceIds.map(id=>byId.get(id)).filter(Boolean);
    const added=evidence.filter(r=>!seen.has(r.document_id));
    for (const r of added.length?added:evidence.slice(0,1)) emit(r,c);
  }
  for (const r of members) if (!seen.has(r.document_id)) emit(r,null);
  return steps.sort((a,b)=>(a.recordedAt??a.sortAt).localeCompare(b.recordedAt??b.sortAt) ||
    (a.sequence??0)-(b.sequence??0) || a.documentId.localeCompare(b.documentId));
}

function readerPage(db,usage,now,input) {
  const {reader=true,countsOnly=false,grouping,sort,limit=30,cursor,watchId,savedIds,excludeIds,...requested}=input;
  const size=Number(limit);
  if (![true,"true"].includes(reader)||!Number.isInteger(size)||size<1||size>100 ||
      (watchId!==undefined && (typeof watchId!=="string" || !watchId))) fail();
  if (typeof countsOnly!=="boolean" || (countsOnly && (watchId!=="all" || cursor!==undefined || savedIds!==undefined))) fail();
  const individual=grouping==="reports";
  if (grouping!==undefined && (!individual || countsOnly)) fail();
  const f=filters(requested), saved=selection(savedIds), excluded=selection(excludeIds);
  const watches=watchId==="all" ? db.prepare("SELECT * FROM personal_watches ORDER BY id").all().map(watch)
    : watchId ? [findWatch(db,watchId)] : [];
  const index=projectionStatus(db), version=index.activeVersion;
  if (version!==TOPIC_VERSION) {
    if(cursor) changed();
    throw new CapabilityError(503,"reader_rebuilding","Reader projection is rebuilding");
  }
  const ai=f.category==="ai" || f.category?.startsWith("ai_");
  if (sort!==undefined && sort!=="latest" && !(ai && sort==="recommended")) fail();
  const recommended=ai && sort!=="latest";
  const scope=digest([usage,watchId,f,saved,excluded,...(individual?[grouping]:[]),...(recommended?["ai-v1"]:[])]);
  // Appends cannot enter this sequence. Only non-append mutations invalidate a
  // continuation. A pending edit must not leak through live document fields.
  const dirty=db.prepare(`SELECT DISTINCT c.document_id FROM topic_changes c JOIN reader_rows r
    ON r.version=c.version AND r.document_id=c.document_id WHERE c.prior IS NULL AND c.version=? ORDER BY c.document_id`).all(version);
  const stamp=digest([version,index.activatedAt,watches,...(recommended?["daily-v2"]:[])]);
  const epoch=digest([db.prepare("SELECT epoch FROM reader_state").get().epoch,dirty]);
  let boundary=index.cursor, at=now, last;
  if (cursor!==undefined) {
    if(typeof cursor!=="string"||!cursor||cursor.length>4096) fail();
    try {last=JSON.parse(Buffer.from(cursor,"base64url"));} catch {fail();}
    if(last?.scope!==scope || !Number.isSafeInteger(last.boundary) || last.boundary>boundary ||
       !Number.isSafeInteger(last.total)||!Number.isSafeInteger(last.read)||last.read<1||last.read>=last.total||
       typeof last.sort!=="string"||!Number.isFinite(Date.parse(last.sort))||typeof last.id!=="string"||!Number.isFinite(Date.parse(last.at))) fail();
    if(last.stamp!==stamp) changed();
    boundary=last.boundary; at=last.at;
  }
  const args=[version,boundary,usage,at];
  const where=["p.version=?","p.revision<=?",visible,"+p.sort_at<=?","p.eligible=1",
    "p.source_id IN (SELECT id FROM sources WHERE enabled=1)"];
  if(dirty.length) where.push("p.document_id NOT IN (SELECT document_id FROM topic_changes WHERE prior IS NULL)");
  // A worker can load new code before the owner next installs indexes.
  const covering=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='reader_event_visibility'").get();
  const gate=readerEventGate(at,!!covering);
  where.push(gate.sql); args.push(...gate.values);
  const indexed=readerReportSchema(db);
  const scopeHint=indexed && !excluded?.length ? subjectScope(db,version,f,watches) : null;
  const {split,aliases}=individual || scopeHint && !scopeHint.official ? {split:new Set(),aliases:new Map()}
    : officialGroups(db,version,indexed,where,args);
  if (!individual && (!f.sources?.every(officialReaderSource) || excluded?.length)) {
    for (const [id,anchor] of readerAliases(db,where,args,indexed,f,scopeHint)) aliases.set(id,anchor);
  }
  // A bookmark created in individual mode stays addressable even if the
  // original story has other members. Do not change its evidence gate.
  const bookmarks=new Set();
  if (saved?.length && !individual) {
    const requestedIds=new Set(saved);
    const matches=db.prepare(`SELECT DISTINCT p.event_id FROM json_each(?) i
      CROSS JOIN reader_rows p INDEXED BY reader_document ON p.document_id=i.value
      WHERE p.version=? AND p.event_id IS NOT NULL`);
    for (const {event_id} of matches.iterate(JSON.stringify(saved),version)) {
      if (!requestedIds.has(event_id) && !split.has(event_id)) bookmarks.add(event_id);
    }
  }
  const separate=new Set([...split,...bookmarks]);
  // Only database IDs, quoted as one JSON literal. No user filter or
  // cursor data enters the expression, including its repeated uses.
  const mixed=split.size?`p.event_id IN (SELECT value FROM json_each('${JSON.stringify([...split]).replaceAll("'","''")}'))`:"0";
  const ungroup=bookmarks.size?`p.event_id IN (SELECT value FROM json_each('${JSON.stringify([...separate]).replaceAll("'","''")}'))`:mixed;
  const event=individual?"NULL":separate.size?`CASE WHEN p.event_id IS NOT NULL AND ${ungroup} THEN NULL ELSE p.event_id END`:"p.event_id";
  const identityOf=row=>individual || separate.has(row.event_id)?row.document_id:row.event_id??row.document_id;
  const key=id=>aliases.get(id)??id;
  const group=r=>key(identityOf(r));
  const recheck=!last || last.epoch!==epoch;
  // A dense, unchanged search normally fills a page with a few hundred
  // key lookups. Sparse terms still get one sequential pass. This estimate
  // only chooses the access path, never a limit on the candidate set.
  const seekText=!recheck && index.ready && last.total*32>=index.processed;
  const hasText=rule=>!!(rule.q || rule.exclude);
  function expression(rule,bindings=args,seek=seekText) {
    const parts=[];
    const add=(sql,...values)=>{parts.push(sql);bindings.push(...values);};
    if(rule.category) add("instr(p.categories,?)>0",","+rule.category+",");
    if(rule.regions) {
      const geo=[];
      for (const code of rule.regions) {
        geo.push("instr(p.direct,?)>0"); bindings.push(","+code+",");
        if(rule.includeRelated) {geo.push("instr(p.related,?)>0");bindings.push(","+code+",");}
      }
      const countries=[...regionCodes].filter(code=>code.length===2 && readerGeo({locationJson:{country_code:code}}).directRegions.some(r=>rule.regions.includes(r)));
      if(countries.length) {
        geo.push(`(p.event_id IS NOT NULL AND NOT (${mixed}) AND p.event_id IN (SELECT event_id FROM event_locations WHERE country_code IN (SELECT value FROM json_each(?))))`);
        bindings.push(JSON.stringify(countries));
      }
      parts.push("("+geo.join(" OR ")+")");
    }
    conditions(rule,version,at,index,(sql,...values)=>{
      const clause=sql.replaceAll("m.event_id","p.event_id");
      if (/p\.(?:title|url|language|claims_json)\b/.test(clause)) {
        add(`EXISTS(SELECT 1 FROM topic_projection article JOIN documents d ON d.id=article.document_id
          WHERE article.version=p.version AND article.document_id=p.document_id AND (${clause.replace(/p\.(title|url|language|claims_json)\b/g,"article.$1")}))`,...values);
      } else add(clause,...values);
    },true,seek);
    return "("+ (parts.join(" AND ")||"1") +")";
  }
  const relatedArgs=[...args], siblingWhere=[...where,expression(f,relatedArgs,true)];
  where.push(expression(f));

  for(const [ids,op] of [[saved,"IN"],[excluded,"NOT IN"]]) if(ids?.length) {
    const clause=`(p.document_id ${op} (SELECT value FROM json_each(?))
      ${op==="IN"?"OR":"AND"} coalesce(p.event_id,p.document_id) ${op} (SELECT value FROM json_each(?))
      ${op==="IN"?"OR":"AND"} coalesce(${event},p.document_id) ${op} (SELECT value FROM json_each(?)))`;
    where.push(clause);
    siblingWhere.push(clause);
    const expanded=new Set(ids);
    if (op==="NOT IN") {
      const opened=new Set(ids.map(key));
      for (const [id,anchor] of aliases) if (opened.has(anchor)) {expanded.add(id);expanded.add(anchor);}
    }
    args.push(JSON.stringify([...expanded]));
    args.push(args.at(-1));
    args.push(args.at(-1));
    relatedArgs.push(args.at(-1),args.at(-1),args.at(-1));
  }
  if(countsOnly) {
    // One aggregate scan per batch, independent of the paginated feed.
    const watchCounts=[];
    const common=args.length;
    const mapping=aliases.size?"WITH mapped AS MATERIALIZED (SELECT key id,value anchor FROM json_each(?)) ":"";
    const bindings=aliases.size?[JSON.stringify(Object.fromEntries(aliases))]:[];
    const baseId=`coalesce(${event},p.document_id)`;
    const identity=aliases.size?`CASE WHEN ${baseId} IN (SELECT id FROM mapped)
      THEN (SELECT anchor FROM mapped WHERE id=${baseId}) ELSE ${baseId} END`:baseId;
    for(let i=0;i<watches.length;i+=64) {
      args.length=common;
      const batch=watches.slice(i,i+64);
      if (batch.every(w=>w.muted)) {
        watchCounts.push(...batch.map(({id})=>({id,muted:true,total:0})));
        continue;
      }
      // Drive simple subscriptions from topic_by_id. DISTINCT is per watch:
      // multiple topics and multiple matching documents can represent one event.
      const rules=batch.map(w=>w.muted?null:filters(w.filters));
      const subscriptions=rules.map(rule=>rule?subscriptionTopics(rule):[]);
      if (subscriptions.every(Boolean) && !hasText(f)) {
        const totals=db.prepare(`${mapping}SELECT w.key slot,count(DISTINCT ${identity}) n
          FROM json_each(?) w CROSS JOIN json_each(w.value) t
          CROSS JOIN topic_links l ON l.version=? AND l.topic_id=t.value
          CROSS JOIN reader_rows p ON p.document_id=l.document_id
          WHERE ${where.join(" AND ")} GROUP BY w.key`).all(...bindings,JSON.stringify(subscriptions),version,...args);
        const bySlot=new Map(totals.map(row=>[row.slot,row.n]));
        batch.forEach(({id,muted},j)=>watchCounts.push({id,muted,total:bySlot.get(j)??0}));
        continue;
      }
      const counts=rules.map(rule=>rule?`count(DISTINCT ${identity})
        FILTER (WHERE ${expression(rule)})`:"0");
      const stmt=db.prepare(`${mapping?mapping+",":"WITH"} matches AS NOT MATERIALIZED (SELECT p.* FROM reader_rows p WHERE ${where.join(" AND ")})
        SELECT ${counts.join(",")} FROM matches p`);
      stmt.setReturnArrays(true);
      const totals=stmt.get(...bindings,...args);
      batch.forEach(({id,muted},j)=>watchCounts.push({id,muted,total:totals[j]}));
    }
    return {watchCounts,snapshot:at,index};
  }
  const rules=unionFilters(watches);
  if ((watchId && !rules.length) || saved?.length===0) {
    return {items:[],total:0,remaining:0,nextCursor:null,snapshot:at,index,focus:null,highlights:[]};
  }
  // Point checks for related reports must not rerun an archive text scan.
  if(watchId) {
    where.push("("+rules.map(rule=>expression(rule)).join(" OR ")+")");
    siblingWhere.push("("+rules.map(rule=>expression(rule,relatedArgs,true)).join(" OR ")+")");
  }
  const peers=matchingReports(db,siblingWhere,relatedArgs,new Set([...aliases.keys(),...aliases.values()]));
  const winners=new Map(), hidden=new Set();
  for (const row of peers) {
    const anchor=group(row), id=identityOf(row);
    if (!winners.has(anchor)) winners.set(anchor,id);
    if (winners.get(anchor)!==id) hidden.add(row.revision);
  }
  if (hidden.size) {
    where.push("p.revision NOT IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify([...hidden]));
  }
  const links=digest([[...split].sort(),peers.map(r=>[r.revision,r.event_id,group(r)])]);
  if (last && last.links!==links) changed();
  const search=hasText(f) || rules.some(hasText);
  const topicScan=rules.length===1 && subscriptionTopics(rules[0]) && !search;
  // A topic membership lookup saves work for a complete count. The page
  // itself still seeks directly on the chronological primary key.
  const eligible=scan=>`WITH eligible AS NOT MATERIALIZED (SELECT p.*,${event} grouping FROM reader_rows p ${scan} WHERE ${where.join(" AND ")})`;
  const cte=eligible("");
  // Writers may replace evidence with identical rows. Only revalidate this
  // query when the change marker moves, not for every page or new append.
  let total=last?.total, fingerprint=last?.fingerprint;
  let rows;
  if (!recommended && search && !seekText) {
    ({rows,total,fingerprint}=searchPage(db,cte,args,last,size,recheck));
  } else if (recheck) {
    const summary=topicScan?eligible("INDEXED BY reader_document"):cte;
    const check=db.prepare(summary+` SELECT count(*)-count(event_id)+count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL) n,
      group_concat(json_array(revision,event_id)) members FROM (
        SELECT revision,grouping event_id FROM eligible ORDER BY sort_at DESC,document_id DESC
      )`).get(...args);
    const hash=createHash("sha256").update(check.members??"").digest("base64url");
    if(last && (fingerprint!==hash || total!==check.n)) changed();
    fingerprint=hash;
    total=check.n;
  }
  if (!total) return {items:[],total,remaining:0,nextCursor:null,snapshot:at,index,focus:null,highlights:[]};
  // Event representatives are chosen after all predicates, before the seek.
  const winner=`(r.grouping IS NULL OR NOT EXISTS (SELECT 1 FROM reader_rows p INDEXED BY reader_event
    WHERE p.event_id IS NOT NULL AND p.event_id=r.event_id AND (p.sort_at,p.document_id)>(r.sort_at,r.document_id)
      AND ${where.join(" AND ")}))`;
  if (recommended) rows=recommendedPage(db,cte,winner,args,last,size,changed);
  const ordered="r.sort_at DESC,r.document_id DESC";
  rows??=db.prepare(`${cte} SELECT r.document_id,r.event_id,r.sort_at FROM eligible r
    WHERE ${last?"(r.sort_at,r.document_id)<(?,?) AND ":""}${winner} ORDER BY ${ordered} LIMIT ?`)
    .all(...args,...(last?[last.sort,last.id]:[]),...args,size);
  const hydrate=r=>{
    const result=entry(db,version,usage,r.document_id,at,r.event_id,individual?undefined:split.has(r.event_id));
    if (individual || bookmarks.has(r.event_id)) result.id=result.documentId;
    return result;
  };
  const items=rows.map(row=>{
    const item=hydrate(row);
    if (row.reason) item.recommendationReason=row.reason;
    return item;
  }), read=(last?.read??0)+items.length;
  const remaining=total-read,end=rows.at(-1);
  if(remaining<0 || (remaining && rows.length<size)) changed();
  const nextCursor=remaining?Buffer.from(JSON.stringify({scope,stamp,epoch,links,fingerprint,boundary,at,total,read,sort:end.sort_at,id:end.document_id,dayHash:end.dayHash})).toString("base64url"):null;
  const reports=new Map();
  function collect(row) {
    const anchor=group(row);
    if (!reports.has(anchor)) reports.set(anchor,[]);
    reports.get(anchor).push(row);
  }
  peers.forEach(collect);
  const headline=db.prepare(`SELECT a.title,s.name sourceName FROM topic_projection a
    JOIN sources s ON s.id=a.source_id WHERE a.version=? AND a.document_id=?`);
  function describe(row) {
    if (row.title===undefined) Object.assign(row,headline.get(version,row.document_id));
    return row;
  }
  const highlights=[];
  if (!last&&!watchId&&!saved&&!excluded&&!Object.keys(f).some(k=>k!=="includeRelated")) {
    const start=new Date(taipeiDay(at)+"T00:00:00+08:00").toISOString();
    const candidates=db.prepare(`${cte} SELECT r.document_id,r.event_id,r.source_id,r.sort_at,
      r.focus,a.title,a.language,a.url representative_url,a.published_at,d.publisher_key,
      e.event_severity,e.verification_status,e.event_type
      FROM eligible r CROSS JOIN topic_projection a ON a.version=r.version AND a.document_id=r.document_id
      CROSS JOIN documents d ON d.id=r.document_id
      LEFT JOIN events e ON e.id=r.grouping
      WHERE r.sort_at>=? AND r.focus>0 AND ${winner} ORDER BY ${ordered}`)
      .all(...args,start,...args);
    for (const row of candidates) row.progress=hasProgression(reports.get(group(row))?.map(describe));
    for (const {row,reason} of readerHighlights(candidates,at)) {
      highlights.push({...(items.find(i=>i.documentId===row.document_id)??hydrate(row)),reason});
    }
  }
  const selected=[...items,...highlights];
  const events=new Set(individual?[]:selected.map(i=>i.eventId).filter(id=>id&&!separate.has(id)&&!winners.has(key(id))));
  matchingReports(db,siblingWhere,relatedArgs,events).forEach(collect);
  for (const item of selected) {
    const others=reports.get(key(item.id))?.filter(r=>r.document_id!==item.documentId)
      .map(describe).map(r=>({documentId:r.document_id,title:r.title,sourceName:r.sourceName,sortAt:r.sort_at}));
    if (others?.length) item.relatedReports=others;
  }
  return {items,total,remaining,nextCursor,snapshot:at,index,focus:highlights[0]??null,highlights};
}
