import { createHash } from "node:crypto";
import { compatibleReport, groupReports, reportActionKey, reportPublisher } from "../newsroom/storyGroups.js";

export function taipeiDay(at) {
  return new Date(new Date(at).getTime()+8*3600000).toISOString().slice(0,10);
}

const fold=text=>text.normalize("NFKC").replaceAll("臺","台").trim();
const compact=text=>fold(text).replace(/[\s\p{P}]+/gu,"");
const hour=3600000;
const edition=/^\[(?:속보|\d보|정정|更新|更正|修正)\]\s*|^(?:UPDATE \d+|CORRECTED|CORRECTION)\s*[-:]\s*|\((?:종합\d*보?|\d보|정정|更新|更正|修正)\)$/ig;
const headline=title=>fold(title).replace(edition,"").trim();
function sameEdition(rows) {
  const publisher=r=>r.source_id?.startsWith("yonhap-")?"yonhap":reportPublisher(r);
  const titles=rows.map(r=>headline(r.title));
  if (!publisher(rows[0]) || !rows.some((r,i)=>fold(r.title)!==titles[i]) ||
      new Set(rows.map(publisher)).size!==1 || new Set(titles).size!==1 || compact(titles[0]).length<14) return false;
  const times=rows.map(r=>Date.parse(r.published_at??r.sort_at));
  return Math.max(...times)-Math.min(...times)<=12*hour;
}
const city=/台北|新北|基隆|桃園|新竹|苗栗|台中|彰化|南投|雲林|嘉義|台南|高雄|屏東|宜蘭|花蓮|台東|澎湖|金門|連江/;

// Use both a named subject and a specific legal action. A commentator,
// a roundup of older cases or an anonymous suspect is not a subject key.
const defendant=/([陳林黃張李王吳劉蔡楊許鄭謝洪郭邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余盧梁趙顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓馬阮董温溫唐藍石蔣古連馮姚程湯田康姜白鄒尤鐘邵童段尹嚴龔金][\p{Script=Han}]{2})(?=(?:國會|立院|\S{2}市?)?(?:辦公室|研究室|服務處)|涉|遭|被|改降保|今晨列被告|聲明|喊冤|下午現身|現身|[ :]|$)/gu;
function judicial(title) {
  if (!/搜索|遭搜|被搜|約談|複訊|交保|降保|羈押|起訴|收賄|涉貪/.test(title) ||
      /另案|他案|別案|翻舊案|舊案重|過往|昔日|昔.{0,4}審判|再爆|不只.{0,6}還有|除了.+還有|案件盤點|另起/.test(title)) return;
  const topic=/買票|賄選|當選人.{0,10}涉賄/.test(title)?"election":/貪污|收賄|賄款|涉貪|涉賄/.test(title)?"corruption":
    /詐騙|詐欺/.test(title)?"fraud":/洩密|洩漏|洩公務/.test(title)?"secrets":
    /侵占|洗錢|傷害|毒品|殺人|恐嚇|性侵|酒駕|圖利|抄襲|偽造|炒股|助理費|政治獻金/.exec(title)?.[0];
  const office=/辦公室|研究室|服務處/.test(title);
  if (!topic && !office && !/搜索約談|降保/.test(title)) return;
  const agency=/(?:新北|北|士|桃|竹|中|南|雄|高雄|台中|彰|雲|屏|花|宜|基隆|橋頭|嘉|苗)(?:地)?檢(?!調)/.exec(title)?.[0];
  const stage=/降保|降為|改為.{0,8}交保/.test(title)?"revised-bail":/交保/.test(title)?"bail":
    /不起訴/.test(title)?"dismissed":/起訴/.test(title)?"charge":/羈押/.test(title)?"detention":
    /約談|複訊/.test(title)?"question":/搜索|遭搜|被搜/.test(title)?"search":null;
  if (!stage) return;
  const hospital=title.match(/(台中|台北|高雄)榮總|([中北高])榮(?!總)/);
  const amount=title.match(/(?:收賄|涉貪|賄款)(\d+(?:\.\d+)?[萬億])/u)?.[1];
  if (hospital && amount && topic==="corruption") {
    return {key:["procurement",(hospital[1]?.at(-1)??hospital[2]).replace("雄","高"),amount],agency,stage};
  }
  const names=[...title.matchAll(defendant)].filter(m=>!/[某姓嫌男婦女案委員]/.test(m[1]));
  if (!names.length) return;
  const person=names.find(m=>/涉|遭|被|辦公室|服務處|研究室/.test(title.slice(m.index+3,m.index+9)))??names[0];
  const place=title.slice(0,person.index).match(city)?.[0];
  return {key:["judicial",person[1]],agency,topic,amount,place,stage};
}

