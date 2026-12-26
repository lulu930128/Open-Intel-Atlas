import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { stableId } from "../src/core/utils.js";
import { createCollector, startCollectorScheduler } from "../src/atlasCollector.js";
import { hazardSources } from "../src/atlasAdaptersHazards.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { processSourceResult } from "../src/atlasPipeline.js";

const source = hazardSources.find(s => s.id === "gdacs-events");
const now = () => "2026-12-26T05:00:00.000Z";
const point = { type: "Point", coordinates: [-60.5686, 1.5588] };
// EVENTS4APP, WF 1034700, episode 10. Only fields relevant to the adapter.
const fire = {
  eventtype: "WF", eventid: 1034700, episodeid: 10, name: "Forest fires in Brazil",
  country: "Brazil", iso3: "BRA", source: "GWIS", alertlevel: "Green", alertscore: 1,
  affectedcountries: [{ iso2: "BR", iso3: "BRA", countryname: "Brazil" }],
  severitydata: { severity: 7127, severitytext: "Green impact for forestfire in 7127 ha", severityunit: "ha" },
  url: { report: "https://www.gdacs.org/report.aspx?eventid=1034700&episodeid=10&eventtype=WF" },
  fromdate: "2026-12-10T00:00:00", todate: "2026-12-25T00:00:00", datemodified: "2026-12-25T20:16:16"
};
const feature = (changes = {}, geometry = point) => ({ type: "Feature", geometry, properties: { ...fire, ...changes } });
function collect(features, clock = now) {
  const data = { type: "FeatureCollection", features };
  return source.run({ source, now: clock, http: { async getJson(url) {
    return { url, data, status: 200, rawPayload: JSON.stringify(data) };
  } } });
}

test("GDACS WF retains identity, alert, origin, raw affected countries and centroid", async () => {
  const result = await collect([feature()]);
  const [doc] = result.documents;
  const meta = doc.raw_metadata;
  assert.doesNotMatch(JSON.stringify(doc), /\[object Object\]/);
  assert.equal(doc.external_id, "WF:1034700");
  assert.equal(meta.event_key, "gdacs:WF:1034700");
  assert.equal(meta.event_type_candidate, "hazards.wildfire");
  assert.equal(meta.event_type, "WF");
  assert.equal(meta.alert_level, "Green");
  assert.equal(meta.alert_score, 1);
  assert.equal(meta.raw_severity, "low");
  assert.equal(doc.publisher_key, "gdacs-origin:gwis");
  assert.equal(meta.source, "GWIS");
  assert.deepEqual(meta.severity_data, fire.severitydata);
  assert.deepEqual(meta.affected_countries, fire.affectedcountries);
  assert.deepEqual(JSON.parse(result.fetches[0].payload_text).features[0].properties, fire);
  assert.deepEqual(meta.tags, ["gdacs", "WF", "wildfire", "Green", "BRA", "Brazil"]);
  assert.equal(meta.location.country_code, "BR");
  assert.deepEqual([meta.location.longitude, meta.location.latitude], point.coordinates);
  assert.equal(meta.location.precision, "gdacs-centroid");
  assert.equal(doc.fetched_at, now());
});

test("GDACS multi-country fire resolves primary ISO3 by matching record, never array order", async () => {
  const moz = { iso2: "MZ", iso3: "MOZ", countryname: "Mozambique" };
  const zaf = { iso2: "ZA", iso3: "ZAF", countryname: "South Africa" };
  const affectedcountries = [moz, zaf, moz];
  const [doc] = (await collect([feature({ eventid: 1032974, iso3: "ZAF", country: "Mozambique, South Africa",
    name: "Forest fires in Mozambique, South Africa", affectedcountries },
    { type: "Point", coordinates: [32.1061, -24.9428] })])).documents;
  const { location, tags, affected_countries } = doc.raw_metadata;
  assert.equal(location.country_code, "ZA");
  assert.equal(location.label, "Mozambique, South Africa");
  assert.deepEqual(affected_countries, affectedcountries);
  assert.deepEqual(tags, [...new Set(tags)]);
  for (const value of ["ZAF", "MOZ", "South Africa", "Mozambique"]) assert.ok(tags.includes(value));
  for (const records of [[moz], [moz, zaf, { ...zaf, iso2: "MZ" }]]) {
    const [other] = (await collect([feature({ iso3: "ZAF", affectedcountries: records })])).documents;
    assert.equal(other.raw_metadata.location.country_code, null);
  }
});

