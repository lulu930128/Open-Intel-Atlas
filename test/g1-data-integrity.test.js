import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { createSourceResult } from "../src/atlasContracts.js";
import { processSourceResult } from "../src/atlasPipeline.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { resolveDocumentEntities } from "../src/entities/resolve.js";
import { normalizeEntityMaster } from "../src/entities/normalize.js";
import { fetchTpexMaterialInfo } from "../src/sources/finance/taiwanCompanies.js";
import { fetchTwseMaterialInfo } from "../src/atlasAdaptersFinance.js";
import { documentNewsTime, DOCUMENT_NEWS_TIME_SQL } from "../src/documents/time.js";
import { planDisclosureTimeRepair, applyDisclosureTimeRepair } from "../scripts/repair-disclosure-times.mjs";

const now = "2026-10-31T05:00:00.000Z";
const statement = "2026-09-30T12:53:47.000Z";
const fact = "2027-09-29T16:00:00.000Z";
const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_DB_PATH: ":memory:" });
const source = buildSourceRegistry(config).get("tpex-material-info");

function withStore(t) {
  const store = openAtlasStore(":memory:");
  store.registerSources([source], now);
  t.after(() => store.close());
  return store;
}

function row(overrides = {}) {
  return { SecuritiesCompanyCode: "4120", CompanyName: "友華", "發言日期": "1150930",
    "發言時間": "205347", "事實發生日": "1160930", "主旨": "本公司董事會決議處分普通股",
    "說明": "交易期間 115/10/1 至 116/9/30", ...overrides };
}

async function material(rows, fetchedAt = now) {
  return fetchTpexMaterialInfo({ source, now: () => fetchedAt, http: { getJson: async () => ({
    url: "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O", status: 200,
    contentType: "application/json", rawPayload: JSON.stringify(rows), data: rows
  }) } });
}

function persist(store, result, time = now) {
  return processSourceResult(store, store.beginSourceRun(source, time), result, time);
}

test("G1-A: statement, fact and fetch times stay separate, including missing statement", async () => {
  const { documents: [document] } = await material([row()]);
  assert.equal(document.published_at, statement);
  assert.equal(document.observed_at, statement);
  assert.equal(document.raw_metadata.fact_date, fact);
  assert.equal(document.fetched_at, now);
  const missing = (await material([row({ "發言日期": "", "發言時間": "" })])).documents[0];
  assert.equal(missing.published_at, null, "fact date must not become a fabricated publication date");
  assert.equal(missing.raw_metadata.fact_date, fact);
});