function localIncident(title) {
  if (/另起|另一起|第二起|又一|再次|多起|演練|火災警報|去年|前年/.test(title)) return;
  const location=title.replace(/(?<![台新])北市(?!場)/,"台北市").match(city)?.[0];
  if (!location) return;
  const district=title.match(/(?:市|縣)([\p{Script=Han}]{2,3})[區鄉鎮]/u)?.[1] ??
    title.split(location)[1]?.match(/^(?!透天|民宅|住宅)([\p{Script=Han}]{2,3}?)(?:區|鄉|鎮|透天|民宅|火警|住宅)/u)?.[1];
  const road=title.match(/([\p{Script=Han}]{2,3}路)(?:\d+段)?/u)?.[1];
  if (/火警|火災|大火|失火|起火/.test(title)) {
    const family=/母女|女嬰.{0,4}母|母.{0,4}女嬰/.test(title)?"mother-daughter":/母子/.test(title)?"mother-son":null;
    const site=/燒烤店|烤肉店/.test(title)?"barbecue":/養老院|安養院|醫院|幼兒園|工廠|倉庫/.exec(title)?.[0];
    if (!family && !site && !(road && district)) return;
    return {key:["fire",location,family??site??road],district,road,site,
      stage:/起火原因|調查/.test(title)?"investigation":/不治|身亡/.test(title)?"fatality":/救出|獲救|脫險/.test(title)?"rescue":"fire"};
  }
  if (/車禍|連環撞|多車碰撞/.test(title) && (district||road) && /多車|連環|\d+車/.test(title)) {
    return {key:["pileup",location,district??road],road,stage:/不治|身亡|\d+死/.test(title)?"fatality":"incident"};
  }
}

function railIncident(title) {
  if (!/出軌|復軌|馱運|脫軌/.test(title) || /撞人|闖入|落石|另一|另起|第二起|另輛/.test(title)) return;
  const railway=title.match(/台鐵|高鐵|台北捷運|高雄捷運/)?.[0];
  const vehicle=title.match(/新?自強號?|區間車|莒光號|普悠瑪號|太魯閣號/)?.[0].replace(/自強$/,"自強號");
  if (!railway && !vehicle) return;
  const train=title.match(/(\d+)(?:車次|次)/)?.[1];
  const place=title.replace(/第\d+車廂|\d+日(?:在)?|第?\d+(?:車次|次)/g,"")
    .match(/(?:台鐵|高鐵|台北捷運|高雄捷運|新?自強號?|區間車|莒光號|普悠瑪號|太魯閣號|出軌撞|撞破|停靠)(?:(?:台北|新北|桃園|新竹|苗栗|台中|彰化|雲林|嘉義|台南|高雄|屏東|宜蘭|花蓮|台東)(?!站))?([\p{Script=Han}]{2,3}?)(?:站|事故車廂|嚴重出軌|月台|\s|$)/u)?.[1];
  if (!place || /出軌|脫軌|事故/.test(place)) return;
  return {key:["derailment",railway??"台鐵",place],vehicle,train,
    stage:/馱運|拖帶/.test(title)?"tow":/立案|調查/.test(title)?"investigation":
      /復駛|恢復|搶修完成/.test(title)?"service":/復軌/.test(title)?"repair":"incident"};
}

function development(title) {
  return railIncident(title)??judicial(title)??localIncident(title);
}

export function revisitReport(row,rollback) {
  if (row.origin || !row.published_at) return false;
  if (headline(row.title)!==fold(row.title)) return true;
  if (rollback) return !!row.signature?.startsWith("11:");
  return !!(incident(fold(row.title)) || reportActionKey(row.title)) && !row.signature?.startsWith("11:");
}

// A bucket is a candidate set only. Never infer a common incident from a
// region, an operator or a named hazard on its own.
function incident(title) {
  const local=development(title);
  if (local) return local;
  // A flight number plus an incident type, or a specific CVE plus an
  // exploitation / remediation step, provides an explicit shared identity.
  const flight=title.match(/\b([A-Z]{2}\d{2,4})\b/);
  if (flight && /迫降|緊急降落|emergency landing/i.test(title)) {
    return {key:["landing",flight[1]],stage:/調查|investigat/i.test(title)?"investigation":"incident"};
  }
  const cve=title.match(/\bCVE-\d{4}-\d{4,}\b/ig);
  if (cve?.length===1 && /修補|漏洞|patch|exploit|vulnerability/i.test(title)) {
    return {key:["security",cve[0].toUpperCase()],stage:/修補|patch/i.test(title)?"patch":"disclosure"};
  }
}

export function reportKey(doc) {
  if (!doc.publishedAt) return null;
  const title=headline(doc.title);
  const episode=incident(title);
  if (episode) {
    // Time is a sliding constraint, never a calendar partition.
    return "11:"+createHash("sha256").update(JSON.stringify(episode.key)).digest("hex");
  }
  const action=doc.documentType==="news" && reportActionKey(title);
  if (action) return "11:news:"+createHash("sha256").update(JSON.stringify(action)).digest("hex");
  const exact=compact(title);
  if (!episode && (doc.documentType!=="news" || exact.length<14)) return null;
  return createHash("sha256").update(JSON.stringify([taipeiDay(doc.publishedAt),exact])).digest("hex");
}

