import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { migrateRawArchive } from "../src/rawArchive.js";
import { migrateChangeJournal } from "../src/macro/changeJournal.js";
import { rollbackRawArchive } from "../scripts/rollback-raw-archive.mjs";
import { homeScopeFromSearch } from "../public/newsroomPresentationModel.js";
import { countriesForRegions, deriveRegionalRelevance } from "../src/atlasPromotion.js";
import { parseStatisticsCalendar } from "../src/macro/sources/taiwanCalendars.js";
import { taiwanMacroSources } from "../src/macro/sources/taiwan.js";
import { usIssuerNews } from "../src/sources/finance/usIssuerNews.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";

test("DGBAS reconciles legacy DC.Date only against the archived posting date", async t => {
  const source = buildSourceRegistry(loadConfig({})).get("tw-dgbas-prices");
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources([source]);
  const title = "115年9月消費者物價指數(CPI)年增率漲2.73％，生產者物價指數(PPI)年增率漲18.12％";
  const now = () => "2026-12-12T00:00:00.000Z";
  async function collect(posted, legacy = false) {
    const http = { getText: async url => {
      const data = url === source.docsUrl ? '<a href="/News_Content.aspx?n=2668&s=1">' + title + '</a>'
        : '<meta name="DC.Date" content="2026-10-13"><meta property="og:title" content="' + title + '"><span>張貼日期：' + posted + '</span>';
      return { url, status: 200, data, rawPayload: data };
    }};
    const result = await source.run({ source, http, now });
    if (legacy) result.macro_batch.batches[0].release.source_published_at = "2026-10-12T16:00:00.000Z";
    processSourceResult(store, store.beginSourceRun(source, now()), result, now());
  }
  await collect("115-10-07", true);
  await assert.rejects(collect("115-10-08"), /requires reconciliation/);
  await collect("115-10-07");
  await collect("115-10-07");
  const rows = store.db.prepare("SELECT * FROM macro_observations").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source_published_at, "2026-10-06T16:00:00.000Z");
  assert.equal(JSON.parse(rows[0].metadata_json).legacy_dc_timestamp, "2026-10-12T16:00:00.000Z");
});

test("home priority is independent of explicit global and single-country bookmarks", () => {
  assert.equal(homeScopeFromSearch("").presentation, "taiwan_us_focus");
  assert.equal(homeScopeFromSearch("?country=JP").presentation, "global");
  assert.equal(homeScopeFromSearch("?presentation=global").presentation, "global");
  assert.deepEqual(countriesForRegions(["EAST_ASIA"]), ["TW","JP"]);
  assert.deepEqual(deriveRegionalRelevance({locations:[{country_code:"US"}]},[]).map(s=>s.region_code),["US"]);
});

test("DGBAS calendar rolls into the next year and leaves imprecise deadlines unknown", () => {
  const rows = ["166","1826","158","1331"].map((code,index)=>({DeptName:"行政院主計總處",
    ContentUrl:"https://www.stat.gov.tw/metadata.aspx?MetaI_D="+code,
    timedatas:[[],[{date:"3",time:"16:00",notice:index<2?"(11512)":"(115Q4)"},
      {date:"15日前",time:"",notice:"(11512)"}]]}));
  const result=parseStatisticsCalendar("<script>var codes=[];var VueData="+JSON.stringify({list:rows,year:115,month:12})+"</script>");
  assert.equal(result.releases.length,3);
  assert.equal(result.releases[0].scheduled_at,"2027-01-03T08:00:00.000Z");
  assert.equal(result.warnings.length,4);
  const parse = () => parseStatisticsCalendar("<script>var VueData="+JSON.stringify({list:rows,year:115,month:12})+"</script>");
  for (const row of rows.slice(0,2)) row.timedatas[1].pop();
  assert.ok(parse().warnings.includes("official_calendar_verified:tw_prices"));
  rows[1].timedatas[1][0].time="17:00";
  assert.throws(parse,/schedules disagree/);
  rows[1].timedatas[1].pop();
  assert.ok(parse().warnings.includes("official_calendar_unpaired_prices"));
  assert.ok(!parse().warnings.includes("official_calendar_verified:tw_prices"));
});

