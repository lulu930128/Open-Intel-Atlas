import assert from "node:assert/strict";
import test from "node:test";
import { openAtlasStore } from "../src/atlasStore.js";
import { createAtlasCapabilities } from "../src/atlasCapabilities.js";
import { deriveRegionalRelevance, projectEventGeography } from "../src/atlasPromotion.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";

const NOW = "2026-10-31T05:00:00.000Z";
const domains = ["politics", "technology", "finance", "hazards"];
const presentations = ["global", "east_asia", "taiwan_focus", "japan_focus"];
const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_DB_PATH: ":memory:" });
const baseSource = buildSourceRegistry(config).all[0];
const sources = ["US", "JP", "TW"].map(country => ({ ...baseSource, id: `g2-${country}`, name: `G2 ${country}`,
  countries: [country], authorityClass: "official", documentType: "official_statement", domains,
  enabled: true, targets: undefined, fetch: () => { throw new Error("G2 must not fetch providers"); } }));
const registry = { all: sources, enabled: sources, get: id => sources.find(source => source.id === id) };

function setup(t) {
  const store = openAtlasStore(":memory:");
  store.registerSources(sources, NOW);
  t.after(() => store.close());
  return { store, api: createAtlasCapabilities({ store, clock: () => new Date(NOW) }) };
}

function add(store, id, { country = "US", sourceCountry = "JP", domain = "technology", secondary = [],
  precision = "country", impacts = [], time = NOW, held = false } = {}) {
  const source = registry.get(`g2-${sourceCountry}`);
  const document = createIntelDocument(source, { externalId: id, title: id,
    canonicalUrl: `https://g2.example.test/${id}`, documentType: "official_statement", publishedAt: time,
    rawMetadata: { source_scope: sourceCountry, affected_countries: impacts, event_eligible: true },
    domains: [{ domain, confidence: 1 }] }, time);
  store.upsertDocument(document, store.beginSourceRun(source, time), null, time);
  // Frozen canonical classification fixtures, independent of text-classifier heuristics.
  store.db.prepare("DELETE FROM document_domains WHERE document_id=?").run(document.id);
  for (const value of [domain, ...secondary]) store.db.prepare("INSERT INTO document_domains VALUES (?,?,?)").run(document.id, value, value === domain ? 1 : 0.5);
  const storyId = store.createStory(document, "fixture", "1", time);
  store.linkDocumentToStory(storyId, document.id, 1, true, time);
  const event = { id, title: id, summary: id, event_type: `${domain}.fixture`, primary_domain: domain,
    domains: [domain, ...secondary].map(value => ({ domain: value, confidence: value === domain ? 1 : 0.5 })),
    lifecycle: "ongoing", verification_status: "official_confirmed", event_severity: "medium", confidence: 0.8,
    occurred_at: time, first_seen_at: time, last_updated_at: time, geo_scope: country ? "country" : "global",
    story_count: 1, evidence_count: 1, independent_source_count: 1, has_primary_source: true, has_official_source: true,
    representative_document_id: document.id, derivation_method: "fixture", derivation_version: "1",
    created_at: time, updated_at: time, stories: [{ story_id: storyId, relationship: "primary", confidence: 1 }],
    evidence: [{ document_id: document.id, evidence_role: "official", supports: true, confidence: 1 }], entities: [],
    locations: country ? [{ id: `location:${id}`, label: country, country_code: country, geometry_type: "country",
      latitude: null, longitude: null, precision, confidence: 0.9, is_primary: true }] : [] };
  event.regional_relevance = deriveRegionalRelevance(event, [store.getDocument(document.id)], NOW);
  store.saveEvent(event);
  if (held) store.db.prepare("UPDATE events SET publication_status='held' WHERE id=?").run(id);
  return { event, storyId, documentId: document.id };
}
const ids = result => result.items.map(item => item.id);

