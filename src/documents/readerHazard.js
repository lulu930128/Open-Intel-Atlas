// Reader-only evidence. A matching minute is never a CAP replacement or
// permission to move a document into another canonical event.
const agencyFeed="tw-ncdr-active-cap-alerts";
const minute=60000;
const normalized=s=>(s??"").normalize("NFKC").replaceAll("臺","台");
const day=t=>new Date(t+8*60*minute).toISOString().slice(0,10);
const cities="台北|新北|基隆|桃園|新竹|苗栗|台中|彰化|南投|雲林|嘉義|台南|高雄|屏東|宜蘭|花蓮|台東|澎湖|金門|連江";
const offshore=new RegExp("(?:"+cities+")(?:縣|市)?近海|台灣(?:東|南|西|北|東南|東北|西南|西北)部?海域","g");
const places=new RegExp(cities+"|北海岸|恆春半島|大台北山區","g");

function bulletin(row) {
  let m;
  try {m=JSON.parse(row.raw_metadata_json);} catch {return;}
  if (!m || m.event_eligible!==true || m.source_scope!=="TW" || m.originating_agency!=="中央氣象署" ||
      row.document_type!=="hazard_observation" || row.external_id!==m.provider_record_id ||
      m.event_key!==row.event_key || row.event_key!=="ncdr-cap:"+row.external_id ||
      m.cap_status!=="Actual" || !["Alert","Update"].includes(m.cap_message_type) ||
      m.cap_effective!==row.observed_at || !row.summary) return;
  const start=Date.parse(m.cap_effective),end=Date.parse(m.cap_expires);
  if (!(start<end) || !(Date.parse(row.published_at)<end)) return;
  return {m,start,end};
}

function weather(row,cap,at) {
  // Do not infer a provider parent ID by trimming a serial number.
  const kind=/^CWA-Weather_([a-z-]+)_\d{15}$/.exec(row.external_id)?.[1];
  const text=normalized(row.summary);
  const cause=text.match(/寒流|冷氣團|輻射冷卻|東北季風|梅雨鋒面|西南氣流|滯留鋒面/g);
  if (!kind || cause?.length!==1 || /颱風|解除|取消|演習/.test(text)) return;
  const areas=new Set(text.match(places));
  if (areas.size<2) return;
  return {key:"h:wx:"+kind+":"+cause[0],at,areas,start:cap.start,end:cap.end,update:cap.m.cap_message_type==="Update"};
}

function earthquake(row,cap,at) {
  const text=normalized(cap?row.summary:row.title+" "+(row.summary??""));
  if (!text.includes("地震") || /演習|演練|誤報|更正|昨日|昨天|前天|去年|餘震|接連|兩起|多起/.test(text)) return;
  const magnitudes=new Set(Array.from(text.matchAll(/規模\s*(\d\.\d)(?!\d)/g),m=>m[1]));
  const sites=new Set((text.match(offshore)??[]).map(s=>s.replace(/[縣市]近海/,"近海")));
  if (magnitudes.size!==1 || sites.size!==1) return;
  const times=new Set();
  for (const match of text.matchAll(/(上午|下午|晚上|凌晨)?(\d{1,2})[:時](\d{1,2})(?:分|(?!\d))/g)) {
    let hour=Number(match[2]);
    if (hour>=24 || +match[3]>=60 || (match[1] && hour>12)) return;
    if (match[1]) hour=hour%12+(/下午|晚上/.test(match[1])?12:0);
    times.add(String(hour).padStart(2,"0")+":"+match[3].padStart(2,"0"));
  }
  if (times.size!==1) return;
  const [clock]=times,local=day(at),date=local.slice(5).replace("-","/");
  const stamp=local+"T"+clock;
  const elapsed=at-Date.parse(stamp+":00+08:00");
  if (elapsed<0 || elapsed>90*minute) return;
  if (cap) {
    const id=/^CWA-EQ\d+-(\d{4})-(\d\d)(\d\d)-(\d\d)(\d\d)[0-5]\d$/.exec(row.external_id);
    if (!id || cap.m.event_type_candidate!=="hazards.earthquake" ||
        stamp!==id[1]+"-"+id[2]+"-"+id[3]+"T"+id[4]+":"+id[5] ||
        !text.startsWith(date+" "+clock)) return;
  } else {
    if (Array.from(text.matchAll(/(\d{1,2})[月/](\d{1,2})日?/g)).some(m=>
      m[1].padStart(2,"0")+"/"+m[2].padStart(2,"0")!==date)) return;
    if (Array.from(text.matchAll(/(\d{1,2})日/g)).some(m=>+m[1]!==+date.slice(3))) return;
  }
  const intensity=new Set(Array.from(text.matchAll(/最大震度[^\d。，]{0,20}(\d[弱強]?)級/g),m=>m[1]));
  if (intensity.size>1) return;
  return {key:"h:eq:"+stamp+":"+[...magnitudes][0]+":"+[...sites][0],official:!!cap,intensity:[...intensity][0]};
}

function facts(row) {
  const official=row.source_id===agencyFeed;
  if (!official && (row.document_type!=="news" || !row.title?.includes("地震"))) return;
  const at=Date.parse(row.published_at);
  if (!Number.isFinite(at)) return;
  const cap=official && bulletin(row);
  if (official && !cap) return;
  if (cap && row.external_id.startsWith("CWA-Weather_")) return weather(row,cap,at);
  return earthquake(row,cap,at);
}

export function hazardTerms(row) {
  const item=facts(row);
  return item?[item.key]:[];
}

export function hazardRelation(a,b) {
  if (a.document_id===b.document_id) return null;
  const x=facts(a),y=facts(b);
  if (!x || x.key!==y?.key) return null;
  if (!x.areas) return x.official!==y.official &&
    (!x.intensity || !y.intensity || x.intensity===y.intensity) ? "event" : null;
  const [first,last]=x.at<y.at?[x,y]:[y,x];
  if (a.external_id===b.external_id || !last.update || last.at===first.at ||
      last.at-first.at>8*60*minute || first.start>last.start || first.end<=last.start ||
      [...first.areas].filter(area=>last.areas.has(area)).length<2) return null;
  return "progression";
}
