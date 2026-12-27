import {createHash} from "node:crypto";
import {CapabilityError,CONSUMER_CONTRACT_VERSION} from "../contracts/consumer.js";

const fail=(code,status=400)=>{throw new CapabilityError(status,code,code)};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid=()=>fail("cursor_expired_rebuild_from_sequence_0",409);

function page(db,input,profile,now) {
  const {exchange,symbol,company_id,industry,item_id,kind,state,as_of}=input;
  const after=Number(input.after_sequence??0);
  const limit=Number(input.limit??10);
  if(!natural(after)||!natural(limit)||!limit||limit>50) fail("invalid_range");
  if(as_of && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(as_of)||
      !Number.isFinite(Date.parse(as_of))||Date.parse(as_of)>Date.parse(now))) fail("invalid_as_of");
  if(input.profile && input.profile!==profile) fail("invalid_profile");
  const scope=digest([1,profile,exchange,symbol,company_id,industry,item_id,kind,state,as_of,after,"sequence-forward"]);
  const top=db.prepare(`SELECT coalesce(max(sequence),0) h,(SELECT coalesce(max(seq),0) FROM ct_check) c,
    (SELECT coalesce(max(seq),0) FROM ct_listing) l FROM atlas_change_sequence`).get();
  if(after>top.h) invalid();
  let p={...top,scope,at:as_of?new Date(as_of).toISOString():now,issued:now,pos:0};
  if(input.cursor) {
    let token;
    try { token=JSON.parse(Buffer.from(input.cursor,"base64url").toString()); } catch { invalid(); }
    const x=token?.page;
    if(!x||token.check!==digest(x)||x.scope!==scope||!["h","c","l","pos"].every(k=>natural(x[k]))||
       x.h>top.h||x.c>top.c||x.l>top.l||x.at>now||Date.parse(now)-Date.parse(x.issued)>86400000) invalid();
    p=x;
  }
  return {...p,limit,after,cursor:pos=>{
    const page={...p,pos};
    return Buffer.from(JSON.stringify({page,check:digest(page)})).toString("base64url");
  }};
}

