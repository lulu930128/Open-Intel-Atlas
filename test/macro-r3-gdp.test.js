import assert from "node:assert/strict";
import test from "node:test";
import {join} from "node:path";
import {createVerificationDirectory} from "../scripts/lib/verification-output.mjs";
import {loadConfig} from "../src/config.js";
import {createCollector} from "../src/atlasCollector.js";
import {openAtlasStore} from "../src/atlasStore.js";
import {buildSourceRegistry} from "../src/atlasSourceRegistry.js";
import {createMacroCapabilities} from "../src/macro/capabilities.js";
import {pendingWatchReleases} from "../src/macro/scheduler.js";
import {parseGdp, GDP_INDEX, GDP_ARCHIVE} from "../src/macro/sources/gdpParser.js";

const current="2026-12-26T06:55:00.000Z";
const config=loadConfig({SOURCE_BEA_GDP_CALENDAR_ENABLED:"true",SOURCE_BEA_GDP_RELEASE_ENABLED:"true"});
const registry=buildSourceRegistry(config);
const url="https://www.bea.gov/news/2026/gdp-third-estimate-industries-corporate-profits-state-gdp-and-state-personal-income-";
const old=url+"2nd", latest=url+"3rd";
const archive='<a href="'+old+'">GDP (Third Estimate), 2nd Quarter 2026</a>';
const index='<a href="'+latest+'">Current</a>';

function bulletin(q) {
  const second=q===2, ordinal=second?"2nd":"3rd";
  return '<link rel="canonical" href="'+url+ordinal+'" />'+
    '<h1>GDP (Third Estimate), Industries, Corporate Profits, State GDP, and State Personal Income, '+ordinal+' Quarter 2026</h1>'+
    'EMBARGOED UNTIL RELEASE AT 8:30 a.m. '+(second?'EDT, Wednesday, September 30, 2026':'EST, Wednesday, December 23, 2026')+
    '<table><caption>Percent change (SAAR) from 2026:Q'+(q-1)+' to 2026:Q'+q+'</caption>'+
    '<tr><th></th><th>Advance Estimate</th><th>Second Estimate</th><th>Third Estimate</th></tr>'+
    ['Real GDP','Current-dollar GDP','Real final sales to private domestic purchasers','PCE price index','PCE price index excluding food and energy']
      .map((label,i)=>'<tr><td>'+label+'</td><td>0</td><td>1</td><td>'+(q+i)+'</td></tr>').join("")+
    '</table><table><tr><td>Real GDP</td><td>Previous Estimate</td><td>Revised Estimate</td></tr></table>'+
    'Next release: January 28, 2027, at 8:30 a.m. EST GDP (Advance Estimate), 4th Quarter and Year 2026';
}

function transport(pages) {
  return { getText:async url=>{
    const data=pages.get(url);
    if (!data) throw new Error("fixture unavailable");
    return {url,status:200,data,rawPayload:data};
  }};
}

test("BEA compact third-estimate URL must agree with heading, canonical URL, publication year and SAAR table",()=>{
  const html=bulletin(3);
  const result=parseGdp(html,latest);
  assert.equal(result.observations[0].actual,3);
  assert.equal(result.calendars[1].id,"US_GDP_2026-Q4_ADVANCE");
  assert.throws(()=>parseGdp(html,old),/identity/);
  assert.throws(()=>parseGdp(html.replace(latest,old),latest),/identity/);
  assert.throws(()=>parseGdp(html.replace("Third Estimate","Second Estimate"),latest),/identity/);
  assert.throws(()=>parseGdp(html.replace("December 23, 2026","December 23, 2025"),latest),/identity/);
  assert.throws(()=>parseGdp(html.replace("to 2026:Q3","to 2026:Q1"),latest),/units/);
});