for (const sourceId of ["tpex-material-info", "twse-material-info"]) {
  test(`G1-A: ${sourceId} future fact -> pipeline -> Story/Event/latest/brief/REST/MCP`, async (t) => {
    const selected = buildSourceRegistry(config).get(sourceId);
    const registry = { all: [selected], enabled: [selected], get: id => id === selected.id ? selected : null };
    const store = openAtlasStore(":memory:");
    const runtime = createAtlasRuntime({ config: { ...config, port: 0 }, store, registry,
      clock: () => new Date(now), endpointStatePath: null });
    t.after(() => runtime.close());
    const old = row({ "主旨": "本公司董事會決議重大投資" });
    const current = row({ "發言日期": "1151031", "發言時間": "120000", "事實發生日": "1151031",
      SecuritiesCompanyCode: "9009", CompanyName: "新公告公司", "主旨": "公告發生重大工安事故", "說明": "事故造成3人死亡" });
    const rows = [old, current].map(r => sourceId === "twse-material-info"
      ? { ...r, "公司代號": r.SecuritiesCompanyCode, "公司名稱": r.CompanyName } : r);
    const adapter = sourceId === "twse-material-info" ? fetchTwseMaterialInfo : fetchTpexMaterialInfo;
    const fetchResult = async fetchedAt => adapter({ source: selected, now: () => fetchedAt,
      http: { getJson: async () => ({ url: "https://official.example.test/material", status: 200,
        contentType: "application/json", rawPayload: JSON.stringify(rows), data: rows }) } });
    const result = await fetchResult(now);
    processSourceResult(store, store.beginSourceRun(selected, now), result, now);
    const oldDocument = store.getDocument(result.documents[0].id, true);
    assert.equal(oldDocument.published_at, statement);
    assert.equal(oldDocument.observed_at, statement);
    assert.equal(oldDocument.raw_metadata.fact_date, fact);
    const stories = store.listStories({ limit: 10 }).items;
    const events = store.listEvents({ limit: 10 }).items;
    assert.equal(stories.length, 2);
    assert.equal(events.length, 2);
    assert.deepEqual(stories.map(s => s.last_seen_at), ["2026-10-31T04:00:00.000Z", statement]);
    assert.deepEqual(events.map(e => e.last_updated_at), ["2026-10-31T04:00:00.000Z", statement]);
    assert.equal(events[1].occurred_at, fact);
    assert.equal(events[1].first_seen_at, statement);
    const storyFirst = runtime.capabilities.storiesPage({ presentation: "global", limit: 1 });
    assert.equal(runtime.capabilities.storiesPage({ presentation: "global", limit: 1, cursor: storyFirst.next_cursor }).items[0].id, stories[1].id);
    const eventFirst = runtime.capabilities.eventsPage({ presentation: "global", limit: 1 });
    assert.equal(runtime.capabilities.eventsPage({ presentation: "global", limit: 1, cursor: eventFirst.next_cursor }).items[0].id, events[1].id);
    const brief = runtime.capabilities.brief({ presentation: "global", limit: 10, profile: "evidence_pack_v1" });
    assert.deepEqual(brief.data.events.map(e => e.id), [events[0].id], "old future fact must not qualify as recent news");
    const address = await runtime.listen();
    const base = `http://127.0.0.1:${address.port}`;
    const get = async path => { const response = await fetch(base + path); assert.equal(response.status, 200); return response.json(); };
    const restStories = await get("/api/v1/stories?presentation=global&limit=1");
    assert.equal(restStories.data[0].id, stories[0].id);
    const second = await get(`/api/v1/stories?presentation=global&limit=1&cursor=${encodeURIComponent(restStories.pagination.next_cursor)}`);
    assert.equal(second.data[0].id, stories[1].id);
    const restEvents = await get("/api/v1/events?presentation=global&limit=1");
    assert.equal(restEvents.data[0].id, events[0].id);
    const restBrief = await get("/api/v1/brief?presentation=global&limit=10");
    const mcp = await fetch(base + "/mcp", { method: "POST", headers: {
      Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "atlas.brief"
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "atlas.brief", arguments: { presentation: "global", limit: 10 }, _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "g1-regression", version: "1" }
      }
    } }) });
    assert.equal(mcp.status, 200);
    assert.deepEqual((await mcp.json()).result.structuredContent, restBrief);
    const repeated = await fetchResult("2026-11-01T05:00:00.000Z");
    const saved = processSourceResult(store, store.beginSourceRun(selected, now), repeated, now);
    assert.equal(saved.insertedCount, 0);
    assert.deepEqual(store.listStories({ limit: 10 }).items.map(s => s.last_seen_at), stories.map(s => s.last_seen_at));
    assert.deepEqual(store.listEvents({ limit: 10 }).items.map(e => e.last_updated_at), events.map(e => e.last_updated_at));
  });
}

test("G1-A: non-disclosure source modification time keeps its existing recency semantics", (t) => {
  const store = withStore(t);
  const document = createIntelDocument(source, { externalId: "modified", title: "CVE official update",
    documentType: "security_advisory", publishedAt: statement, observedAt: now }, now);
  const saved = store.upsertDocument(document, store.beginSourceRun(source, now), null, now).document;
  const sqlTime = store.db.prepare(`SELECT ${DOCUMENT_NEWS_TIME_SQL} time FROM documents d WHERE id=?`).get(saved.id).time;
  assert.equal(documentNewsTime(saved), now);
  assert.equal(sqlTime, now);
});

