import assert from "node:assert/strict";
import test from "node:test";
import { createSourceResult } from "../src/atlasContracts.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { createMacroCapabilities } from "../src/macro/capabilities.js";
import { CLAIMS_SCHEDULE_URL } from "../src/macro/sourceIndicators.js";
import { upcomingClaimsCalendar } from "../src/macro/sources/claimsParser.js";
import { readTaiwanRelease } from "../src/macro/sources/taiwan.js";

const now = () => "2026-12-19T12:00:00.000Z";
function isolated(t, id) {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const source = buildSourceRegistry(loadConfig({ MACRO_PDFTOTEXT_PATH: "fixture-only", SOURCE_DOL_CLAIMS_CALENDAR_ENABLED: "true" })).get(id);
  store.registerSources([source]);
  const capabilities = createMacroCapabilities({ store, clock: () => new Date(now()) }, Error);
  return {
    source,
    ingest(result) {
      const runId = store.beginSourceRun(source, now());
      const saved = processSourceResult(store, runId, result, now());
      store.finishSourceRun(runId, { ...saved, finishedAt: now() });
      return saved;
    },
    read: release_id => capabilities.macroRelease({ release_id }).data
  };
}

const holiday = "Wednesday, December 23rd, 2026";
const latest = { reference_period: "2026-12-12" };
const schedule = dates => "<p>Publication Schedule: Published each week on Thursday morning at 8:30am EST.</p>" +
  "<table><tr><th>Release Date</th><th>Release Time</th></tr>" +
  dates.map(date => "<tr><td>" + date + "</td><td>8:30 AM EST</td></tr>").join("") + "</table>";

test("DOL ordinal exception revises only the affected week and preserves the old calendar version", t => {
  const { source, ingest, read } = isolated(t, "dol-claims-calendar");
  const horizon = "Wednesday, November 24, 2027";
  for (const dates of [[horizon], [holiday, horizon]]) {
    const rawPayload = schedule(dates);
    const releases = upcomingClaimsCalendar(rawPayload, latest, 0);
    assert.equal(releases.at(-1).scheduled_at, "2027-11-24T13:30:00.000Z");
    ingest(createSourceResult({ source, startedAt: now(), finishedAt: now(),
      fetches: [{ url: CLAIMS_SCHEDULE_URL, status: 200, rawPayload }],
      macroBatch: { kind: "calendar", releases }, counts: { processed_item_count: releases.length } }));
  }
  const week = read("US_CLAIMS_2026-12-19");
  assert.equal(week.scheduled_at, "2026-12-23T13:30:00.000Z");
  assert.deepEqual(week.calendar_versions.map(v => v.scheduled_at), [week.scheduled_at, "2026-12-24T13:30:00.000Z"]);
  assert.equal(week.calendar_versions[0].source_url, CLAIMS_SCHEDULE_URL);
  assert.equal(week.status, "scheduled");
  assert.deepEqual(week.observations, []);
  assert.equal(read("US_CLAIMS_2026-12-26").scheduled_at, "2026-12-31T13:30:00.000Z");
  const rawPayload = schedule([horizon]);
  const releases = upcomingClaimsCalendar(rawPayload, latest, 0);
  assert.throws(() => ingest(createSourceResult({ source, startedAt: now(), finishedAt: now(),
    fetches: [{ url: source.docsUrl, status: 200, rawPayload }],
    macroBatch: { kind: "calendar", releases } })), /DOL schedule capture mismatch/);
  assert.deepEqual(read(week.id).calendar_versions, week.calendar_versions);
  assert.equal(read(week.id).scheduled_at, week.scheduled_at);
});

test("DOL holiday ordinals still require valid suffixes, dates and matching weekdays", () => {
  const parse = date => upcomingClaimsCalendar(schedule([date]), latest, 1);
  assert.equal(parse("Wednesday, November 10th, 2027").at(-1).scheduled_at, "2027-11-10T13:30:00.000Z");
  assert.throws(() => parse(holiday.replace("23rd", "23th")), /DOL/);
  assert.throws(() => parse(holiday.replace("Wednesday", "Tuesday")), /weekday mismatch/);
  assert.throws(() => parse("Monday, February 29th, 2027"), /date/);
  assert.throws(() => upcomingClaimsCalendar(schedule([holiday, holiday.replace("rd,", ",")]), latest, 1), /Duplicate/);
});