function facts(row) {
  const episode=incident(fold(row.title));
  if (episode) return {...episode,id:JSON.stringify(episode.key),time:Date.parse(row.published_at??row.sort_at)};
}

function compatible(a,b) {
  if (!a || !b || a.id!==b.id || !Number.isFinite(a.time) || !Number.isFinite(b.time)) return false;
  const local=["fire","pileup","landing"].includes(a.key[0]);
  if (Math.abs(a.time-b.time)>(local?12:36)*hour) return false;
  return !["train","vehicle","agency","topic","amount","place","district","road","site"]
    .some(k=>a[k] && b[k] && a[k]!==b[k]);
}

function relation(details) {
  if (!details.every((d,i)=>d && details.slice(0,i).every(other=>compatible(d,other)))) return null;
  const distinct=k=>new Set(details.map(d=>d[k]).filter(Boolean)).size;
  const progression=distinct("stage")>=2;
  if (!progression && ["landing","security"].includes(details[0].key[0])) return null;
  if (details[0].key[0]==="derailment") {
    // An unnamed recovery vehicle must be corroborated by a report
    // naming the affected train in that stage, not just the station.
    if (!distinct("vehicle") && !distinct("train")) return null;
    const identified=new Set(details.filter(d=>d.vehicle||d.train).map(d=>d.stage));
    if (!details.every(d=>identified.has(d.stage))) return null;
  }
  return progression?"progression":"event";
}