test("DGBAS watch isolates the scheduled period and stage while normal collection revisits older bulletins", async () => {
  const source = taiwanMacroSources.find(row => row.macroGroup === "tw_gdp");
  const titles = ["115年第3季經濟成長率 saar為2.1%, yoy為3.2%", "115年第3季經濟成長率概估統計 saar為2.0%, yoy為3.1%", "115年第2季經濟成長率 saar為1.0%, yoy為3.0%"];
  const index = titles.map((title,i) => '<a href="/News_Content.aspx?s='+i+'">'+title+'</a>').join("");
  const requested = [];
  const http = {getText: async url => {
    requested.push(url);
    const data = url === source.docsUrl ? index : '<meta name="DC.Date" content="2026-11-27"><meta property="og:title" content="'+titles[Number(new URL(url).searchParams.get("s"))]+'">';
    return {url,status:200,data,rawPayload:data};
  }};
  async function run(watchReleases) {
    requested.length = 0;
    return source.run({source,http,now:()=>"2026-11-27T08:00:00.000Z",watchReleases});
  }
  const due = await run([{reference_period:"2026-Q3",release_stage:"not_applicable"}]);
  assert.equal(requested.length,2);
  assert.equal(due.documents[0].raw_metadata.macro_release_id,"TW_TW_GDP_2026-Q3");
  assert.equal(due.counts.intentionally_skipped_count,2);
  const early = await run([{reference_period:"2026-Q4",release_stage:"advance"}]);
  assert.equal(requested.length,1);
  assert.equal(early.documents.length,0);
  assert.equal((await run([])).documents.length,3);
  assert.equal(requested.length,4);
});

test("date-only CBC meetings overlap a midday query without becoming overdue at midnight", () => {
  const store = openAtlasStore(":memory:");
  try {
    const id = "TW_TW_CBC_2026-12-17", start = "2026-12-16T16:00:00.000Z";
    store.db.prepare(`INSERT INTO macro_releases(id,release_group,reference_period,period_kind,period_key,period_start,period_end,requirements_json,scheduled_at,scheduled_semantics)
      VALUES(?, 'tw_cbc', '2026-12-17','event','2026-12-17','2026-12-17','2026-12-18','{}', ?, 'official_meeting_date_asia_taipei')`).run(id,start);
    const from = "2026-12-17T05:00:00.000Z", to = "2026-12-17T05:10:00.000Z";
    assert.equal(store.listMacroReleases({from,to,group:"tw_cbc"})[0].id,id);
    assert.equal(store.macro.latestDue("tw_cbc",to), null);
    assert.equal(store.macro.latestDue("tw_cbc","2026-12-17T16:00:00.000Z").id,id);
    assert.deepEqual(store.listMacroReleases({from:"2026-12-17T16:00:00.000Z",to:"2026-12-17T17:00:00.000Z",group:"tw_cbc"}),[]);
  } finally { store.close(); }
});

test("issuer RSS excludes non-issuer links and stores metadata only",async()=>{
  const source=usIssuerNews.find(entry => entry.id === "apple-newsroom");
  const body='<rss><item><title>Official</title><link>https://www.apple.com/newsroom/story/</link><description>private full text</description></item><item><title>Other</title><link>https://example.org/</link></item></rss>';
  const result=await source.run({source,http:{getText:async()=>({url:source.docsUrl,status:200,data:body,rawPayload:body})},now:()=>new Date().toISOString()});
  assert.equal(result.counts.failed_count,1);
  assert.equal(result.documents[0].raw_metadata.entity_hints[0].identifier.value,"AAPL");
  assert.doesNotMatch(result.fetches[0].payload_text,/private full text/);
});

test("archive downgrade and forward adoption retain the unified journal and producers",()=>{
  const store=openAtlasStore(":memory:");
  try {
    const db=store.db;
    const triggers=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'atlas_change_%' ORDER BY name").all();
    const before=triggers();
    assert.equal(before.length,6);
    const now=new Date().toISOString();
    const prior=db.prepare("SELECT count(*) AS n FROM atlas_change_sequence").get().n;
    assert.equal(rollbackRawArchive(db).retained_change_journal,true);
    assert.deepEqual(triggers(),before);
    migrateRawArchive(db,now);
    migrateChangeJournal(db,now);
    migrateChangeJournal(db,now);
    assert.equal(db.prepare("SELECT count(*) AS n FROM atlas_change_sequence").get().n,prior);
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(),undefined);
  } finally {store.close();}
});
