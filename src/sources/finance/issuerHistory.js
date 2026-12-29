import {createHash} from "node:crypto";
import {twseDisclosureResult} from "../../atlasAdaptersFinance.js";
import {tpexDisclosureResult} from "./taiwanCompanies.js";
import {createSourceResult} from "../../atlasContracts.js";
import {stableId} from "../../core/utils.js";
import {issuerPeriods,midnight,taipeiDay} from "../../entities/issuerPeriods.js";

const api="https://mops.twse.com.tw/mops/api/t05st01";
const kinds={"twse-material-info":["上市公司","sii"],"tpex-material-info":["上櫃公司","otc"]};
const clean=s=>String(s??"").normalize("NFKC").replace(/\s/g,"");
const valid=(x,detail)=>{if(!x) throw Object.assign(Error("MOPS_IDENTITY_OR_RANGE_UNVERIFIED"),{detail});};

// Only compare a single layer of MOPS character references. Never transform
// documents, emitted titles, source IDs or the archived response.
const compared=s=>clean(s).replace(/&lt;/gi,"<").replace(/&gt;/gi,">");
const dailyFeed={
  "twse-material-info":"https://openapi.twse.com.tw/v1/opendata/t187ap04_L",
  "tpex-material-info":"https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O"
};

function dailyProof(db,job,d) {
  const issuer=db.prepare("SELECT links_json FROM ct_association WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(d.id);
  const links=JSON.parse(issuer?.links_json??"[]").filter(x=>x.role==="issuer");
  valid(links.length===1 && links[0].entity_id===job.company_id && links[0].method==="structured_identifier");
  const f=db.prepare(`SELECT f.payload_text,f.payload_truncated,r.payload_digest FROM raw_fetches f
    JOIN raw_fetch_records r ON r.id=f.id WHERE f.id=? AND f.source_id=? AND f.request_url=? AND f.http_status=200`)
    .get(d.raw_fetch_id,job.source_id,dailyFeed[job.source_id]);
  valid(f?.payload_text && createHash("sha256").update(f.payload_text).digest("hex")===f.payload_digest);
  // Some archives end mid-row. Accept only complete, individually parsed
  // exchange rows before the cut. Never infer the remainder of a batch.
  let rows;
  try {
    rows=f.payload_truncated ? f.payload_text.split(/\r?\n/).slice(1,-1)
      .map(line=>JSON.parse(line.trim().replace(/,$/,""))) : JSON.parse(f.payload_text);
  } catch {valid(false);}
  const stamp=new Date(Date.parse(d.published_at)+28800000).toISOString();
  const date=String(Number(stamp.slice(0,4))-1911)+stamp.slice(5,10).replace("-","");
  const clock=stamp.slice(11,19).replaceAll(":","");
  const matches=rows.filter(row=>String(row["公司代號"]??row.SecuritiesCompanyCode)===job.symbol &&
    row["發言日期"]===date && String(row["發言時間"]).padStart(6,"0")===clock &&
    compared(d.title).endsWith(compared(`(${job.symbol})：`+(row["主旨 "]??row["主旨"]))));
  valid(matches.length===1);
  return matches[0];
}

function verifyRepeats(db,job,extra,matched) {
  const used=new Set(),proofs=new Map();
  function proof(d) {
    if(!proofs.has(d.id)) proofs.set(d.id,dailyProof(db,job,d));
    return proofs.get(d.id);
  }
  for(const d of extra) {
    const subject=clean(d.title.split(`(${job.symbol})：`).slice(1).join(`(${job.symbol})：`));
    const range=subject.match(/公告期間:(\d{3})年(\d{1,2})月(\d{1,2})日至(\d{3})年(\d{1,2})月(\d{1,2})日。?$/);
    valid(range && !d.serial && !d.entry);
    const bound=i=>String(1911+Number(range[i]))+"-"+range[i+1].padStart(2,"0")+"-"+range[i+2].padStart(2,"0");
    const start=bound(1),end=bound(4);
    valid([start,end].every(x=>Number.isFinite(Date.parse(x)) && new Date(x).toISOString().startsWith(x)));
    // Never infer an unstated year rollover to close the issuer window.
    valid(start<=end,"MOPS_REPEAT_PERIOD_UNVERIFIED");
    const local=doc=>new Date(Date.parse(doc.published_at)+28800000).toISOString();
    const day=local(d).slice(0,10);
    const anchors=matched.filter(a=>!a.serial && !a.entry && clean(a.title).endsWith(":"+subject) &&
      local(a).slice(0,10)<day && local(a).slice(0,10)>=start && /T07:00:0\d\.000Z$/.test(local(a)));
    valid(anchors.length===1 && day<=end && /T07:00:0\d\.000Z$/.test(local(d)) && !used.has(day+"|"+subject),"MOPS_REPEAT_PERIOD_UNVERIFIED");
    const anchor=proof(anchors[0]),row=proof(d);
    valid(["說明","符合條款","事實發生日"].every(k=>clean(row[k]) && row[k]===anchor[k]) &&
      (row["主旨 "]??row["主旨"])===(anchor["主旨 "]??anchor["主旨"]));
    used.add(day+"|"+subject);
  }
}

// enterDate belongs to the filing lookup. An issuer can prepare a disclosure
// days before its public statement. Only the statement bounds prove the window.
function filingKey(value) {
  if(typeof value!=="string" || !/^\d{7}$/.test(value)) return false;
  const day=String(Number(value.slice(0,3))+1911)+"-"+value.slice(3,5)+"-"+value.slice(-2);
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}

export async function issuerHistory(context,job,db) {
  const fetches=[],startedAt=context.now();
  try {return await fetchMonth(context,job,db,fetches);}
  catch(error) {
    if(!fetches.length||error.message!=="MOPS_IDENTITY_OR_RANGE_UNVERIFIED")throw error;
    return createSourceResult({source:context.source,fetches,documents:[],startedAt,finishedAt:context.now(),
      status:"partial",completeness:{status:"unknown"},warnings:[error.message,error.detail].filter(Boolean)});
  }
}

async function fetchMonth({source,http,now},job,db,fetches) {
  const began=now(),[market,kind]=kinds[source.id];
  const local=taipeiDay;
  const first=local(job.start_at),last=local(job.end_at);
  valid(first.slice(0,7)===last.slice(0,7)&&job.start_at<=job.end_at&&job.end_at<began&&job.source_id===source.id &&
    job.start_at===midnight(first)&&Date.parse(job.end_at)===Date.parse(midnight(last))+86399999);
  const params={companyId:job.symbol,year:String(Number(first.slice(0,4))-1911),
    month:String(Number(first.slice(5,7))),firstDay:String(Number(first.slice(-2))),lastDay:String(Number(last.slice(-2)))};
  async function query(url,body) {
    const f=await http.getJson(url,{mopsQuery:body,conditional:false,retries:0,archiveCompleteArtifact:true,timeoutMs:15000});
    valid(f.url===url && f.status===200 && !f.payloadTruncated);
    // Bind the request range to the response. Links inside a response are
    // never followed. Only the two fixed public query actions are permitted.
    fetches.push({...f,rawPayload:JSON.stringify({query:body,response:f.data})});
    if(f.data?.code===406 && url===api && f.data.message==="查無相符資料") return null;
    const r=f.data?.result;
    valid(f.data?.code===200 && (r?.marketName===market || (url===api && r?.marketName==="公開發行公司")) &&
      r.companyId===job.symbol && Array.isArray(r.data) && r.data.length>0 &&
      [r,f.data].every(x=>!x.hasMore && !x.nextPage && !x.nextCursor && !x.truncated &&
        (x.totalPages==null||Number(x.totalPages)===1) && (x.page==null||Number(x.page)===1) &&
        [x.total,x.totalCount].every(n=>n==null||Number(n)===r.data.length)));
    return r;
  }
  const page=await query(api,params);
  if(!page) return createSourceResult({source,fetches,documents:[],startedAt:began,finishedAt:now(),
    status:"partial",completeness:{status:"unknown"},warnings:["MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF"]});
  const changed=page.marketName!==market;
  const hasListing=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ct_listing'").get() &&
    db.prepare("SELECT 1 FROM ct_listing WHERE exchange=? AND symbol=?").get(kind==="sii"?"TWSE":"TPEX",job.symbol);
  const period=hasListing&&issuerPeriods(db)(job);
  if(changed||hasListing||job.rowid!=null) valid(period);
  valid(Array.isArray(page.titles)&&page.titles.slice(0,5).map(t=>t?.main).join(",")==="公司代號,公司名稱,發言日期,發言時間,主旨");
  const keys=new Map(), docs=[], byStamp=new Map();
  valid(page.data.every(Array.isArray));
  for(const [code,name,date,clock,subject,action] of page.data) {
    const p=action?.parameters;
    valid(code===job.symbol && name && clean(subject) && action?.apiName==="t05st01_detail" &&
      p?.companyId===code && p.marketKind===(changed?"pub":kind) && filingKey(p.enterDate) &&
      /^\d+$/.test(p.serialNumber) && /^\d{3}\/\d\d\/\d\d$/.test(date) && /^\d\d:\d\d:\d\d$/.test(clock));
    const day=String(Number(date.slice(0,3))+1911)+date.slice(3).replaceAll("/","-");
    valid(Number.isFinite(Date.parse(day+"T"+clock+"+08:00")));
    const stamp=new Date(day+"T"+clock+"+08:00").toISOString();
    const id=stamp+"|"+p.enterDate+"|"+p.serialNumber;
    valid(day>=first && day<=last && local(stamp)===day && !keys.has(id));
    keys.set(id,{p,name,clock,subject,date,stamp});
    if(!byStamp.has(stamp)) byStamp.set(stamp,[]);
    byStamp.get(stamp).push(id);
  }
  const known=db.prepare(`SELECT id,raw_fetch_id,title,published_at,json_extract(raw_metadata_json,'$.mops_serial') serial,json_extract(raw_metadata_json,'$.mops_entry') entry FROM documents WHERE source_id=? AND published_at BETWEEN ? AND ?
    AND json_extract(raw_metadata_json,'$.company_code')=?`).all(source.id,job.start_at,job.end_at,job.symbol);
  const existing=new Set(),extra=[],matched=[];
  const associations=period&&db.prepare("SELECT links_json FROM ct_association WHERE document_id=? ORDER BY seq DESC LIMIT 1");
  for(const d of known) {
    if(associations) {
      const links=JSON.parse(associations.get(d.id)?.links_json??"[]").filter(x=>x.role==="issuer");
      valid(links.length<=1 && links.every(x=>x.entity_id===job.company_id));
    }
    if(!byStamp.has(d.published_at)) {extra.push(d);continue;}
    const matches=(byStamp.get(d.published_at)||[]).filter(id=>!existing.has(id) &&
      (!d.serial||d.serial===keys.get(id).p.serialNumber) && (!d.entry||d.entry===keys.get(id).p.enterDate) && compared(d.title).endsWith(compared("："+keys.get(id).subject)));
    valid(matches.length>0);
    const exact=matches.find(id=>clean(d.title).endsWith(clean("："+keys.get(id).subject)));
    if(changed) {
      // pub describes MOPS routing today. Never feed a pub-only filing to
      // the exchange parser. Every returned row needs its own exchange proof.
      valid(matches.length===1 && !d.serial && !d.entry);
      const row=dailyProof(db,job,d),name=clean(keys.get(matches[0]).name);
      valid(name && name===clean(row["公司名稱"]??row.CompanyName) && name===clean(page.companyAbbreviation));
    } else if(!exact) {
      valid(matches.length===1);
      dailyProof(db,job,d);
    }
    existing.add(exact??matches[0]);
    matched.push(d);
  }
  verifyRepeats(db,job,extra,matched);
  if(changed) {
    valid(existing.size===keys.size);
    if(!period.valid_from || !period.valid_to)
      return createSourceResult({source,fetches,documents:[],startedAt:began,finishedAt:now(),
        status:"partial",completeness:{status:"unknown"},warnings:["MOPS_ROWS_MATCHED_MARKET_PERIOD_UNKNOWN"],
        counts:{upstream_item_count:keys.size,intentionally_skipped_count:existing.size,processed_item_count:0}});
  }
  for(const [id,{p,name,clock,subject,date,stamp}] of keys) {
    if(existing.has(id)) continue;
    // Yield to the normal source when its deadline approaches. Re-enter via
    // the same persisted lease; already stored identities won't be fetched.
    if(job.deadline && Date.parse(now())+15000>=Date.parse(job.deadline)) break;
    const detail=await query(api+"_detail",p);
    const row=detail.data[0];
    valid(detail.data.length===1 && Array.isArray(row) && row[0]===p.serialNumber && row[1]===date && row[2]===clock &&
      clean(row[6])===clean(subject) && clean(row[9]));
    const item={"公司代號":job.symbol,"公司名稱":name,SecuritiesCompanyCode:job.symbol,CompanyName:name,
      "發言日期":date.replaceAll("/",""),"發言時間":String(Number(clock.replaceAll(":",""))),"主旨":subject,
      "符合條款":row[7],"事實發生日":row[8],"說明":row[9]};
    const parse=kind==="sii"?twseDisclosureResult:tpexDisclosureResult;
    const doc=parse(source,{...fetches.at(-1),data:[item]},began,now()).documents[0];
    valid(doc?.published_at===stamp);
    doc.raw_metadata.raw_fetch_index=fetches.length-1;
    doc.raw_metadata.mops_serial=p.serialNumber;
    doc.raw_metadata.mops_entry=p.enterDate;
    if(byStamp.get(stamp).length>1) {
      const suffix="&serial="+p.serialNumber+"&entry="+p.enterDate;
      doc.canonical_url+=suffix;
      doc.external_id+=suffix;
      doc.id=stableId("doc:"+source.id,doc.external_id);
      doc.dedupe_key+=suffix;
      doc.event_key+=suffix;
    }
    docs.push(doc);
  }
  const pending=keys.size-existing.size-docs.length;
  return createSourceResult({source,fetches,documents:docs,startedAt:began,finishedAt:now(),
    counts:{upstream_item_count:keys.size,processed_item_count:docs.length,intentionally_skipped_count:existing.size,
      failed_count:pending},warnings:pending?["MOPS_DETAIL_PENDING"]:[]});
}