test("GDACS empty affected list still carries the provider wildfire type", async () => {
  const [doc] = (await collect([feature({ country: "Russian Federation", iso3: "RUS", affectedcountries: [] })])).documents;
  assert.ok(doc.raw_metadata.tags.includes("wildfire"));
  assert.deepEqual(doc.raw_metadata.affected_countries, []);
});

test("GDACS malformed display values, mixed arrays and non-points cannot become strings or coordinates", async () => {
  const affectedcountries = [null, false, {}, ["invalid"], { iso2: [], iso3: {}, countryname: { label: "ignored" } },
    "Japan", " Japan ", "[object Object]", { iso3: "JPN", iso2: "JP", countryname: "Japan" }];
  const changes = { eventtype: "EQ", eventid: 1584407, name: {}, eventname: "Earthquake in Japan",
    country: {}, countryonland: "Japan", iso3: "JPN", source: { name: "NEIC" }, alertlevel: {},
    htmldescription: {}, description: "Japan", affectedcountries, url: { report: {}, details: "https://www.gdacs.org/data/1584407" } };
  for (const coordinates of [[null, null], ["", false], [[12], [44]], [181, 0], [0, -91]]) {
    const [doc] = (await collect([feature(changes, { type: "Point", coordinates })])).documents;
    assert.equal(doc.title, changes.eventname);
    assert.equal(doc.summary, "Japan");
    assert.equal(doc.publisher_key, "gdacs");
    assert.deepEqual(doc.raw_metadata.source, changes.source);
    assert.equal(doc.canonical_url, changes.url.details);
    assert.equal(doc.raw_metadata.location.latitude, null);
    assert.equal(doc.raw_metadata.location.country_code, "JP");
    assert.equal(doc.raw_metadata.location.label, "Japan");
    assert.deepEqual(doc.raw_metadata.tags, ["gdacs", "EQ", "earthquake", "JPN", "Japan"]);
    assert.deepEqual(doc.raw_metadata.affected_countries, affectedcountries);
  }
});

test("GDACS other types keep their keys, valid zero coordinates and distinct identities", async () => {
  const result = await collect(["EQ", "VO", "FL", "DR", "TC"].map((eventtype, i) =>
    feature({ eventtype, eventid: i + 10, name: eventtype, url: null, affectedcountries: [] },
      { type: "Point", coordinates: [0, "0"] })));
  assert.equal(result.documents.length, 5);
  for (const doc of result.documents) {
    const meta = doc.raw_metadata;
    assert.equal(meta.event_key, "gdacs:" + doc.external_id);
    assert.equal(meta.location.latitude, 0);
    assert.equal(meta.location.longitude, 0);
    assert.ok(!meta.tags.includes("wildfire"));
  }
  assert.equal(result.documents[1].raw_metadata.event_type_candidate, "hazards.volcano");
});

test("GDACS invalid identities are counted, never rendered as an object key", async () => {
  const result = await collect([feature(), feature({ eventtype: {} }), feature({ eventid: [] }), feature({ eventid: null })]);
  assert.equal(result.status, "partial");
  assert.equal(result.counts.failed_count, 3);
  assert.equal(result.documents.length, 1);
});

test("GDACS processes the full response including opaque IDs after row 100", async () => {
  const ids = [...Array.from({ length: 100 }, (_, i) => i + 1), "WF-0007A", "00008"];
  const result = await collect(ids.map(eventid => feature({ eventid, url: {
    report: "https://www.gdacs.org/report.aspx?eventtype=WF&eventid=" + eventid
  } })));
  assert.equal(result.status, "success");
  assert.equal(result.counts.upstream_item_count, ids.length);
  assert.equal(result.counts.processed_item_count, ids.length);
  assert.equal(result.counts.failed_count, 0);
  assert.equal(result.counts.intentionally_skipped_count, 0);
  assert.equal(result.completeness.status, "complete");
  assert.equal(result.completeness.snapshot_complete, false);
  for (const [i, id] of ids.entries()) {
    const doc = result.documents[i];
    assert.equal(doc.id, stableId("doc:gdacs-events", "WF:" + id));
    assert.equal(doc.raw_metadata.event_key, "gdacs:WF:" + id);
  }
});