const cbcTitle = "中央銀行理監事聯席會議決議新聞稿";
const cbcUrl = "https://www.cbc.gov.tw/tw/cp-357-197347-b0c83-1.html";
const labels = "本行重貼現率、擔保放款融通利率及短期融通利率";
const hike = "各調升0.125個百分點，分別由年息2%、2.375%及4.25%調整為2.125%、2.5%及4.375%，自本年12月18日起實施。";
const cbcPage = wording => '<h2>' + cbcTitle + '</h2><div class="publish_time"><time>2026-12-17</time></div><p>' + labels + wording + '</p>';
const parseCbc = wording => readTaiwanRelease("tw_cbc", cbcPage(wording), cbcUrl, cbcTitle, 1);

test("CBC three-rate adjustment persists the new levels, signed basis points and separate date-only effectiveness", async t => {
  const { source, ingest, read } = isolated(t, "tw-cbc-decision");
  const http = { getText: async url => {
    const data = url === source.docsUrl ? '<a href="' + cbcUrl + '">' + cbcTitle + '</a>' : cbcPage(hike);
    return { url, status: 200, data, rawPayload: data };
  }};
  for (let i = 0; i < 2; i++) assert.equal(ingest(await source.run({ source, http, now })).status, "success");
  const release = read("TW_TW_CBC_2026-12-17");
  assert.equal(release.status, "released");
  assert.equal(release.acquisition_status, "complete");
  assert.equal(release.source_published_at, null);
  assert.equal(release.official_publication_date, "2026-12-17");
  assert.equal(release.effective_date, "2026-12-18");
  assert.equal(release.effective_at, null);
  assert.equal(release.decision_history.length, 1);
  assert.equal(release.policy_decision.decision_type, "hike");
  assert.equal(release.policy_decision.announced_change_bps, 12.5);
  assert.equal(release.policy_decision.effective_date, release.effective_date);
  assert.equal(release.policy_decision.effective_time_status, "date_only");
  assert.ok(release.observations.every(o => o.raw_fetch_id === release.policy_decision.raw_fetch_id));
  assert.deepEqual(Object.fromEntries(release.observations.map(o => [o.indicator_id, o.actual])), {
    TW_CBC_DISCOUNT_RATE: 2.125, TW_CBC_SECURED_RATE: 2.5, TW_CBC_SHORT_RATE: 4.375
  });
  const inconsistent = await source.run({ source, http, now });
  inconsistent.macro_batch.batches[0].observations[0].actual = 2;
  assert.throws(() => ingest(inconsistent), /CBC rate\/observation mismatch/);
  const wrongCapture = await source.run({ source, http, now });
  wrongCapture.macro_batch.batches[0].decision.raw_fetch_index = 0;
  assert.throws(() => ingest(wrongCapture), /Invalid CBC decision lineage/);
  assert.deepEqual(read(release.id), release);
});

test("CBC cuts require all three signed deltas to agree, while holds keep their original semantics", () => {
  const cut = parseCbc("各調降0.125個百分點，分別由年息2.125%、2.5%及4.375%調整為2%、2.375%及4.25%。");
  assert.equal(cut.decision.decision_type, "cut");
  assert.equal(cut.decision.announced_change_bps, -12.5);
  assert.equal(cut.release.effective_date, undefined);
  const hold = parseCbc("，分別維持年息2%、2.375%及4.25%。");
  assert.equal(hold.decision.decision_type, "hold");
  assert.equal(hold.decision.announced_change_bps, 0);
  assert.throws(() => parseCbc(hike.replace("2.5%", "2.6%")), /CBC/);
  assert.throws(() => parseCbc(hike.replace("調升", "調降")), /CBC/);
  assert.throws(() => parseCbc(hike.replace("12月18日", "12月16日")), /date/);
  assert.throws(() => parseCbc(hike.replace("12月18日", "12月32日")), /date/);
  assert.throws(() => parseCbc(hike + labels + hike), /CBC/);
});