export function trackingRead(db,input,profile,now) {
  const detail=profile==="company_tracking_detail_v1", changes=profile==="company_tracking_changes_v1";
  const p=page(db,input,profile,now);
  const {exchange,symbol,industry,item_id,kind,state}=input;
  let company=input.company_id;
  if(!!symbol!==!!exchange || industry && (!changes||company||symbol) ||
    !detail && item_id || detail && !/^ct-[a-f0-9]{64}$/.test(item_id) ||
    !changes && input.after_sequence!=null) fail("invalid_scope");
  let stock=null;
  if(exchange) {
    const rows=db.prepare(`SELECT company_id,security_id,exchange,symbol FROM ct_listing l
      WHERE exchange=? AND symbol=? AND recorded_at<=? AND active=1 AND seq=(SELECT max(seq) FROM ct_listing
        WHERE company_id=l.company_id AND security_id=l.security_id AND recorded_at<=? AND seq<=?)
        AND (valid_from IS NULL OR valid_from<=?) AND (valid_to IS NULL OR valid_to>?)`)
      .all(exchange,symbol,p.at,p.at,p.l,p.at,p.at);
    if(rows.length!==1 || company && company!==rows[0].company_id) fail("listing_unknown_at_snapshot",404);
    stock=rows[0];company=stock.company_id;
  }
  if(detail) {
    const row=db.prepare("SELECT company_id FROM ct_item WHERE id=? AND created_at<=?").get(item_id,p.at);
    if(!row||company&&company!==row.company_id) fail("item_not_found",404);
    company=row.company_id;
  }
  if(!industry&&!company) fail("company_required");
  const params={h:p.h,at:p.at,pos:p.pos,limit:p.limit+1};
  let rows;
  if(detail) {
    rows=db.prepare(`SELECT * FROM (
      SELECT r.id rid,NULL check_id,r.recorded_at stamp,r.id ord,1 priority FROM ct_revision r
        JOIN ct_change ch ON ch.revision_id=r.id WHERE r.item_id=$item AND ch.sequence<=$h AND r.recorded_at<=$at
      UNION ALL SELECT r.id,k.seq,k.finished_at,k.seq,2 FROM ct_check k JOIN ct_revision r
        ON r.item_id=k.item_id AND k.revision=r.revision WHERE k.item_id=$item AND k.seq<=$c AND k.finished_at<=$at
      ) ORDER BY stamp DESC,priority DESC,ord DESC LIMIT $limit OFFSET $pos`).all({...params,item:item_id,c:p.c});
  } else {
    const filters=["ch.sequence<=$h","r.recorded_at<=$at"];
    if(industry) {
      filters.push(`EXISTS(SELECT 1 FROM ct_listing l WHERE l.company_id=i.company_id AND industry=$industry AND active=1
        AND seq=(SELECT max(seq) FROM ct_listing WHERE company_id=l.company_id AND security_id=l.security_id
        AND recorded_at<=r.recorded_at AND seq<=$l))`);
      params.industry=industry;params.l=p.l;
    } else {filters.push("ch.company_id=$company");params.company=company;}
    if(kind){filters.push("i.kind=$kind");params.kind=kind;}
    if(state){filters.push("r.state=$state");params.state=state;}
    if(changes) {
      filters.push("ch.sequence>max($pos,$after)");params.after=p.after;
    } else {
      filters.push(`r.id=(SELECT max(v.id) FROM ct_revision v JOIN ct_change b ON b.revision_id=v.id
        WHERE v.item_id=i.id AND b.sequence<=$h AND v.recorded_at<=$at)`);
      if(!state) filters.push("r.state<>'retracted'");
    }
    rows=db.prepare(`SELECT r.id rid,ch.sequence FROM ct_change ch JOIN ct_revision r ON r.id=ch.revision_id
      JOIN ct_item i ON i.id=r.item_id WHERE ${filters.join(" AND ")}
      ORDER BY ch.sequence ${changes?"ASC":"DESC"} LIMIT $limit ${changes?"":"OFFSET $pos"}`).all(params);
  }
  const revision=db.prepare(`SELECT i.company_id,i.securities,i.kind,i.milestone,r.*,ch.sequence,b.target original_due,
    old.state old_state,old.target old_target,s.role,e.document_id,e.source_key source_id,e.canonical_url,e.published_at,
    e.observed_at,e.content_version,e.locator,e.rights_json,e.provenance,e.reconstruction,e.source_run_id
    FROM ct_revision r JOIN ct_item i ON i.id=r.item_id JOIN ct_change ch ON ch.revision_id=r.id
    JOIN ct_revision b ON b.item_id=r.item_id AND b.revision=r.baseline
    LEFT JOIN ct_revision old ON old.item_id=r.item_id AND old.revision=r.previous
    JOIN ct_evidence e ON r.evidence_id=e.id LEFT JOIN ct_support s ON s.item_id=r.item_id AND s.association=r.association
    WHERE r.id=?`);
  const check=db.prepare(`SELECT seq,attempt,due_at,revision,finished_at,result,coverage,next_at FROM ct_check
    WHERE item_id=? AND revision=? AND seq<=? AND finished_at<=? ORDER BY seq DESC LIMIT 1`);
  const liveDue=!input.as_of&&!input.cursor&&!changes && db.prepare(`SELECT next_at FROM ct_due WHERE item_id=? AND expected_revision=?
    AND (? IS NULL OR ?=(SELECT max(seq) FROM ct_check WHERE item_id=ct_due.item_id))`);
  const data=rows.slice(0,p.limit).map(row=>{
    const r=revision.get(row.rid);
    const k=detail&&!row.check_id||changes?null:check.get(r.item_id,r.revision,row.check_id??p.c,p.at);
    const id=row.check_id?"check-"+row.check_id:changes||detail?"revision-"+r.id:r.item_id;
    return {id,item_id:r.item_id,company_id:r.company_id,securities:JSON.parse(r.securities),kind:r.kind,milestone:r.milestone,
      revision:r.revision,baseline:r.baseline,previous:r.previous,sequence:r.sequence,recorded_at:r.recorded_at,
      state:r.state,review:r.review,reason:r.reason,rule:r.rule,original_due:r.original_due,current_due:r.target,
      old_state:r.old_state,old_target:r.old_target,actual:r.actual,on_time:null,...JSON.parse(r.details),
      next_check_at:(liveDue?liveDue.get(r.item_id,r.revision,row.check_id??null,row.check_id??null)?.next_at:null)??k?.next_at??r.next_check_at,last_check:k?{...k,coverage:JSON.parse(k.coverage)}:null,
      evidence:[{id:r.evidence_id,source_id:r.source_id,document_id:r.document_id,role:r.role,source_run_id:r.source_run_id,
        published_at:r.published_at,observed_at:r.observed_at,content_version:r.content_version,locator:r.locator,
        provenance:r.provenance,reconstruction:r.reconstruction,rights:JSON.parse(r.rights_json),
        canonical_url:/^https?:\/\//i.test(r.canonical_url)?r.canonical_url:null}]};
  });
  const more=rows.length>p.limit;
  const status=db.prepare("SELECT * FROM ct_control").get();
  const progress=input.as_of?null:db.prepare(`SELECT
    (SELECT count(*) FROM ct_scope WHERE disposition IS NULL) unvisited,
    (SELECT count(*) FROM ct_work WHERE disposition IS NULL) backlog,
    (SELECT count(*) FROM ct_work WHERE disposition IS NULL AND retry_at IS NOT NULL) deferred,
    (SELECT count(*) FROM ct_window WHERE reason IS NULL) archive_pending`).get();
  if(progress) {
    progress.traversed=!!status.started_at && progress.unvisited===0;
    progress.drained=progress.traversed && !progress.backlog && !progress.archive_pending;
  }
  const gaps=["HISTORY_BEFORE_CAPTURE_UNKNOWN","BOUNDED_SOURCE_WINDOWS"];
  if(!status.completed_at||status.completed_at>p.at) gaps.push("BACKFILL_INCOMPLETE");
  if(progress?.backlog || progress?.archive_pending) gaps.push("ASSESSMENTS_PENDING");
  if(!input.as_of&&!status.enabled) gaps.push("PROCESSING_PAUSED");
  return {contract_version:CONSUMER_CONTRACT_VERSION,profile,generated_at:now,as_of:p.at,data,
    coverage:{status:"partial",stock,progress,company_id:company??null,industry:industry??null,gaps,
      upper_sequence:p.h,through_sequence:changes&&!more?p.h:null},
    freshness:{status:"partial",as_of:p.at},warnings:[],pagination:{
      next_cursor:more?p.cursor(changes?data.at(-1).sequence:p.pos+p.limit):null}};
}