test("GDACS only exact repeats are skips, conflicting versions or shared report IDs are partial", async () => {
  const duplicate = await collect([feature(), feature()]);
  assert.equal(duplicate.status, "success");
  assert.equal(duplicate.counts.intentionally_skipped_count, 1);
  assert.equal(duplicate.counts.failed_count, 0);
  const result = await collect([feature(), feature(), feature({ episodeid: 11 }),
    feature({ eventid: 1034701 }), feature({ name: null }), null]);
  assert.equal(result.status, "partial");
  assert.equal(result.completeness.status, "partial");
  assert.deepEqual(result.warnings, ["invalid_gdacs_identity_or_title", "gdacs_identity_conflict"]);
  assert.equal(result.counts.upstream_item_count, 6);
  assert.equal(result.counts.processed_item_count, 1);
  assert.equal(result.counts.intentionally_skipped_count, 1);
  assert.equal(result.counts.failed_count, 4);
  assert.equal(result.documents[0].external_id, "WF:1034700");
  const invalid = await collect([null, feature({ eventid: {} })]);
  assert.equal(invalid.status, "partial");
  assert.equal(invalid.completeness.status, "partial");
  assert.equal(invalid.counts.failed_count, 2);
  assert.equal(invalid.counts.processed_item_count, 0);
});

test("GDACS distinct Nigerian fires with identical text survive missing links through storage", async t => {
  // EVENTS4APP supplied both URLs. Remove them here to exercise the fallback.
  const nigeria = (eventid, episodeid, coordinates, url) => feature({
    eventid, episodeid, url, name: "Forest fires in Nigeria", iso3: "NGA", country: "Nigeria",
    htmldescription: "Green Forest fires in Nigeria from: 14 Dec 2026 to: 25 Dec 2026.",
    affectedcountries: [{ iso2: "NG", iso3: "NGA", countryname: "Nigeria" }]
  }, { type: "Point", coordinates });
  const rows = [nigeria(1034732, 5, [5.7934, 11.0009], null), nigeria(1034744, 2, [5.6403, 10.9433], {})];
  const result = await collect(rows);
  assert.equal(result.documents.length, 2);
  assert.ok(result.documents.every(d => d.canonical_url === null));
  assert.equal(result.documents[0].summary, result.documents[1].summary);
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const registered = buildSourceRegistry(loadConfig({})).get(source.id);
  store.registerSources([registered], now());
  const save = r => processSourceResult(store, store.beginSourceRun(registered, r.finished_at), r, r.finished_at);
  assert.equal(save(result).insertedCount, 2);
  for (const row of rows) row.properties.url = { report: source.homepage,
    details: "https://www.gdacs.org/gdacsapi/api/events/geteventdata?eventtype=WF&eventid=" + row.properties.eventid };
  const linked = await collect(rows, () => "2026-12-26T05:01:00.000Z");
  assert.equal(save(linked).updatedCount, 2);
  const docs = store.db.prepare("SELECT * FROM documents ORDER BY external_id").all();
  assert.equal(docs.length, 2);
  for (const [index, doc] of docs.entries()) {
    assert.equal(doc.id, result.documents[index].id);
    assert.equal(doc.event_key, "gdacs:WF:" + rows[index].properties.eventid);
    assert.match(doc.canonical_url, /geteventdata/);
  }
});

test("GDACS re-observation replaces legacy object tags and preserves episode lineage", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const registered = buildSourceRegistry(loadConfig({ ATLAS_AUTO_COLLECT: "false" })).get(source.id);
  store.registerSources([registered], now());
  function persist(result) {
    const at = result.finished_at;
    const run = store.beginSourceRun(registered, at);
    processSourceResult(store, run, result, at);
    return store.db.prepare("SELECT * FROM documents WHERE source_id=?").all(source.id);
  }
  const legacy = await collect([feature()]);
  const old = legacy.documents[0];
  delete old.raw_metadata.revision_hash;
  old.raw_metadata.tags = ["gdacs", "WF", "Green", "BRA", "[object Object]"];
  old.raw_metadata_json = JSON.stringify(old.raw_metadata);
  const [before] = persist(legacy);
  const eventIds = () => store.db.prepare("SELECT id FROM events ORDER BY id").all().map(e => e.id);
  const originalEvents = eventIds();
  assert.deepEqual(originalEvents, [stableId("event", stableId("story", "gdacs:WF:1034700"))]);
  assert.match(before.tags_json, /\[object Object\]/);
  const current = await collect([feature()], () => "2026-12-26T05:01:00.000Z");
  const [corrected] = persist(current);
  assert.deepEqual(JSON.parse(corrected.tags_json), current.documents[0].raw_metadata.tags);
  assert.notEqual(corrected.raw_fetch_id, before.raw_fetch_id);
  const update = await collect([feature({ episodeid: 11, alertlevel: "Orange" })], () => "2026-12-26T05:02:00.000Z");
  const rows = persist(update);
  assert.equal(rows.length, 1);
  const [after] = rows;
  assert.equal(after.id, before.id);
  assert.equal(after.first_seen_at, before.first_seen_at);
  assert.equal(after.event_key, "gdacs:WF:1034700");
  assert.deepEqual(eventIds(), originalEvents);
  assert.equal(JSON.parse(after.raw_metadata_json).episode_id, 11);
  assert.ok(JSON.parse(after.tags_json).includes("Orange"));
  assert.doesNotMatch(after.tags_json, /Green|\[object Object\]/);
  assert.equal(after.raw_fetch_id, update.fetches[0].id);
  assert.equal(store.db.prepare("SELECT count(*) n FROM raw_fetches WHERE source_id=?").get(source.id).n, 3);
});

