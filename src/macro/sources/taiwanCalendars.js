import { createSourceResult } from "../../atlasContracts.js";
import { buildReleaseId, dateOnly } from "../period.js";
import { officialUrl } from "./officialParsing.js";

const statistics = "https://www.stat.gov.tw/News_NoticeCalendar.aspx?n=3717&page=1&PageSize=50";
const meetings = "https://www.cbc.gov.tw/tw/lp-357-1.html";
function entry(group, kind, key, stage, day, time, url, rawIndex) {
  const date = dateOnly(day);
  return {id:buildReleaseId("TW",group,kind,key,stage),release_group:group,period_kind:kind,reference_period:key,
    release_stage:stage,calendar_source_url:url,raw_fetch_index:rawIndex,
    scheduled_at:new Date(date+"T"+(time || "00:00")+":00+08:00").toISOString(),
    scheduled_semantics:time ? "official_calendar" : "official_meeting_date_asia_taipei",
    ...(kind==="event"?{period_start:date,period_end:new Date(Date.parse(date)+86400000).toISOString().slice(0,10)}:{})};
}
export function parseStatisticsCalendar(html) {
  const json = html.match(/\bvar VueData\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i);
  if (!json) throw new Error("DGBAS calendar data missing");
  const {list, year, month} = JSON.parse(json[1]);
  if (!Number.isInteger(year)||!Number.isInteger(month)||month<1||month>12) throw new Error("Invalid calendar origin");
  const releases=new Map(), warnings=[], seen=new Set();
  const priceSeries = new Map();
  for (const row of list) {
    const url=officialUrl(row.ContentUrl,"www.stat.gov.tw"), code=new URL(url).searchParams.get("MetaI_D");
    if (row.DeptName!=="行政院主計總處"||!["158","1331","166","1826"].includes(code)) continue;
    seen.add(code);
    const price=["166","1826"].includes(code), group=price?"tw_prices":"tw_gdp", kind=price?"month":"quarter";
    for (const [offset,days] of row.timedatas.entries()) for (const item of days) {
      const ref=price?item.notice.match(/\((\d{2,3})(\d{2})\)$/):item.notice.match(/(\d{2,3})Q([1-4])\)$/);
      const origin=new Date(Date.UTC(year+1911,month-1+offset,1)).toISOString().slice(0,7);
      const deadline = String(item.date).match(/^(\d{1,2})日以前$/);
      if (code === "158" && ref && deadline) {
        // The last quarter in the revision range identifies the new release.
        // The displayed time does not establish which day will be chosen.
        const key = (Number(ref[1])+1911) + "-Q" + ref[2];
        const id = buildReleaseId("TW",group,kind,key,"not_applicable");
        const date = dateOnly(origin + "-" + deadline[1].padStart(2,"0"));
        if (releases.has(id) && releases.get(id).deadline_date !== date) throw new Error("Conflicting GDP deadlines");
        releases.set(id,{id,release_group:group,period_kind:kind,reference_period:key,release_stage:"not_applicable",
          scheduled_at:null,scheduled_semantics:"official_deadline_asia_taipei",deadline_date:date,
          deadline_notice:item.date,period_notice:item.notice,calendar_source_url:url,raw_fetch_index:0});
        continue;
      }
      if (!ref || !/^\d{1,2}$/.test(item.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) {
        warnings.push("official_calendar_imprecise:"+code+":"+item.notice+":"+item.date); continue;
      }
      const key=(Number(ref[1])+1911)+(price?"-":"-Q")+ref[2];
      const event=entry(group,kind,key,code==="1331"?"advance":"not_applicable",origin+"-"+String(item.date).padStart(2,"0"),item.time,url,0);
      if (releases.has(event.id) && releases.get(event.id).scheduled_at!==event.scheduled_at) throw new Error("CPI/PPI schedules disagree");
      if (price) {
        if (!priceSeries.has(event.id)) priceSeries.set(event.id, new Set());
        priceSeries.get(event.id).add(code);
      }
      releases.set(event.id,event);
    }
  }
  if (seen.size!==4 || !releases.size) throw new Error("Official calendar missing core series");
  if (!priceSeries.size || [...priceSeries.values()].some(codes => codes.size !== 2)) {
    warnings.push("official_calendar_unpaired_prices");
  } else if (warnings.length && warnings.every(w => /^official_calendar_imprecise:(158|1331):/.test(w))) {
    // A GDP deadline is not a release timestamp. Keep the shared calendar
    // partial while recording that every price date had both CPI and PPI.
    warnings.push("official_calendar_verified:tw_prices");
  }
  return {releases:[...releases.values()],warnings};
}
async function collectStatistics({source,http,now}) {
  const startedAt=now(), feed=await http.getText(statistics,{conditional:false,accept:"text/html",timeoutMs:source.timeoutMs});
  const {releases,warnings}=parseStatisticsCalendar(feed.data);
  return createSourceResult({source,startedAt,finishedAt:now(),fetches:[feed],macroBatch:{kind:"calendar",releases},
    counts:{processed_item_count:releases.length},warnings,completeness:{status:warnings.length?"partial":"complete"}});
}
async function collectMeetings({source,http,now}) {
  const startedAt=now(), index=await http.getText(meetings,{conditional:false}), fetches=[index], releases=[];
  const urls=new Set([...index.data.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>\s*\d{2,3}年中央銀行理監事聯席會議預定日期\s*<\/a>/g)]
    .map(m=>officialUrl(new URL(m[1],meetings).href,"www.cbc.gov.tw")));
  for (const url of urls) {
    const page=await http.getText(url,{conditional:false}), raw=fetches.push(page)-1;
    const dates=[...page.data.matchAll(/<p[^>]*>\s*(\d{2,3})年(\d{1,2})月(\d{1,2})日\s*<\/p>/g)];
    if (!dates.length) throw new Error("CBC meeting calendar dates missing");
    for(const [,year,month,day] of dates) {
      const date=(Number(year)+1911)+"-"+month.padStart(2,"0")+"-"+day.padStart(2,"0");
      releases.push(entry("tw_cbc","event",date,"not_applicable",date,null,url,raw));
    }
  }
  if (!releases.length) throw new Error("CBC calendar index has no meeting schedule");
  return createSourceResult({source,startedAt,finishedAt:now(),fetches,macroBatch:{kind:"calendar",releases},
    counts:{processed_item_count:releases.length}});
}
export const taiwanCalendars=[
  {id:"tw-dgbas-calendar",name:"主計總處預告發布時間表",attribution:"行政院主計總處",docsUrl:statistics,run:collectStatistics},
  {id:"tw-cbc-calendar",name:"央行理監事聯席會議預定日期",attribution:"中央銀行",docsUrl:meetings,run:collectMeetings}
].map(s=>({...s,homepage:s.docsUrl,providerType:"official_html",sourceClass:"official_calendar",authorityClass:"official",
  documentType:"market_observation",domains:["finance"],languages:["zh-TW"],countries:["TW"],cadenceMs:21600000,
  timeoutMs:15000,defaultEnabled:true,catchupMode:"provider_history",policyNote:"Official schedule, Asia/Taipei; preserve publication precision."}));