test("G1-A: bounded historical 2027 repair is dry-run/read-only, apply-twice and preserves original rows", async (t) => {
  const store = withStore(t);
  const result = await material([row(), row({ SecuritiesCompanyCode: "5000", CompanyName: "重大投資公司",
    "主旨": "本公司董事會決議重大投資" })]);
  for (const document of result.documents) document.observed_at = fact; // exact legacy adapter behavior
  persist(store, result);
  // Simulate persisted old-source aggregates, rather than using repaired writes.
  store.db.prepare("UPDATE stories SET first_seen_at=?,last_seen_at=?").run(fact, fact);
  store.db.prepare("UPDATE events SET first_seen_at=?,last_updated_at=?").run(fact, fact);
  const before = {};
  const tables = ["documents", "raw_fetches", "source_runs", "document_observations", "story_documents", "event_evidence", "document_promotion_decisions"];
  for (const table of tables) before[table] = store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const scope = { documentIds: result.documents.map(d => d.id) };
  const plan = planDisclosureTimeRepair(store, scope);
  assert.equal(plan.changes.length, 3, "two Stories and one promoted Event need repair");
  assert.equal(plan.changes[0].before.last_seen_at || plan.changes[0].before.last_updated_at, fact);
  assert.ok(store.listStories({ limit: 10 }).items.every(s => s.last_seen_at === fact), "dry-run must leave old DB unchanged");
  assert.throws(() => planDisclosureTimeRepair(store, { ...scope, maxStories: 1 }), /Story bound/);
  assert.throws(() => planDisclosureTimeRepair(store, { ...scope, maxDocuments: 1 }), /Document bound/);
  assert.deepEqual(applyDisclosureTimeRepair(store, plan), { changed_rows: 3 });
  assert.ok(store.listStories({ limit: 10 }).items.every(s => s.last_seen_at === statement));
  const event = store.listEvents({ limit: 10 }).items[0];
  assert.equal(event.last_updated_at, statement);
  assert.equal(event.occurred_at, fact);
  const second = planDisclosureTimeRepair(store, scope);
  assert.equal(second.changes.length, 0);
  assert.deepEqual(applyDisclosureTimeRepair(store, second), { changed_rows: 0 });
  for (const table of tables) assert.deepEqual(store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(), before[table], table);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(store.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("G1-A: stale or tampered repair plan is rejected before any derived writes", async (t) => {
  const store = withStore(t);
  const result = await material([row()]);
  persist(store, result);
  store.db.prepare("UPDATE stories SET first_seen_at=?,last_seen_at=?").run(fact, fact);
  const plan = planDisclosureTimeRepair(store, { documentIds: [result.documents[0].id] });
  const tampered = structuredClone(plan);
  tampered.changes[0].after.last_seen_at = now;
  assert.throws(() => applyDisclosureTimeRepair(store, tampered), /input changed/);
  store.db.prepare("UPDATE documents SET summary='a newer source revision' WHERE id=?").run(result.documents[0].id);
  assert.throws(() => applyDisclosureTimeRepair(store, plan), /input changed/);
  assert.equal(store.listStories({ limit: 1 }).items[0].last_seen_at, fact);
});

test("G1-B: real adapter duplicate issuer hints no longer collide; identical refetch preserves unresolved evidence without another run", async (t) => {
  const store = withStore(t);
  const originalRow = JSON.parse(readFileSync(new URL("./fixtures/tpex-material-g1.json", import.meta.url), "utf8"));
  const result = await material([originalRow]);
  assert.equal(result.documents[0].id, "doc:tpex-material-info:db56ec5b8a35cda8092424d6");
  // No company master is present: both the explicit hint and raw issuer fields
  // take the real resolver's unresolved branch, as in a failing TPEx collection.
  assert.equal(persist(store, result).insertedCount, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM unresolved_entity_mentions").get().n, 1);
  assert.equal(persist(store, result).insertedCount, 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM unresolved_entity_mentions").get().n, 1);
  assert.deepEqual(store.db.prepare("SELECT unresolved_count, ambiguous_count, error_count FROM entity_resolution_runs").all()
    .map(r => ({ ...r })), [{ unresolved_count: 1, ambiguous_count: 0, error_count: 0 }]);
  assert.deepEqual(store.db.prepare("SELECT DISTINCT version FROM entity_resolution_runs").all().map(r => r.version), ["1.0.3"]);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("G1-B: same normalized name with different tickers is unresolved until each exact identity exists", async (t) => {
  const store = withStore(t);
  const result = await material([row()]);
  const document = result.documents[0];
  const hints = ["9001", "9002"].map(value => ({ name: "同名公司", role: "issuer",
    identifier: { namespace: "ticker", authority: "TPEx", scope: "TPEx", value } }));
  document.raw_metadata = { ...document.raw_metadata, company_code: null, company_name: null,
    entity_hints: [...hints, hints[0], { ...hints[0], name: " 同名公司 " }] };
  persist(store, result);
  const runId = store.beginSourceRun(source, now);
  const ingest = (value) => store.ingestEntityMaster({ sourceId: source.id, sourceRunId: runId,
    entities: [normalizeEntityMaster({ id: `company:${value}`, entity_type: "company", canonical_name: "同名公司",
      identifiers: [{ namespace: "ticker", authority: "TPEx", scope: "TPEx", value }] }, source.id)], completeness: {} }, now);
  ingest("9001");
  const lineage = { sourceId: source.id, sourceRunId: runId };
  const partial = resolveDocumentEntities(store, document, lineage, now);
  assert.deepEqual(partial.mentions.map(m => m.entity_id), ["company:9001"]);
  assert.equal(partial.unresolved.length, 1, "9002 must not fall back to the company with ticker 9001");
  ingest("9002");
  const resolved = resolveDocumentEntities(store, document, lineage, now);
  assert.deepEqual(resolved.mentions.map(m => m.entity_id).sort(), ["company:9001", "company:9002"]);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM unresolved_entity_mentions").get().n, 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM document_entity_mentions").get().n, 2);
  const ambiguousDoc = { ...document, raw_metadata: { entity_hints: [{ name: "同名公司" }, { name: " 同名公司 " }] } };
  const ambiguous = resolveDocumentEntities(store, ambiguousDoc, lineage, now);
  assert.equal(ambiguous.mentions.length, 0);
  assert.equal(ambiguous.ambiguousCount, 1);
  assert.equal(ambiguous.unresolved[0].candidates.length, 2);
});

test("G1-B: resolution failure propagates and rolls back mentions and run ledger together", async (t) => {
  const store = withStore(t);
  const document = createIntelDocument(source, { externalId: "atomic", title: "原子性案例",
    rawMetadata: { entity_hints: [{ name: "原公司" }] } }, now);
  const runId = store.beginSourceRun(source, now);
  store.upsertDocument(document, runId, null, now);
  const lineage = { sourceId: source.id, sourceRunId: runId };
  resolveDocumentEntities(store, document, lineage, now);
  const originalRows = store.db.prepare("SELECT * FROM unresolved_entity_mentions").all();
  const original = store.replaceDocumentEntityMentions;
  const before = store.db.prepare("SELECT COUNT(*) n FROM entity_resolution_runs").get().n;
  store.replaceDocumentEntityMentions = function (...args) { original.apply(this, args); throw new Error("injected persistence failure"); };
  document.raw_metadata.entity_hints = [{ name: "新公司" }];
  assert.throws(() => resolveDocumentEntities(store, document, lineage, now), /injected persistence failure/);
  store.replaceDocumentEntityMentions = original;
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM entity_resolution_runs").get().n, before);
  assert.deepEqual(store.db.prepare("SELECT * FROM unresolved_entity_mentions").all(), originalRows);
});