test("GDACS 304 has no new coverage, missing feature array is a parse failure", async () => {
  const request = status => source.run({ source, now, http: { async getJson(url, options) {
    assert.equal(options.conditional, "successful_only");
    return { url, status, data: {}, rawPayload: "" };
  } } });
  const result = await request(304);
  assert.equal(result.counts.upstream_item_count, null);
  assert.equal(result.completeness.status, "unknown");
  await assert.rejects(request(200), /Invalid GDACS feature collection/);
});

test("GDACS latest_only scheduler preserves anchors on 304 and partial, retries with a full body", async t => {
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false" });
  const registered = buildSourceRegistry(config).get(source.id);
  assert.equal(registered.catchupMode, "latest_only");
  const registry = { all: [registered], enabled: [registered], get: id => id === source.id ? registered : null };
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  let at = now();
  const clock = () => new Date(at);
  store.registerSources([registered], at);
  const second = feature({ eventid: "B-2", url: null });
  const bodies = [[feature(), feature()], null, [second, null], [second, feature()], [null]];
  const headers = [];
  const http = { async getJson(url, options) {
    const i = headers.length;
    headers.push(options.headers?.["If-None-Match"]);
    if (bodies[i] === null) return { url, status: 304, etag: '"v0"', rawPayload: "", data: null };
    const data = { type: "FeatureCollection", features: bodies[i] };
    return { url, status: 200, etag: '"v' + i + '"', data, rawPayload: JSON.stringify(data) };
  } };
  const collector = createCollector({ store, clock, registry, config, http });
  const scheduler = startCollectorScheduler({ store, clock, registry, collector,
    config: { ...config, collector: { ...config.collector, schedulerEnabled: true,
      collectOnStart: true, pollMs: 10, jitterRatio: 0 } } });
  try {
    const tick = async () => {
      for (let i = 0; i < 500; i++) {
        const r = scheduler.status().last_tick_results[0];
        if (r?.finished_at === at) {
          const state = store.db.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(source.id);
          assert.equal(state.complete_through, null);
          return { r, state, anchors: JSON.parse(state.anchors_json) };
        }
        await wait(10);
      }
      assert.fail("GDACS scheduled tick did not finish at " + at);
    };
    const first = await tick();
    assert.equal(first.r.status, "success");
    assert.equal(first.state.gap_status, "none");
    assert.equal(first.state.last_parse_at, at);
    assert.deepEqual(first.anchors, ["WF:1034700"]);
    at = first.r.next_due_at;
    const unchanged = await tick();
    assert.equal(unchanged.r.not_modified, true);
    assert.equal(unchanged.r.upstream_item_count, null);
    assert.equal(unchanged.r.processed_item_count, 0);
    assert.equal(unchanged.state.last_response_at, at);
    assert.equal(unchanged.state.last_parse_at, first.state.last_parse_at);
    assert.deepEqual(unchanged.anchors, first.anchors);
    at = unchanged.r.next_due_at;
    const partial = await tick();
    assert.equal(partial.r.status, "partial");
    assert.equal(partial.r.upstream_item_count, 2);
    assert.equal(partial.r.processed_item_count, 1);
    assert.equal(partial.r.failed_count, 1);
    assert.equal(partial.state.reason, "incomplete_snapshot");
    assert.equal(partial.state.gap_status, "unknown");
    assert.deepEqual(partial.anchors, first.anchors);
    at = partial.r.next_due_at;
    const retry = await tick();
    assert.equal(retry.r.status, "success");
    assert.equal(retry.r.processed_item_count, 2);
    assert.equal(retry.r.failed_count, 0);
    assert.deepEqual(retry.anchors, ["WF:B-2", "WF:1034700"]);
    assert.equal(retry.state.gap_status, "unknown");
    assert.equal(store.getStats().documents, 2);
    at = retry.r.next_due_at;
    const invalid = await tick();
    assert.equal(invalid.r.status, "partial");
    assert.equal(invalid.r.failed_count, 1);
    assert.equal(invalid.r.processed_item_count, 0);
    assert.equal(invalid.state.last_parse_at, retry.state.last_parse_at);
    assert.deepEqual(invalid.anchors, retry.anchors);
    assert.deepEqual(headers, [undefined, '"v0"', '"v0"', undefined, '"v3"']);
    const runs = store.db.prepare(`SELECT status, http_status, not_modified, upstream_item_count,
      processed_item_count, intentionally_skipped_count, failed_count, document_count
      FROM source_runs WHERE source_id=? ORDER BY started_at`).all(source.id);
    assert.deepEqual(runs.map(row => Object.values(row)), [
      ["success", 200, 0, 2, 1, 1, 0, 1],
      ["success", 304, 1, null, 0, 0, 0, 0],
      ["partial", 200, 0, 2, 1, 0, 1, 1],
      ["success", 200, 0, 2, 2, 0, 0, 2],
      ["partial", 200, 0, 1, 0, 0, 1, 0]
    ]);
  } finally {
    await scheduler.stop();
  }
});