test("G2: source-only US CVE remains related, direct JP/EAST_ASIA excludes it; country remains location intersection", t => {
  const { store, api } = setup(t);
  const cve = add(store, "us-cve", { secondary: ["politics"] });
  const jp = add(store, "jp-local", { country: "JP" });
  add(store, "tw-local", { country: "TW", sourceCountry: "TW" });
  const unknown = add(store, "source-only", { country: null });
  add(store, "india", { country: "IN", sourceCountry: "US" });
  for (const presentation of ["japan_focus", "east_asia"]) {
    assert.ok(ids(api.eventsPage({ presentation })).includes(cve.event.id));
    assert.ok(ids(api.eventsPage({ presentation, region_match: "direct" })).includes(jp.event.id));
    assert.ok(!ids(api.eventsPage({ presentation, region_match: "direct" })).includes(cve.event.id));
    assert.ok(!ids(api.eventsPage({ presentation, region_match: "direct" })).includes("source-only"));
    assert.ok(!ids(api.eventsPage({ presentation, region_match: "direct" })).includes("india"));
    assert.deepEqual(ids(api.eventsPage({ presentation, region_match: "direct", country: "US" })), []);
    assert.ok(ids(api.storiesPage({ presentation, region_match: "related" })).includes(unknown.storyId));
    assert.ok(!ids(api.storiesPage({ presentation, region_match: "direct" })).includes(cve.storyId));
  }
  const event = store.getEvent("us-cve");
  assert.equal(event.location.country_code, "US");
  assert.deepEqual(event.geography.affected_countries, []);
  assert.equal(event.geography.affected_countries_status, "unknown");
  assert.equal(event.regional_relevance.find(entry => entry.region_code === "JP").match, "related");
  assert.deepEqual(event.geography.source_countries, ["JP"]);
  assert.equal(store.getEvent("source-only").geography.event_location_status, "unknown");
  assert.ok(ids(api.eventsPage({ presentation: "global", region_match: "direct" })).includes("source-only"));
});

test("G2: issuer is subject location; direct impact needs supported Document/source evidence; unstructured countries stay unknown", t => {
  const { store, api } = setup(t);
  add(store, "issuer", { country: "TW", sourceCountry: "TW", domain: "finance", precision: "issuer" });
  const issuer = store.getEvent("issuer");
  assert.equal(issuer.location.role, "subject_location");
  assert.deepEqual(issuer.geography.subject_countries, ["TW"]);
  assert.deepEqual(issuer.geography.event_locations, []);
  assert.equal(issuer.geography.event_location_status, "unknown");
  assert.equal(issuer.regional_relevance.find(entry => entry.region_code === "TW").evidence[0].type, "subject_location");
  const impact = add(store, "impact", { sourceCountry: "US", domain: "hazards",
    impacts: [{ country_code: "JP", impact: "direct", evidence_ref: "provider.affected_countries[0]" }] });
  add(store, "opaque-impact", { sourceCountry: "US", impacts: ["JP", { country_code: "TW" }, { country_code: "JP", impact: "direct", evidence_ref: " " }] });
  assert.deepEqual(ids(api.eventsPage({ presentation: "japan_focus", region_match: "direct", country: "US" })), ["impact"]);
  assert.deepEqual(store.getEvent("impact").geography.affected_countries, ["JP"]);
  assert.equal(store.getEvent("opaque-impact").geography.affected_countries_status, "unknown");
  assert.deepEqual(api.brief({ presentation: "japan_focus", region_match: "direct", domain: "hazards", domain_match: "primary" }).data.highlights.map(e => e.id), ["impact"]);
  for (const evidence of [
    ["JP"],
    [{ type: "direct_impact", country_code: "JP", document_id: impact.documentId, source_id: "wrong", evidence_ref: "provider.country" }],
    [{ type: "direct_impact", country_code: "TW", document_id: impact.documentId, source_id: "g2-US", evidence_ref: "provider.country" }]
  ]) {
    store.db.prepare("UPDATE event_regional_relevance SET evidence_json=? WHERE event_id=? AND region_code='JP'").run(JSON.stringify(evidence), "impact");
    assert.deepEqual(ids(api.eventsPage({ presentation: "japan_focus", region_match: "direct" })), []);
    assert.equal(store.getEvent("impact").geography.affected_countries_status, "unknown");
  }
  store.saveEvent(impact.event);
  store.db.prepare("UPDATE event_evidence SET supports=0 WHERE event_id='impact'").run();
  assert.deepEqual(ids(api.eventsPage({ presentation: "east_asia", region_match: "direct", country: "US" })), []);
  assert.equal(store.getEvent("impact").geography.affected_countries_status, "unknown");
  const media = projectEventGeography([], [], [{ id: "media-document", source_id: "media-source", authority_class: "secondary_reporting", source_countries: ["JP"] }]);
  assert.deepEqual(media.source_countries, ["JP"]);
  assert.deepEqual(media.official_source_countries, []);
  assert.deepEqual(media.direct_countries, []);
});

