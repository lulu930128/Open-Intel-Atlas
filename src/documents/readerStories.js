import { createHash } from "node:crypto";
import { groupReports } from "../newsroom/storyGroups.js";

export function taipeiDay(at) {
  return new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10);
}

const fold=text=>text.normalize("NFKC").replaceAll("臺","台").trim();
const compact=text=>fold(text).replace(/[\s\p{P}]+/gu,"");

// A bucket is a candidate set only. Never infer a common incident from a
// region, an operator or a named hazard on its own.
function incident(title) {
  const rail=title.match(/(台鐵|高鐵|台北捷運|高雄捷運)(?:(新?自強號|區間車|莒光號|普悠瑪號|太魯閣號)|(?:第?\d+車次))?([\p{Script=Han}]{2,3})(?:站|事故車廂)/u);
  if (rail && /出軌|復軌|馱運|脫軌/.test(title) && !/撞人|闖入|落石|另一|另起|第二起|另輛/.test(title)) {
    const train=title.match(/(\d+)車次/)?.[1];
    return {key:["derailment",rail[1],rail[3]],vehicle:rail[2]??title.match(/新?自強號|區間車|莒光號|普悠瑪號|太魯閣號/)?.[0],train,
      stage:/馱運|拖帶/.test(title)?"tow":/立案|調查/.test(title)?"investigation":
        /復駛|恢復|搶修完成/.test(title)?"service":/復軌/.test(title)?"repair":"incident"};
  }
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
  const title=fold(doc.title);
  const episode=incident(title);
  const exact=compact(title);
  if (!episode && (doc.documentType!=="news" || exact.length<14)) return null;
  return createHash("sha256").update(JSON.stringify([taipeiDay(doc.publishedAt),episode?.key??exact])).digest("hex");
}

function progression(rows) {
  const details=rows.map(r=>incident(fold(r.title)));
  if (!details.every(Boolean)) return false;
  const distinct=k=>new Set(details.map(d=>d[k]).filter(Boolean)).size;
  if (distinct("vehicle")>1 || distinct("train")>1 || distinct("stage")<2) return false;
  if (details[0].key[0]==="derailment") {
    // An unnamed recovery vehicle must be corroborated by a report
    // naming the affected train in that stage, not just the station.
    if (!distinct("vehicle") && !distinct("train")) return false;
    const identified=new Set(details.filter(d=>d.vehicle||d.train).map(d=>d.stage));
    if (!details.every(d=>identified.has(d.stage))) return false;
  }
  return true;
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
  return rows?.length>1 && progression(rows);
}

export function reportSet(rows) {
  return createHash("sha256").update(JSON.stringify(rows.map(r=>r.document_id))).digest("base64url");
}

export function bindReports(group,aliases) {
  const events=new Set(group.map(r=>r.event_id).filter(Boolean));
  if (events.size>1) return;
  const anchor=events.values().next().value ?? group[0].document_id;
  for (const r of group) if (!r.event_id && r.document_id!==anchor) aliases.set(r.document_id,anchor);
}

export function reportAliases(rows) {
  const buckets=new Map(), aliases=new Map();
  for (const row of rows) {
    if (!buckets.has(row.signature)) buckets.set(row.signature,[]);
    buckets.get(row.signature).push(row);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length<2) continue;
    const groups=progression(bucket)?[bucket]:groupReports(bucket).filter(sameDispatch);
    for (const group of groups) bindReports(group,aliases);
  }
  return aliases;
}