async function ncdrType(category, description, messageType = "Alert") {
  const source = hazardSources.find(s => s.id === "tw-ncdr-active-cap-alerts");
  const data = '<feed><rights>Public Domain</rights><entry><id>test-1</id><title>CAP</title>' +
    '<link href="https://alerts.ncdr.nat.gov.tw/Capstorage/CWA/test.cap"/><category term="' + category + '"/>' +
    '<summary>' + description + '</summary><cap:status>Actual</cap:status><cap:msgType>' + messageType +
    '</cap:msgType><updated>2026-12-21T19:00:00+08:00</updated></entry></feed>';
  const result = await source.run({ source, now, http: { async getText(url) {
    return { url, data, status: 200, rawPayload: data };
  } } });
  const [doc] = result.documents;
  assert.equal(doc.raw_metadata.event_key, "ncdr-cap:test-1");
  assert.equal(doc.raw_metadata.cap_message_type, messageType);
  assert.equal(doc.summary, description);
  return doc.raw_metadata.event_type_candidate;
}

test("NCDR replays the eight low-temperature summaries (three Alerts, five Updates) in reconstructed CAP entries", async () => {
  const cases = [
    ["今(21日)晚至明(22日)晨東北季風及輻射冷卻影響，各地天氣偏冷，新竹及苗栗有10度以下氣溫(黃色燈號)發生的機率，請注意。", ["Alert", "Update", "Update"]],
    ["今(22日)晨東北季風及輻射冷卻影響，各地天氣偏冷，新北、新竹及苗栗有10度以下氣溫(黃色燈號)發生的機率，請注意。", ["Update", "Update"]],
    ["今(29日)晨東北季風及輻射冷卻影響，氣溫明顯偏低，新竹及苗栗有10度以下氣溫(黃色燈號)發生的機率，請注意。", ["Alert"]],
    ["輻射冷卻影響，天氣偏冷，今(22日)晨至上午新竹、苗栗及金門局部地區有10度以下氣溫(黃色燈號)發生的機率，請注意。", ["Alert"]],
    ["輻射冷卻影響，天氣偏冷，今(22日)上午新竹、苗栗、南投、嘉義及金門有10度以下氣溫(黃色燈號)發生的機率，請注意。", ["Update"]]
  ];
  for (const [description, types] of cases) {
    for (const type of types) assert.equal(await ncdrType("低溫", description, type), "hazards.coldwave");
  }
});

test("NCDR radiative cooling is weather, including low-temperature Alert and Update", async () => {
  assert.equal(await ncdrType("低溫", "東北季風及輻射冷卻影響，各地天氣偏冷"), "hazards.coldwave");
  assert.equal(await ncdrType("低溫", "輻射冷卻影響，天氣偏冷", "Update"), "hazards.coldwave");
  assert.equal(await ncdrType("低溫", "夜間輻射 冷卻效應"), "hazards.coldwave");
  assert.equal(await ncdrType("氣象", "輻射冷卻影響"), "hazards.alert");
  assert.equal(await ncdrType("高溫", "太陽輻射增強"), "hazards.heatwave");
});

test("NCDR retains radiological alert precedence when weather and nuclear hazards coexist", async () => {
  for (const description of ["核子事故", "輻射外洩", "發生核子事故，請疏散避難", "輻射冷卻影響，另有輻射外洩", "低溫及輻射冷卻，另有核子事故"]) {
    assert.equal(await ncdrType("低溫", description), "hazards.radiological");
  }
  assert.equal(await ncdrType("輻射", "區域警戒"), "hazards.radiological");
  assert.equal(await ncdrType("疏散", "輻射冷卻造成低溫，請避難"), "hazards.evacuation");
});