test("G2: shared Story matches use bounded classification projections without full Event detail hydration", t => {
  const { store, api } = setup(t);
  const fixtures = Array.from({ length: 10 }, (_, i) => add(store, `shared-${i}`, { country: "JP" }));
  for (const { storyId } of fixtures) for (const { event } of fixtures) {
    store.db.prepare("INSERT OR IGNORE INTO event_stories VALUES (?,?,'supporting',1)").run(event.id, storyId);
  }
  let projections = 0;
  const original = store.eventRegionalContext.bind(store);
  store.eventRegionalContext = (...args) => { projections++; return original(...args); };
  store.getEvent = () => { throw new Error("Story collection must not load full Event detail"); };
  const stories = api.storiesPage({ presentation: "japan_focus", region_match: "direct", limit: 10 }).items;
  assert.equal(stories.length, 10);
  assert.ok(stories.every(story => story.event_matches.items.length === 10));
  assert.equal(projections, 10, "shared Events are projected once per page");
});

test("G2: primary excludes secondary politics; Story intersection never stitches different Events or uses held Events", t => {
  const { store, api } = setup(t);
  const cve = add(store, "cve", { country: "JP", secondary: ["politics"] });
  const usPolitics = add(store, "us-politics", { sourceCountry: "US", domain: "politics" });
  const held = add(store, "held", { country: "JP", domain: "politics", held: true });
  store.db.prepare("INSERT INTO event_stories VALUES (?,?,'supporting',1)").run(usPolitics.event.id, cve.storyId);
  const query = { presentation: "japan_focus", region_match: "direct", domain: "politics", domain_match: "primary" };
  assert.deepEqual(ids(api.eventsPage(query)), []);
  assert.deepEqual(ids(api.storiesPage(query)), []);
  assert.deepEqual(api.brief(query).data.highlights, []);
  assert.ok(ids(api.eventsPage({ ...query, domain_match: "any" })).includes(cve.event.id));
  assert.ok(ids(api.storiesPage({ ...query, domain_match: "any" })).includes(cve.storyId));
  assert.ok(!ids(api.storiesPage(query)).includes(held.storyId));
  const story = api.storiesPage({ ...query, domain: "technology" }).items[0];
  assert.deepEqual(story.event_matches.items.map(e => e.id), [cve.event.id]);
});

test("G2: malformed impact containers and Unicode whitespace cannot disagree between SQL, projection and Brief", t => {
  const { store, api } = setup(t);
  const impact = add(store, "malformed", { sourceCountry: "US", domain: "hazards" });
  const evidence = { type: "direct_impact", country_code: "JP", document_id: impact.documentId,
    source_id: "g2-US", evidence_ref: "provider.affected[0]" };
  for (const [reason, items] of [
    [["explicit_affected_country"], [{ ...evidence, evidence_ref: "\t" }]],
    [["explicit_affected_country"], [{ ...evidence, evidence_ref: "\n" }]],
    [["explicit_affected_country"], [{ ...evidence, evidence_ref: "\u3000\u00a0" }]],
    ["explicit_affected_country", [evidence]],
    [["explicit_affected_country"], { item: evidence }],
    [["event_location_country"], [evidence]]
  ]) {
    store.db.prepare(`INSERT OR REPLACE INTO event_regional_relevance
      VALUES ('malformed','JP',1,?,?,'fixture','1',?)`).run(JSON.stringify(reason), JSON.stringify(items), NOW);
    const query = { presentation: "japan_focus", region_match: "direct", domain: "hazards" };
    assert.deepEqual(ids(api.eventsPage(query)), []);
    assert.deepEqual(ids(api.storiesPage(query)), []);
    assert.deepEqual(api.brief(query).data.highlights, []);
    assert.equal(store.getEvent("malformed").geography.affected_countries_status, "unknown");
  }
});