test("BEA gap uses only the matching archive release and keeps current data when the archive is missing",async t=>{
  const store=openAtlasStore(":memory:");
  t.after(()=>store.close());
  store.registerSources(registry.all);
  const pages=new Map([[GDP_INDEX,index],[latest,bulletin(3)]]);
  const collector=createCollector({store,config,registry,http:transport(pages),clock:()=>new Date(current)});
  const sourceId="bea-gdp-calendar",runId=store.beginSourceRun(registry.get(sourceId),current);
  const due=parseGdp(bulletin(2),old).calendars[0];
  store.saveMacroBatch({kind:"calendar",releases:[due]},{sourceId,runId,rawFetchIds:[],fetchedAt:current});
  store.finishSourceRun(runId,{status:"success",finishedAt:current});
  const first=await collector.runSource("bea-gdp-release");
  assert.equal(first.status,"partial");
  assert.equal(first.inserted_count,5);
  assert.equal(store.getMacroRelease(due.id).first_observed_at,null);
  pages.set(GDP_ARCHIVE,archive);
  pages.set(old,bulletin(2));
  const second=await collector.runSource("bea-gdp-release");
  assert.equal(second.status,"success");
  assert.equal(second.inserted_count,5);
  assert.equal(store.getMacroRelease(due.id).first_observed_at,current);
  assert.equal(store.getMacroRelease(due.id).source_published_at,"2026-09-30T12:30:00.000Z");
  assert.equal(store.db.prepare("SELECT count(*) n FROM macro_observations o JOIN raw_fetch_records r ON o.raw_fetch_id=r.id WHERE o.source_url=r.request_url").get().n,10);
  assert.equal((await collector.runSource("bea-gdp-release")).inserted_count,0);
  assert.equal(store.macro.maxSequence(),10);
});

function calendar(date) {
  const list=["158","1331","166","1826"].map((code,i)=>({
    DeptName:"行政院主計總處",ContentUrl:"https://www.stat.gov.tw/metadata.aspx?MetaI_D="+code,
    timedatas:[[{date:i?"3":date,time:"16:00",notice:i===0?"(115Q3~115Q4)":i===1?"(115Q4)":"(11601)"}]]
  }));
  return "<script>var VueData="+JSON.stringify({year:116,month:2,list})+"</script>";
}

test("DGBAS deadline survives reopening without an invented time or a watch, then gives way to an exact date",async t=>{
  const path=join(createVerificationDirectory("r3-deadline"),"calendar.sqlite");
  const source=registry.get("tw-dgbas-calendar");
  const pages=new Map([[source.docsUrl,calendar("26日以前")]]);
  const collect=store=>createCollector({store,config,registry,http:transport(pages),clock:()=>new Date(current)}).runSource(source.id);
  const first=openAtlasStore(path);
  try {
    first.registerSources(registry.all);
    assert.equal((await collect(first)).status,"success");
    assert.equal((await collect(first)).inserted_count,0);
  } finally {first.close();}
  const store=openAtlasStore(path);
  t.after(()=>store.close());
  const macro=createMacroCapabilities({store,clock:()=>new Date(current)},Error);
  const request={from:"2027-02-01",to:"2027-03-01",group:"tw_gdp"};
  const id="TW_TW_GDP_2026-Q4";
  const result=macro.macroCalendar(request);
  assert.equal(result.deadlines.length,1);
  assert.equal(result.deadlines[0].deadline_date,"2027-02-26");
  assert.equal(result.deadlines[0].deadline_notice,"26日以前");
  assert.equal(result.deadlines[0].scheduled_at,null);
  assert.equal(result.data.some(row=>row.id===id),false);
  assert.equal(macro.macroRelease({release_id:id}).data.schedule_precision,"deadline");
  assert.deepEqual(pendingWatchReleases(store,"tw_gdp","2027-02-26T08:00:00.000Z"),[]);
  assert.notEqual(store.macro.latestDue("tw_gdp","2027-02-26T15:59:59.999Z")?.id,id);
  assert.equal(store.macro.latestDue("tw_gdp","2027-02-26T16:00:00.000Z")?.id,id);
  pages.set(source.docsUrl,calendar("25"));
  assert.equal((await collect(store)).status,"success");
  assert.equal(macro.macroCalendar(request).deadlines.length,0);
  assert.equal(store.getMacroRelease(id).scheduled_at,"2027-02-25T08:00:00.000Z");
  assert.equal(store.db.prepare("SELECT count(*) n FROM macro_calendar_deadlines").get().n,1);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(),[]);
});
