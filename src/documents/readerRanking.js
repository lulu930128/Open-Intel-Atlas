import { createHash } from "node:crypto";
import { taipeiDay } from "./readerStories.js";

// Unknown bylines stay under the distribution channel. Regional Yahoo
// feeds are separate editions, not one publisher per ticker or endpoint.
export function publisherId(source, key) {
  if (source.startsWith("yonhap-")) return "yna.co.kr";
  if (key && key !== "unknown") return key;
  if (source.startsWith("yahoo-tw-")) return "yahoo-tw";
  return source;
}

const reasons = ["AI 核心", "AI 一般", "AI 關聯待確認"];

// Seek into the last Taipei day, replay that day only through its
// anchor and stop after the final complete day needed by this page.
// Event winners are global across dates, using the same predicate as latest.
export function recommendedPage(db,cte,winner,args,last,size,changed) {
  const end=last && new Date(Date.parse(taipeiDay(last.sort)+"T00:00:00+08:00")+86400000).toISOString();
  const query=db.prepare(cte+` SELECT r.document_id,r.event_id,r.sort_at,r.source_id,
    r.categories,r.revision,d.publisher_key FROM eligible r CROSS JOIN documents d ON d.id=r.document_id
    WHERE ${last?"r.sort_at<? AND ":""}${winner} ORDER BY r.sort_at DESC,r.document_id DESC`);
  const rows=[];
  let anchor=last,day,batch=[];
  function flush() {
    const ranked=rankDay(batch);
    let offset=0;
    if (anchor) {
      const index=ranked.findIndex(r=>r.document_id===anchor.id && r.sort_at===anchor.sort);
      if (index<0 || ranked[index].dayHash!==anchor.dayHash) changed();
      offset=index+1;
      anchor=null;
    }
    rows.push(...ranked.slice(offset,offset+size-rows.length));
    batch=[];
  }
  for (const row of query.iterate(...args,...(last?[end]:[]),...args)) {
    const next=taipeiDay(row.sort_at);
    if (day && next!==day) {
      flush();
      if (rows.length===size) return rows;
    }
    day=next;
    batch.push(row);
  }
  if (batch.length) flush();
  if (anchor) changed();
  return rows;
}

function rankDay(batch) {
  const buckets=new Map(), hash=createHash("sha256");
  for (const r of batch) {
    const publisher=publisherId(r.source_id,r.publisher_key);
    const tier=r.categories.includes(",ai_core,")?0:r.categories.includes(",ai_general,")?1:2;
    hash.update(JSON.stringify([r.revision,r.event_id,publisher,tier,r.sort_at,r.document_id]));
    const localHour=new Date(Date.parse(r.sort_at)+8*3600000).getUTCHours();
    const band=tier+"-"+(1-Math.floor(localHour/12));
    if (!buckets.has(band)) buckets.set(band,new Map());
    const publishers=buckets.get(band);
    if (!publishers.has(publisher)) publishers.set(publisher,[]);
    publishers.get(publisher).push({document_id:r.document_id,event_id:r.event_id,sort_at:r.sort_at,tier});
  }
  const dayHash=hash.digest("base64url");
  const rows=[];
  let previous;
  for (const band of [...buckets.keys()].sort()) {
    const publishers=buckets.get(band);
    // Spread each publisher's inventory across this band. Using up
    // small publishers in round one would leave a single-source tail.
    const queue=[];
    const n=[...publishers.values()].reduce((sum,list)=>sum+list.length,0);
    let dominant;
    for (const [publisher,list] of publishers) {
      if (list.length>n/2) { dominant={publisher,list}; continue; }
      list.forEach((row,i)=>queue.push({row,publisher,position:(i+0.5)/list.length}));
    }
    queue.sort((a,b)=>a.position-b.position || b.row.sort_at.localeCompare(a.row.sort_at));
    if (dominant) {
      // Leave as even a gap as possible between the scarcer reports.
      const rest=queue.splice(0);
      const {publisher,list}=dominant;
      let j=0;
      for (let i=0;i<=rest.length;i++) {
        const end=Math.round((i+1)*list.length/(rest.length+1));
        while (j<end) queue.push({publisher,row:list[j++],position:-1});
        if (i<rest.length) queue.push(rest[i]);
      }
    }
    for (let i=0;i<queue.length;i++) {
      if (!dominant && queue[i].publisher===previous && queue[i+1]?.position===queue[i].position) {
        [queue[i],queue[i+1]]=[queue[i+1],queue[i]];
      }
      const {row,publisher}=queue[i];
      previous=publisher;
      row.dayHash=dayHash;
      row.reason=reasons[row.tier]+(publishers.size>1?" · 同時段跨出版者輪排":" · 同日依時段排序");
      rows.push(row);
    }
  }
  return rows;
}