test("G2: >200 newer source-only/secondary candidates cannot starve SQL-filtered Events/Stories/Brief", t => {
  const { store, api } = setup(t);
  const old = add(store, "jp-politics", { country: "JP", domain: "politics", time: "2026-10-31T04:00:00.000Z" });
  for (let i = 0; i < 205; i++) add(store, `new-cve-${i}`, { secondary: ["politics"] });
  for (const region_match of ["direct", "related"]) {
    const query = { presentation: "japan_focus", region_match, domain: "politics", domain_match: "primary", limit: 1 };
    assert.deepEqual(ids(api.eventsPage(query)), [old.event.id]);
    assert.deepEqual(ids(api.storiesPage(query)), [old.storyId]);
    assert.deepEqual(api.brief(query).data.highlights.map(e => e.id), [old.event.id]);
  }
  assert.equal(api.eventsPage({ presentation: "japan_focus", region_match: "direct", limit: 1 }).items[0].id, old.event.id);
});

test("G2: every collection cursor is bound to complete scope including global; legacy ID order is unchanged", t => {
  const { store, api } = setup(t);
  for (let i = 0; i < 4; i++) add(store, `fixture-${i}`, { country: "JP", secondary: ["politics"] });
  for (const kind of ["events", "stories"]) {
    const read = input => api[`${kind}Page`](input);
    for (const presentation of presentations) {
      if (presentation === "taiwan_focus") continue;
      const first = read({ presentation, limit: 1 });
      assert.ok(first.next_cursor);
      for (const change of [{ presentation: "taiwan_focus" }, { region_match: "direct" }, { domain_match: "primary" },
        { domain: "politics" }, { country: "US" }, { entity: "some-company" }, { event_type: "politics.fixture" },
        { severity: "high" }, { lifecycle: "resolved" }, { verification: "multi_source" }, { status: "stale" },
        { q: "changed" }, { from: "2026-01-01T00:00:00Z" }, { to: "2026-12-01T00:00:00Z" }]) {
        assert.throws(() => read({ presentation, cursor: first.next_cursor, ...change }), /cursor/);
      }
      assert.equal(read({ presentation, cursor: first.next_cursor, limit: 2 }).items.length, 2);
    }
    for (const filters of [{}, { domain: "politics" }, { presentation: "japan_focus" }, { presentation: "east_asia", domain: "technology" }]) {
      assert.deepEqual(ids(read(filters)), ids(read({ ...filters, region_match: "related", domain_match: "any" })));
    }
    assert.throws(() => read({ cursor: Buffer.from(JSON.stringify({ time: NOW, id: "fixture-3" })).toString("base64url") }), /cursor/);
    assert.throws(() => read({ region_match: "source" }), /region_match/);
    assert.throws(() => read({ domain_match: "secondary" }), /domain_match/);
  }
});