// Existing newsroom compatibility checks remain authoritative for wires.
// Require corroborating context as well: matching lead text, or a nearby
// cross-publisher dispatch carrying corroborating phrases in a wire lead.
function sameDispatch(group) {
  if (group.length<2) return false;
  const leads=new Set(group.map(r=>compact(r.summary||"")).filter(Boolean));
  if (leads.size>1 || leads.has(compact(group[0].title))) return false;
  if (leads.size && group.every(r=>r.summary) && [...leads][0].length>=24) return true;
  const lag=Date.parse(group[0].published_at)-Date.parse(group.at(-1).published_at);
  // A syndicator may omit the lead. Require second-precision simultaneity,
  // identical words and a long matching URL slug across distinct publishers.
  if (lag===0 && !leads.size && group.length===2 && !/:00\.000Z$/.test(group[0].published_at)) {
    const words=group[0].title.toLowerCase().match(/[a-z]{3,}/g)??[];
    return words.length>=7 && group.every(r=>r.title===group[0].title &&
      (URL.parse(r.representative_url)?.pathname.toLowerCase().match(/[a-z]{3,}/g)??[])
        .filter(w=>words.includes(w)).length>=5);
  }
  // A wire dateline plus precise simultaneous publication and the
  // syndicator's embedded UTC clock independently support a long headline.
  if (group.length===2 && lag===0 && leads.size===1 && compact(group[0].title).length>=18 &&
      group[0].title===group[1].title && !/:00\.000Z$/.test(group[0].published_at)) {
    const original=group.find(r=>r.summary),copy=group.find(r=>!r.summary);
    const url=URL.parse(copy?.representative_url);
    const clock=group[0].published_at.slice(11,19).replaceAll(":","");
    if (url?.hostname.endsWith(".yahoo.com") && url.pathname.match(/-(\d{6})\d{3}\.html$/)?.[1]===clock &&
        /^(?:[（(]中央社|[（(]?(?:Reuters|Associated Press)\b)/i.test(original.summary)) return true;
  }
  if (lag>3600000 || !leads.size) return false;
  const headline=compact(group[0].title);
  // A wire dateline and multiple disjoint phrases also catch a weather
  // forecast or court dispatch when the syndicator carries no excerpt.
  const [lead]=leads;
  if (!/記者.{2,20}日電|中央社|路透社|美聯社|Reuters|Associated Press/i.test(lead)) return false;
  let matches=0;
  for (let i=0;i+3<=headline.length;) {
    if (lead.includes(headline.slice(i,i+3))) {matches++;i+=3;}
    else i++;
  }
  return matches>=2;
}

export function hasProgression(rows) {
  return rows?.length>1 && (sameEdition(rows) || relation(rows.map(facts))==="progression");
}

export function reportRelation(rows) {
  if (!(rows?.length>1)) return null;
  if (sameEdition(rows)) return "progression";
  if (new Set(rows.map(r=>compact(r.title))).size===1 && sameDispatch(rows) &&
      groupReports(rows).length===1) return "dispatch";
  if (actionGroup(rows)) return "event";
  return relation(rows.map(facts));
}

export function reportSet(rows) {
  return createHash("sha256").update(JSON.stringify(rows.map(r=>r.document_id))).digest("base64url");
}

export function bindReports(group,aliases) {
  const events=new Set(group.map(r=>r.event_id).filter(Boolean));
  // Never transitively alias unrelated siblings of a canonical event.
  // Only the Reader projection changes; original story IDs remain intact.
  if (events.size>1 && group.some(r=>r.event_id && r.event_single!==1)) return;
  const anchor=events.values().next().value ?? group[0].document_id;
  for (const r of group) {
    const id=r.event_id??r.document_id;
    if (id!==anchor) aliases.set(id,anchor);
  }
}

// No A-B-C bridging between conflicting trains, locations or cases. An
// unidentified recovery vehicle needs a matching stage in the same group.
function developments(bucket) {
  // Both the projection and the visibility query order newest first.
  // Expired groups never need comparison against older reports.
  const groups=[];
  let first=0;
  for (const row of bucket) {
    const item=facts(row);
    while (item && first<groups.length && groups[first].details[0]?.time-item.time>36*hour) first++;
    let target;
    if (item) for (let i=first;i<groups.length;i++) {
      if (groups[i].details.every(d=>compatible(item,d))) {target=groups[i];break;}
    }
    if (target) {target.rows.push(row);target.details.push(item);}
    else groups.push({rows:[row],details:[item]});
  }
  return groups.flatMap(({rows,details})=>{
    if (rows.length<2) return [];
    if (relation(details)) return [rows];
    return groupReports(rows).filter(sameDispatch);
  });
}

function actionGroup(rows) {
  // A shared action alone cannot join two reports. Require distinct
  // headlines and the newsroom's all-pairs product and detail checks.
  if (rows.length<2 || new Set(rows.map(r=>compact(r.title))).size!==rows.length) return false;
  const key=reportActionKey(rows[0].title);
  if (!key || !rows.every(r=>String(reportActionKey(r.title))===String(key))) return false;
  const times=rows.map(r=>Date.parse(r.published_at));
  return Math.max(...times)-Math.min(...times)<=12*hour && groupReports(rows).length===1;
}

export function reportAliases(rows) {
  const buckets=new Map(), aliases=new Map();
  for (const row of rows) {
    if (!row.signature || row.origin) continue;
    if (!buckets.has(row.signature)) buckets.set(row.signature,[]);
    buckets.get(row.signature).push(row);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length<2) continue;
    const groups=bucket[0].signature.startsWith("11:news:") ?
      groupReports(bucket).filter(group=>reportRelation(group)!==null) :
      bucket[0].signature.startsWith("11:") ? developments(bucket) :
      hasProgression(bucket)?[bucket]:groupReports(bucket).filter(sameDispatch);
    // A later syndicated copy can occupy the publisher slot selected by
    // greedy grouping. Preserve confirmed groups, then check unassigned
    // reports sharing the exact published instant with the same verifier.
    const used=new Set(groups.flat());
    for (const group of groups) bindReports(group,aliases);
    if (!bucket[0].signature.startsWith("11:") && bucket.length>2) {
      for (const pair of Map.groupBy(bucket.filter(r=>!used.has(r)),r=>r.published_at).values()) {
        if (pair.length===2 && reportRelation(pair)==="dispatch") bindReports(pair,aliases);
      }
    }
  }
  return aliases;
}

// Rare fragments only seek candidates. Require independent title anchors,
// associated actions or lead corroboration and a veto-free newsroom check.
const normalizeReport=text=>fold(text||"").toLowerCase().replace(/(?<=\d),(?=\d{3}(?:\D|$))/g,"");
const reportStop=/^(?:this|that|these|their|while|after|before|over|more|under|the|from|says?|news|report[s]?|out|first|for|into|with|will|and|are|not|has|how|about|new|could|記者|指出|表示|今天|新聞|報導|消息|最新|快訊|中央社|明年|今年|透露|業者|網友|國際|國內|媒體|政府|總統|委員會|관련|오늘|지난|대통령)$/;
const boilerplate=/\[인사\]|人事異動|例行記者會|新聞摘要|天氣預報|低溫特報|地震情報|每日一|每週一|早報|午報|晚報|盤前|盤後|開盤|收盤|財報|漲停|跌停|關係人交易|證券代號|法說會|期指|電子期|股價|股市|台股|美股|期貨|個股|投資人|[上下]漲|重挫|年增|月增|損益|本公司|董事會決議|代子公司|[【\[]公告|시황|주가|\b(?:stock[s]?|shares?|quarterly|earnings|investors?|price target|dividends?|market wrap|trading|futures|etfs?|revenue|daily brief|roundup|weather forecast)\b/i;
const conflictText=/否認|不實消息|拒絕|駁回|撤回|取消(?!成績)|傳出|未證實|另案|另起|再爆|烏龍|闢謠|不會|誤傳|尚未|反對|未通過|부인|거부|취소|철회|否定|中止|\b(?:not|no|never|denies|denied|rejects?|false|rumou?rs?|unconfirmed|cancels?|cancelled|withdraws?|reversal|refuses?|against|unlikely)\b/i;
const actions=[
  /火警|火災|起火|大火|火事|화재|\b(?:blaze|fire|wildfire)s?\b/,
  /爆炸|爆破|폭발|\b(?:blast|bombing|explosion)s?\b/,
  /罹難|身亡|喪生|死亡|犧牲|不治|사망|\b(?:dead|died|kill(?:ed|s)?|fatalities)\b/,
  /疏散|撤離|避難|대피|\bevacuat(?:es|ed|ion)\b/,
  /逮捕|拘留|拘捕|收押|羈押|체포|\b(?:detained|arrests?|arrested)\b/,
  /起訴|判刑|宣判|判決|有罪|선고|\b(?:indicted|convicted|sentenced)\b/,
  /召開|會議|委員會|會談|峰會|회의|회담|\b(?:meeting|conference|summit|talks)\b/,
  /參選|當選|競選|選舉|投票|선거|당선|\b(?:elect(?:ed|ion)|candidate|campaign)\b/,
  /主權|外交|使節|特使|邦交|外務|외교|\b(?:diplomatic|envoy|sovereignty)\b/,
  /罷工|解僱|裁員|勞資|補償|파업|\b(?:layoffs?|strike|compensation)\b/,
  /停火|休戰|停戦|휴전|\b(?:ceasefire|truce)\b/,
  /資安|駭客|網攻|網路攻擊|해킹|\b(?:cyberattacks?|hacking|hackers?)\b/,
  /感染|確診|病毒|疫情|감염|\b(?:outbreak|virus|infection)\b/,
  /奪冠|冠軍|銅牌|金牌|銀牌|獎牌|優勝|우승|\b(?:medal|champions?|trophy)\b/,
  /上映|首演|展出|開幕|演出|開展|개막|\b(?:premiere|debuts?|exhibition)\b/,
  /外銷|出口|進軍|輸出|수출|\bexports?\b/,
  /工程|施工|動工|興建|完工|竣工|착공|\b(?:construction|completion)\b/,
  /提案|草案|推動法|法案|修法|입법|\b(?:proposal|bill|legislation)\b/,
  /發表|發布|推出|問世|上線|公開|上市|출시|\b(?:launch(?:ed|es)?|releases?|released|unveils?)\b/,
  /創新高|突破|再創|首破|紀錄|신기록|\b(?:record|milestone)\b/,
];
const actionTerms=text=>actions.flatMap((rule,i)=>rule.test(text)?["a:"+i]:[]);

export function reportTerms(row) {
  const title=normalizeReport(row.title);
  if (!title || boilerplate.test(title)) return [];
  const keys=new Set(),short=new Set();
  for (const token of title.match(/[\p{Script=Latin}\p{M}][\p{Script=Latin}\p{M}\d-]*|\d+(?:\.\d+)?%?|[\p{Script=Han}\p{Script=Hangul}\p{Script=Katakana}]+/gu)??[]) {
    if (/^\d/.test(token)) {
      if (token.length>=2) keys.add("n:"+token);
    } else if (/^\p{Script=Latin}/u.test(token)) {
      if (token.length>=3 && token.length<=36 && !reportStop.test(token)) keys.add("x:"+token);
    } else {
      const chars=Array.from(token);
      for (let i=0;i+1<chars.length;i++) {
        const bi=chars[i]+chars[i+1];
        if (!reportStop.test(bi)) short.add("b:"+bi);
        if (i+2<chars.length && !reportStop.test(bi+chars[i+2])) keys.add("x:"+bi+chars[i+2]);
      }
    }
  }
  const terms=[...keys,...actionTerms(title),...short];
  if (terms.length<=48) return terms;
  // Keep coverage of the end of long headlines, including trailing names.
  const long=[...keys];
  return [...new Set([...long.slice(0,20),...long.slice(-18),...actionTerms(title),...short])].slice(0,48);
}

// Count disjoint text, not the many overlapping trigrams in a single name.
function spans(text,tokens) {
  const selected=[];
  for (const word of tokens) {
    const start=text.indexOf(word), end=start+word.length;
    if (start<0 || selected.some(r=>r.start<end && r.end>start)) continue;
    selected.push({start,end});
  }
  selected.sort((a,b)=>a.start-b.start);
  return {count:selected.length,length:selected.reduce((n,r)=>n+r.end-r.start,0),
    spread:selected.some((r,i)=>i && selected[i-1].end<r.start)};
}
const movement=text=>/增加|上升|提升|調高|成長|擴大|上調|증가|\b(?:up|rises?|rose|growth|higher|increase[ds]?)\b/.test(text)?1:
  /減少|下降|降低|下調|縮減|下滑|調低|감소|\b(?:down|fall[s]?|fell|decline[ds]?|lower|decrease[ds]?)\b/.test(text)?-1:0;
const stage=text=>/落幕|完成|完工|宣判|獲救|解散|當選|閉幕|停工|撲滅|완진|당선|\b(?:ended|completed|elected|rescued|convicted)\b/.test(text)?2:
  /申請|起訴|開幕|啟動|登場|參選|出發|動工|開工|開跑|開打|개막|\b(?:begins?|opens?|launched|started)\b/.test(text)?1:0;
function mismatched(left,right,rule) {
  const a=left.match(rule), b=right.match(rule);
  return !!(a && b && !a.some(t=>b.includes(t)));
}

function subjectConflict(a,b) {
  // A common predicate or title template cannot replace a named subject.
  const actor=/^(?:the )?([\p{Script=Latin}\d-]+(?: [\p{Script=Latin}\d-]+){0,2})(?= (?:launch(?:es|ed)?|announces?|opens?|wins?|signs?|agrees?|releases?|unveils?|sues?)\b)|^([\p{Script=Han}]{2,9})(?=宣布|發表|推出|揭露|公開|簽署|發布|當選|辭任|取得)/u;
  const left=a.match(actor)?.[0],right=b.match(actor)?.[0];
  if (left && right && !a.includes(right) && !b.includes(left)) return true;
  const named=title=>Array.from(title.matchAll(/[「《“"]([^」》”"]{2,28})[」》”"]/g),m=>m[1]);
  const qa=named(a),qb=named(b);
  return !!(qa.length && qb.length && !qa.some(t=>b.includes(t)) && !qb.some(t=>a.includes(t)));
}

export function semanticRelation(a,b,shared) {
  if (conflictingActions(a,b) || !shared?.length || !a.title || !b.title || !a.published_at || !b.published_at ||
      (a.document_id && a.document_id===b.document_id) || !reportPublisher(a) || !reportPublisher(b)) return null;
  const lag=Math.abs(Date.parse(a.published_at)-Date.parse(b.published_at));
  const x=normalizeReport(a.title),y=normalizeReport(b.title);
  if (!Number.isFinite(lag) || lag>24*hour || boilerplate.test(x) || boilerplate.test(y) ||
      conflictText.test(x) || conflictText.test(y) || movement(x)*movement(y)<0 || subjectConflict(x,y) ||
      mismatched(x,y,new RegExp(city.source,"g")) ||
      mismatched(x,y,/[\p{Script=Han}]{2}[市縣]|[가-힣]{2}구/gu) ||
      mismatched(x,y,/[\p{Script=Han}]{2}[鄉鎮區]/gu) ||
      mismatched(x,y,/[\p{Script=Han}]{2}[路街]/gu) ||
      mismatched(x,y,/(?<!\d)\d+(?:\.\d+)?%/g) ||
      mismatched(x,y,/\b\d+\s*$/g)) return null;
  const edition=reportPublisher(a)===reportPublisher(b) ||
    (a.source_id?.startsWith("yonhap-") && b.source_id?.startsWith("yonhap-"));
  // Same-publisher follow-ups require independent stage or incident facts.
  // Keep newsroom conflicts except publisher identity in this one case.
  const athletic=[x,y].every(t=>/遞補|追授/.test(t) && /[金銀銅獎]牌/.test(t));
  const normalized=r=>athletic?{...r,title:r.title.replaceAll("取消成績","失格")}:r;
  if (!compatibleReport(normalized(a),[normalized(b)],{edition})) return null;
  const left=facts(a),right=facts(b);
  if (left && right && !compatible(left,right)) return null;
  const ta=new Set(reportTerms(a)),tb=new Set(reportTerms(b));
  const common=[...new Set(shared)].filter(k=>ta.has(k) && tb.has(k));
  const words=common.filter(k=>k.startsWith("x:") || k.startsWith("b:")).map(k=>k.slice(2))
    .sort((l,r)=>r.length-l.length || (l<r?-1:1));
  // Across scripts a rare Latin name, exact uncommon percentage and
  // shared action are independently checkable even without a shared lead.
  const commonAction=actionTerms(x).some(t=>actionTerms(y).includes(t));
  if (!edition && lag<=12*hour && commonAction && common.some(k=>/^n:\d{3,}%$/.test(k)) &&
      words.some(w=>/^[a-z]{6,}$/.test(w) && [a,b].every(r=>
        r.title.match(/\b[A-Z][A-Za-z]+\b/g)?.some(t=>t.toLowerCase()===w)))) return "event";
  if (words.length<2) return null;
  const sa=spans(x,words),sb=spans(y,words);
  const width=Math.min(sa.length,sb.length), anchors=Math.min(sa.count,sb.count);
  if (edition) {
    if (lag>6*hour || !lag || !commonAction || !/火災|火警|화재/.test(x) || !/火災|火警|화재/.test(y)) return null;
    const [later,early]=Date.parse(a.published_at)>Date.parse(b.published_at)?[x,y]:[y,x];
    if (words.some(w=>/^[가-힣]{2}구$/.test(w)) &&
        /긴급|대피|진화 중/.test(early) && /완진|진화 완료/.test(later) && /종합|속보/.test(later)) return "progression";
    if (anchors>=3 && width>=9 && sa.spread && sb.spread && [x,y].every(t=>/停工/.test(t) && /勞資|補償|解僱/.test(t))
        && /調解|協商|和解/.test(later) && !/調解|協商|和解/.test(early)) return "progression";
    return null;
  }
  if (anchors<2 || width<6) return null;
  const leadA=normalizeReport(a.summary?.slice(0,400)),leadB=normalizeReport(b.summary?.slice(0,400));
  const rows=Date.parse(a.published_at)>=Date.parse(b.published_at)?[a,b]:[b,a];
  if (compact(x)===compact(y)) return sameDispatch(rows)?"dispatch":null;
  const sameLead=leadA.length>=36 && leadA===leadB && ![x,y].includes(leadA);
  const corroborated=(title,lead,other)=>lead.length>=24 && !lead.includes(other) &&
    spans(lead,[...title].filter(t=>t.startsWith("x:")&&!other.includes(t.slice(2))).map(t=>t.slice(2))).count>=2;
  const supported=sameLead || corroborated(ta,leadB,y) || corroborated(tb,leadA,x);
  const strong=anchors>=3 && width>=8 && sa.spread && sb.spread;
  if (strong && [x,y].every(t=>/首演|首映|公演|展演|開幕/.test(t)) &&
      Array.from(x.matchAll(/[「《“"]([^」》”"]{4,28})[」》”"]/g),m=>m[1]).some(t=>y.includes(t)) &&
      /落幕|閉幕|完售/.test(x+y)) return "progression";
  if (!commonAction && !supported && !(strong && groupReports(rows).length===1)) return null;
  if (!strong && !(supported && sa.spread && sb.spread) &&
      !(commonAction && anchors>=3 && width>=8 && groupReports(rows).length===1)) return null;
  if (sameLead) return "dispatch";
  if (commonAction && stage(x)*stage(y)===2) return "progression";
  return "event";
}

// Evidence of a later action does not make it a duplicate dispatch.
// Match in publication order, with independent subject anchors below.
const transitions=[
  [/辭世|過世|病逝|逝世|離世|사망|\b(?:dies|died|death)\b/,/哀悼|追悼|悼念|致哀|告別式|追思|추모|\b(?:mourns?|tribute|funeral)\b/],
  [/傳售|出售|收購|擬購|洽談|傳將|擬將|傳出|\b(?:talks|proposes?|reportedly)\b/,/證實|正式宣布|簽約|證交所公告|簽署|\b(?:confirms?|signs?|confirmed)\b/],
  [/終止|解約|停工|停職|指控|爭議|質疑|遭批|抗議|控訴|惹議|挨批|遭控|裁掉|批評|控告|불만|\b(?:accused|alleges?|criticized|terminates?)\b/,/律師|回應|反駁|駁斥|說明|澄清|調解|道歉|반박|해명|\b(?:responds?|denies|replies|lawyer)\b/],
  [/預告|將於|將登場|將舉行|將開|明開|將抽|開跑|報名|將公布|倒數|예정|\b(?:planned|upcoming|will open)\b/,/公布|出爐|揭曉|中籤|對獎|得標|開獎|結果|발표|\b(?:announced|results?|winner)\b/],
  [/開幕|開展|首演|上映|開打|冠軍戰|首映|開跑|啟動|動工|開工|개막|\b(?:opens?|begins?|kickoff)\b/,/閉幕|落幕|完工|奪冠|竣工|揭曉|폐막|\b(?:completed|crowned|champion)\b/],
  [/參選|競選|提名|宣布角逐|候選人|출마|\b(?:campaign|candidate)\b/,/當選|落選|勝選|敗選|당선|\b(?:elected|concedes)\b/],
  [/火警|大火|惡火|火災|起火|爆炸|失聯|심정지|불…|화재|\b(?:fire|explosion|missing)\b/,/獲救|不治|罹難|\d+死|尋獲|撲滅|救出|死亡|사망|완진|\b(?:rescued|killed|extinguished)\b/],
  [/發射|升空|launch|발사/,/著陸|降落|回收|返回|入軌|登月|착륙|\b(?:lands?|landed|recovered|returns?)\b/],
  [/停駛|中斷|封閉|事故|出軌|故障|受阻|\b(?:derailed|disrupted|suspended)\b/,/復駛|搶通|復軌|修復|滑脫|復航|恢復通行|接駁|\b(?:reopens?|resumed|restored)\b/]
];
const diplomaticActions=[/宴請|宴會|餐敘|設宴|\bbanquet\b/,/頒授|授勳|贈勳|頒獎|\bdecoration ceremony\b/,/演說|發表演講|\bdelivers speech\b/];
export function conflictingActions(a,b) {
  const x=diplomaticActions.filter(r=>r.test(a.title)),y=diplomaticActions.filter(r=>r.test(b.title));
  return x.length && y.length && !x.some(r=>y.includes(r));
}

export function followTerms(row) {
  if (!["news","government_notice","official_statement"].includes(row.document_type) ||
      /^(?:federal-register|sec-|twse-|tpex-|yahoo-..-stock-news)/.test(row.source_id)) return [];
  const t=normalizeReport(row.title);
  if (/本公司|代子公司|【公告】|董事會決議|另案|另起|另一起|第二起|第二宗|또다시|another incident/.test(t) ||
      !transitions.some(pair=>pair.some(re=>re.test(t)))) return [];
  const tokens=new Set();
  for (const word of t.match(/[a-z][a-z\d-]{3,}|[\p{Script=Han}\p{Script=Hangul}]+/gu)??[]) {
    if (/^[a-z]/.test(word)) tokens.add(word);
    else for(let i=0;i+2<=word.length;i++) {
      tokens.add(word.slice(i,i+3));
      tokens.add(word.slice(i,i+2));
    }
  }
  return [...tokens].filter(w=>!reportStop.test(w)).slice(0,80).map(w=>"f:"+w);
}

export function relatedProgress(a,b,shared) {
  const lag=Date.parse(a.published_at)-Date.parse(b.published_at);
  if (!lag || Math.abs(lag)>30*hour || conflictingActions(a,b)) return false;
  const [later,early]=lag>0?[a,b]:[b,a];
  const x=normalizeReport(early.title),y=normalizeReport(later.title);
  if (compact(x)===compact(y) || mismatched(x,y,new RegExp(city.source,"g")) ||
      mismatched(x,y,/[\p{Script=Han}]{2}[鄉鎮區路]|[가-힣]{2}구/gu) ||
      mismatched(x,y,/\b[a-z]{1,8}-?\d+[a-z]*\b/g) ||
      mismatched(x,y,/\d+(?:\.\d+)?(?:億元|萬元|元|公斤|萬人|號線)/g)) return false;
  const left=facts(a),right=facts(b);
  if (left && right && !compatible(left,right)) return false;
  const phase=transitions.findIndex(([start,end])=>start.test(x) && end.test(y) && !end.test(x));
  if (phase<0 || phase===6 && Math.abs(lag)>12*hour) return false;
  // A nomination in a separate criminal case is not an election result.
  if (phase===5 && /賄選|當選無效|起訴|羈押|買票|收押|貪污|假處分|當選人涉/.test(x+y)) return false;
  if (phase===2 && /駁[:：]|回應|聲明|說明|反駁|澄清|與事實不符/.test(x)) return false;
  if (phase===6 && /숨져|숨진|사망|不治|罹難|死亡/.test(x)) return false;
  if ([4,7,8].includes(phase) &&
      (/預計|可望|有望|預定|計畫|目標|希望|拚|明年|尚未|將於|\b(?:expected|scheduled|plans?|hopes?|will)\b/.test(y) ||
       /取消|延期|喊停|失敗|\b(?:failed|aborted|cancelled|postponed)\b/.test(x))) return false;
  const valid=new Set(followTerms(a)),other=new Set(followTerms(b));
  const terms=shared.filter(t=>valid.has(t)&&other.has(t)).map(t=>t.slice(2))
    .filter(w=>!transitions[phase].some(r=>r.test(w)) && !/^(?:今天|昨晚|政府|正式|表示|當局|宣布|發生|現場|台灣|中國|日本|美國|韓國|證實|爆炸|火災|停工|律師|公司|抗議|民眾)$/.test(w))
    .sort((u,v)=>v.length-u.length||u.localeCompare(v));
  // A named work, a corroborated obituary subject, or a common launch
  // operator and vehicle type can survive completely different wording.
  const works=t=>[...t.matchAll(/[《「“"]([^》」”"]{4,28})[》」”"]/g)].map(m=>m[1]);
  if (works(x).some(w=>works(y).includes(w)) && terms.length>=3 && Math.abs(lag)<12*hour) return true;
  if (subjectConflict(x,y)) return false;
  if (phase===0 && terms.some(w=>w.length>=3 && normalizeReport(early.summary).includes(w) &&
      [x,y].every(t=>t.includes(w)) && !/演員|明星|藝人|導演|享壽/.test(w)) &&
      /享壽|享年|歲|\baged\b/.test(x) && /辭世|過世|病逝|逝世|離世|\bdeath\b/.test(y)) return true;
  const latin=terms.some(w=>/^[a-z]{4,}$/.test(w) && [a,b].every(r=>
    r.title.match(/\b[A-Z][A-Za-z]+\b/g)?.some(t=>t.toLowerCase()===w)));
  if (phase===7 && latin && [x,y].every(t=>/火箭|rocket|太空船|spacecraft/.test(t)) &&
      /booster|助推|推進器/.test(x) && /回收|recover/.test(y)) return true;
  if (!terms.length) return false;
  const l=spans(x,terms),r=spans(y,terms);
  if (phase===6 && mismatched(x,y,/工廠|民宅|倉庫|醫院|旅館|住宅|商店|주택|공장|빌라/g)) return false;
  if (phase===3 && !mismatched(x,y,/\d+元/g) && /\d+元/.test(x) && /\d+元/.test(y) &&
      terms.some(w=>w.length>=3 && !/活動|獎金|領取/.test(w)) && /抽/.test(x) && /抽/.test(y)) return true;
  return l.spread && r.spread && Math.min(l.count,r.count)>=2 &&
    Math.min(l.length,r.length)>=(latin?7:8) && terms.some(w=>w.length>=3);
}