test("G2: isolated REST/MCP 4 presentations x 4 domains x 4 match combinations preserve IDs/query/coverage/selection", async t => {
  const store = openAtlasStore(":memory:");
  const runtime = createAtlasRuntime({ config: { ...config, port: 0 }, store, registry, clock: () => new Date(NOW), endpointStatePath: null });
  t.after(() => runtime.close());
  for (const country of ["US", "JP", "TW"]) for (const domain of domains) {
    add(store, `${country}-${domain}`, { country, domain, secondary: domain === "technology" ? ["politics"] : [], sourceCountry: "JP" });
  }
  add(store, "unknown-location", { country: null });
  const before = store.db.prepare("SELECT total_changes() n").get().n;
  const { port } = await runtime.listen();
  const base = `http://127.0.0.1:${port}`;
  const get = async (path, status = 200) => { const response = await fetch(base + path); assert.equal(response.status, status); return response.json(); };
  const call = async (name, args) => {
    const response = await fetch(base + "/mcp", { method: "POST", headers: {
      Accept: "application/json, text/event-stream", "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "g2-regression", version: "1" }
    } } }) });
    assert.equal(response.status, 200);
    const result = (await response.json()).result;
    assert.ok(!result.isError, JSON.stringify(result));
    return result.structuredContent;
  };
  for (const presentation of presentations) for (const domain of domains) {
    for (const region_match of ["direct", "related"]) for (const domain_match of ["primary", "any"]) {
      const args = { presentation, domain, region_match, domain_match, limit: 2 };
      const query = new URLSearchParams(args);
      const events = await get(`/api/v1/events?${query}`);
      const latest = await get(`/api/v1/events?${query}&profile=latest_events_v1`);
      assert.deepEqual(latest, await call("atlas.latest", args));
      assert.deepEqual(events.data.map(e => e.id), latest.data.map(e => e.id));
      assert.deepEqual(events.query, latest.query);
      assert.deepEqual(events.coverage, latest.coverage);
      const stories = await get(`/api/v1/stories?${query}`);
      const mcpStories = await call("atlas.stories", args);
      for (const key of ["data", "query", "coverage", "pagination"]) assert.deepEqual(stories[key], mcpStories[key]);
      const brief = await get(`/api/v1/brief?${query}`);
      assert.deepEqual(brief, await call("atlas.brief", args));
      assert.equal(brief.data.selection.region_match, region_match);
      assert.equal(brief.data.selection.domain_match, domain_match);
      assert.equal(brief.coverage.filter_coverage.status, "unknown");
      assert.deepEqual(brief.coverage.filter_coverage.east_asia_scope, ["TW", "JP"]);
      if (latest.pagination.next_cursor) {
        const next = { ...args, cursor: latest.pagination.next_cursor };
        assert.deepEqual(await get(`/api/v1/events?${new URLSearchParams(next)}&profile=latest_events_v1`), await call("atlas.latest", next));
        await get(`/api/v1/events?${new URLSearchParams({ ...next, region_match: region_match === "direct" ? "related" : "direct" })}`, 400);
      }
    }
  }
  await get("/api/v1/events?region_match=invalid", 400);
  await get("/api/v1/stories?domain_match=invalid", 400);
  await get("/api/v1/brief?region_match=invalid", 400);
  for (const from of ["2026-10-31T13:00:00+08:00", "2026-10-31T05:00:00Z"]) {
    const args = { presentation: "japan_focus", region_match: "direct", from, to: "2026-10-31T14:00:00+08:00", limit: 1 };
    for (const [path, tool] of [["events", "atlas.latest"], ["stories", "atlas.stories"], ["brief", "atlas.brief"]]) {
      const profile = path === "events" ? "&profile=latest_events_v1" : "";
      const rest = await get(`/api/v1/${path}?${new URLSearchParams(args)}${profile}`);
      const mcp = await call(tool, args);
      for (const key of ["data", "query", "coverage", "pagination"]) assert.deepEqual(rest[key], mcp[key]);
      if (rest.pagination?.next_cursor) {
        const next = { ...args, cursor: rest.pagination.next_cursor };
        const restNext = await get(`/api/v1/${path}?${new URLSearchParams(next)}${profile}`);
        const mcpNext = await call(tool, next);
        for (const key of ["data", "query", "coverage", "pagination"]) assert.deepEqual(restNext[key], mcpNext[key]);
      }
    }
  }
  assert.equal(store.db.prepare("SELECT total_changes() n").get().n, before, "reads do not mutate canonical data");
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
});
