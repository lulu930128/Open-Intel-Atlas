import { companyBrief } from "../src/entities/companyIntelligence.js";
import { createHash } from "node:crypto";
import { PROFILE_DEFINITIONS } from "../src/atlasCapabilities.js";
import { macroProducers } from "../src/macro/changeJournal.js";
import { spawnSync } from "node:child_process";
import { openAtlasStore } from "../src/atlasStore.js";
import { processSourceResult, resumeEvidence } from "../src/atlasPipeline.js";
import { resolveDocumentEntities } from "../src/entities/resolve.js";

import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { join } from "node:path";
import test from "node:test";

import { createSourceResult } from "../src/atlasContracts.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { createSearchReader } from "../src/atlasSearchReader.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { applyClassificationConvergence, reconcileCountryEntityNames } from "../src/atlasReprocess.js";
import { rebuildEventForStory } from "../src/atlasEvents.js";

const now = "2026-09-06T03:00:00.000Z";

test("slow company intelligence cannot block health and releases its worker after timeout", { timeout: 10000 }, async t => {
  const source = fixtureSource();
  const registry = { all: [source], enabled: [source], get: id => id === source.id ? source : null };
  const root = mkdtempSync(join(verificationRoot(), "company-delay-"));
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_DB_PATH: join(root, "atlas.sqlite") });
  config.port = 0;
  const started = Promise.withResolvers();
  const searchReader = createSearchReader({
    dbPath: config.dbPath, timeoutMs: 1600, maxQueued: 0,
    forkProcess(...args) {
      const child = fork(...args);
      started.resolve(child);
      return child;
    }
  });
  const runtime = createAtlasRuntime({ config, registry, searchReader, clock: () => new Date(now) });
  t.after(() => runtime.close());
  const base = "http://127.0.0.1:" + (await runtime.listen()).port + "/api/v1/";
  assert.equal((await runtime.collector.runSource(source.id)).status, "success");
  runtime.store.db.exec(`
    ALTER TABLE entities RENAME TO fixture_entities;
    CREATE VIEW entities AS SELECT * FROM fixture_entities WHERE (
      WITH RECURSIVE slow(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM slow WHERE n < 50000000)
      SELECT sum(n) FROM slow
    ) > 0;
  `);
  const path = base + "company-intelligence?exchange=TWSE&symbol=2330";
  const pending = fetch(path);
  const child = await Promise.race([started.promise, pending.then(() => assert.fail("reader did not start"))]);
  assert.equal((await fetch(base + "health")).status, 200);
  assert.equal(child.exitCode, null);
  const response = await pending;
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error.code, "search_timeout");
  if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once("exit", resolve));
  runtime.store.db.exec("DROP VIEW entities; ALTER TABLE fixture_entities RENAME TO entities");
  assert.equal((await fetch(path)).status, 200);
});

for (const memory of [false, true]) {
  test("company intelligence matches REST and MCP on " + (memory ? "embedded memory" : "the isolated reader"), async t => {
    const source = fixtureSource();
    const registry = { all: [source], enabled: [source], get: id => id === source.id ? source : null };
    const config = loadConfig({ ATLAS_AUTO_COLLECT: "false" });
    const root = mkdtempSync(join(verificationRoot(), "company-transport-"));
    config.dbPath = memory ? ":memory:" : join(root, "atlas.sqlite");
    config.port = 0;
    const runtime = createAtlasRuntime({ config, registry, clock: () => new Date(now) });
    t.after(() => runtime.close());
    const base = "http://127.0.0.1:" + (await runtime.listen()).port;
    assert.equal((await runtime.collector.runSource(source.id)).status, "success");
    const input = { exchange: "TWSE", symbol: "2330", limit: 1 };
    const expected = JSON.parse(JSON.stringify(runtime.capabilities.companyIntelligence(input)));
    const version = () => runtime.store.db.prepare("PRAGMA data_version").get().data_version;
    const before = version();
    if (!memory) t.mock.method(runtime.store, "resolveStockNewsIdentity", () => assert.fail("HTTP thread executed SQL"));
    const response = await json(base + "/api/v1/company-intelligence?exchange=TWSE&symbol=2330&limit=1");
    assert.deepEqual(response, expected);
    const tool = await mcpRequest(base, "atlas.company.intelligence", input);
    assert.deepEqual(tool.result.structuredContent, expected);
    const missing = await fetch(base + "/api/v1/company-intelligence?exchange=TWSE&symbol=9999");
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, "stock_not_found");
    assert.equal(version(), before);
  });
}

test("Company REST and MCP share one snapshot capability", async (t) => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-capability-"));
  const source = fixtureSource();
  const registry = { all: [source], enabled: [source], get: (id) => id === source.id ? source : null };
  const config = loadConfig({
    ...process.env,
    ATLAS_AUTO_COLLECT: "false",
    ATLAS_COLLECT_ON_START: "false",
    ATLAS_DB_PATH: join(root, "atlas.sqlite"),
    HOST: "127.0.0.1",
    PORT: "1"
  });
  config.port = 0;
  const runtime = createAtlasRuntime({ config, registry, clock: () => new Date(now) });
  const address = await runtime.listen();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  const collection = await runtime.collector.runSource(source.id);
  assert.equal(collection.entity_count, 2);
  assert.equal(collection.document_count, 1);

  const stock = await json(`${baseUrl}/api/v1/stocks/TWSE/2330`);
  assert.equal(stock.profile, "company_snapshot_v1");
  assert.equal(stock.data.entity.canonical_name, "台灣積體電路製造股份有限公司");
  assert.equal(stock.data.summary.document_count, 1);
  assert.equal(stock.data.relations[0].to.id, "security:twse:2330");

  const profile = await json(`${baseUrl}/api/v1/companies/${encodeURIComponent("company:tw:22099131")}`);
  assert.equal(profile.profile, "company_profile_v1");
  assert.equal(profile.data.identifiers[0].value, "22099131");

  const evidence = await json(`${baseUrl}/api/v1/companies/${encodeURIComponent("company:tw:22099131")}/evidence`);
  assert.equal(evidence.data.documents[0].entity_context.method, "structured_identifier");

  const relations = await json(`${baseUrl}/api/v1/companies/${encodeURIComponent("company:tw:22099131")}/relations?limit=1`);
  assert.equal(relations.data.relations.length, 1);
  assert.equal(relations.pagination.byte_budget, 512 * 1024);
  assert.ok(relations.pagination.serialized_bytes <= relations.pagination.byte_budget);

  const mcp = await mcpRequest(baseUrl, "atlas.company.snapshot", { exchange: "TWSE", symbol: "2330", limit: 12 });
  assert.equal(mcp.result.structuredContent.profile, "company_snapshot_v1");
  assert.deepEqual(mcp.result.structuredContent.data, stock.data);
  assert.deepEqual(mcp.result.structuredContent.coverage, stock.coverage);
  assert.equal(stock.coverage.company_master.status, "current");
  assert.equal(stock.coverage.official_disclosure.status, "current");
  assert.equal(stock.coverage.general_news.status, "unknown");
  assert.equal(stock.coverage.status, "partial");

  const beforeReads = runtime.store.db.prepare("SELECT total_changes() count").get().count;
  const disclosures = await json(`${baseUrl}/api/v1/company-disclosures?market=TWSE&limit=1`);
  assert.equal(disclosures.profile, "company_disclosures_v1");
  assert.equal(disclosures.data.length, 1);
  assert.equal(disclosures.data[0].promotion_decision.status, "held");
  assert.equal(disclosures.data[0].classification.primary_domain, "finance");
  const stockDisclosures = await json(`${baseUrl}/api/v1/company-disclosures?exchange=TWSE&symbol=2330`);
  assert.equal(stockDisclosures.coverage.scope, "stock");
  assert.equal(stockDisclosures.data[0].id, disclosures.data[0].id);
  assert.equal((await fetch(`${baseUrl}/api/v1/company-disclosures?exchange=TWSE&symbol=9999`)).status, 404);
  assert.equal((await json(`${baseUrl}/api/v1/company-news`)).data.length, 0);
  const disclosureMcp = await mcpRequest(baseUrl, "atlas.company.disclosures", { market: "TWSE", limit: 1 });
  assert.deepEqual(disclosureMcp.result.structuredContent, disclosures);
  assert.equal((await json(`${baseUrl}/api/v1/companies?market=TPEX&q=2330`)).data.length, 0);
  assert.equal((await json(`${baseUrl}/api/v1/companies?market=TWSE&q=2330`)).data.length, 1);
  assert.equal(runtime.store.db.prepare("SELECT total_changes() count").get().count, beforeReads, "GET and MCP reads must not write");

  // Recreate a pre-policy Event, then converge without deleting historical evidence.
  const document = runtime.store.getDocument(disclosures.data[0].id, true);
  runtime.store.saveDocumentPromotionDecision(document.id, { ...document.promotion_decision, status: "promoted", eligible: true, version: "1.0.0" });
  const storyId = runtime.store.db.prepare("SELECT story_id FROM story_documents WHERE document_id = ?").get(document.id).story_id;
  const oldEvent = rebuildEventForStory(runtime.store, storyId, now);
  const eventParams = { exchange: "TWSE", symbol: "2330", limit: 1 };
  const stockEvents = await json(`${baseUrl}/api/v1/events?exchange=TWSE&symbol=2330&profile=latest_events_v1&limit=1`);
  const company = stock.data.entity.id;
  const before = runtime.store.getStoredEventState(oldEvent.id);
  const moved = { ...before, entity_ids: ["company:fixture:B"] };
  // T05. Keep the old cursor, interleave genuine journal triggers with a
  // test-only producer, then remove the fixture without changing other tests.
  {
    const legacy = runtime.capabilities.changes;
    const db = runtime.store.db;
    const cursor = legacy({cursor:"now"}).pagination.next_cursor;
    db.exec("SAVEPOINT mixed_feed");
    try {
      const synthetic = db.prepare(`INSERT INTO atlas_change_sequence
        (producer,evidence_key,change_type,primary_domain,observed_at)
        VALUES ('fixture_company',?,'item_changed','finance',?)`);
      synthetic.run("one",now);
      const story = runtime.store.recordStoryUpdate(storyId,before,moved,now);
      synthetic.run(story,now);
      db.exec(`INSERT INTO macro_releases(id,release_group,reference_period,period_kind,period_key,period_start,period_end,requirements_json)
        VALUES('US:test','test','2026-Q1','quarter','2026-Q1','2026-01-01','2026-04-01','{}')`);
      db.prepare("UPDATE macro_releases SET first_observed_at=? WHERE id='US:test'").run(now);
      synthetic.run("three",now);
      const first = legacy({cursor,limit:1});
      const second = legacy({cursor:first.pagination.next_cursor,limit:1});
      assert.deepEqual(first.data.map(x=>x.id),[story]);
      assert.deepEqual(second.data.map(x=>x.change_type),["macro_release_observed"]);
      assert.equal(second.pagination.has_more,false);
      assert.deepEqual(legacy({order:"recent",limit:2}).data.map(x=>x.id),[second.data[0].id,story]);
      const head = runtime.store.listStoryUpdates().head_sequence;
      synthetic.run("late",now);
      const page = db.prepare(`SELECT sequence,evidence_key FROM atlas_change_sequence
        WHERE producer='fixture_company' AND sequence>? AND sequence<=? ORDER BY sequence LIMIT 1`);
      const keys = [];
      let row, last = 0;
      while ((row = page.get(last,head))) { keys.push(row.evidence_key); last=row.sequence; }
      assert.deepEqual(keys,["one",story,"three"]);
      assert.equal(page.get(head,head+1).evidence_key,"late");
      assert.deepEqual(legacy({cursor:second.pagination.next_cursor}).data,[]);
    } finally { db.exec("ROLLBACK TO mixed_feed; RELEASE mixed_feed"); }
  }
  const correction = runtime.store.recordStoryUpdate(storyId, before, moved, now);
  const newOnly = runtime.store.recordStoryUpdate(storyId, moved, { ...moved, entity_ids: [...moved.entity_ids, "country:us"] }, now);
  const changes = runtime.capabilities.changes;
  const prepare = runtime.store.db.prepare.bind(runtime.store.db);
  const scopedPlans = [];
  const prepared = t.mock.method(runtime.store.db, "prepare", sql => {
    if (sql.includes("previous_state_json") && sql.includes("ORDER BY sequence")) {
      const bindings = Array(sql.match(/\?/g).length).fill(null);
      scopedPlans.push(prepare("EXPLAIN QUERY PLAN " + sql).all(...bindings).map(row => row.detail));
    }
    return prepare(sql);
  });
  const recent = changes({ ...eventParams, order: "recent" });
  assert.equal(recent.data[0].id, correction);
  const next = changes({ ...eventParams, cursor: recent.pagination.next_cursor });
  assert.ok(next.data[0].current_state.entity_ids.includes(company));
  assert.equal(next.pagination.next_cursor, null);
  assert.throws(() => changes({ ...eventParams, order: "forward", cursor: recent.pagination.next_cursor }), /different filters/);
  assert.deepEqual(changes({ ...eventParams, cursor: recent.pagination.head_cursor }).data, []);
  const bChanges = runtime.store.listStoryUpdates({ company_id: moved.entity_ids[0] }).items;
  prepared.mock.restore();
  assert.ok(scopedPlans.length >= 2, "exercise recent and forward scoped reads");
  for (const plan of scopedPlans) {
    assert.ok(plan.every(line => !line.includes("TEMP B-TREE FOR ORDER BY")), plan.join("\n"));
  }
  assert.deepEqual(bChanges.map(row => row.id), [correction, newOnly]);
  // Evidence keys are unique within a producer, not across the whole journal.
  runtime.store.db.exec("SAVEPOINT overlapping_key");
  try {
    runtime.store.db.prepare(`INSERT INTO atlas_change_sequence
      (producer, evidence_key, change_type, primary_domain, observed_at)
      VALUES ('macro_releases', ?, 'macro_release_observed', 'finance', ?)`).run(correction, now);
    assert.deepEqual(changes({ ...eventParams, cursor: recent.pagination.head_cursor }).data, []);
  } finally {
    runtime.store.db.exec("ROLLBACK TO overlapping_key; RELEASE overlapping_key");
  }
  assert.deepEqual(stockEvents.data.map(event => event.id), [oldEvent.id]);
  assert.equal(stockEvents.query.stock.security_id, "security:twse:2330");
  assert.deepEqual((await mcpRequest(baseUrl, "atlas.latest", eventParams)).result.structuredContent.data, stockEvents.data);
  assert.equal((await fetch(`${baseUrl}/api/v1/events?symbol=2330`)).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/v1/events?exchange=TPEX&symbol=2330`)).status, 404);
  const evidenceCount = runtime.store.db.prepare("SELECT COUNT(*) count FROM event_evidence").get().count;
  const result = applyClassificationConvergence(runtime.store, { evaluatedAt: now });
  assert.equal(result.held_events, 1);
  assert.equal(runtime.store.listEvents().items.length, 0);
  assert.equal(runtime.store.getEvent(oldEvent.id).publication_status, "held");
  assert.equal(runtime.store.db.prepare("SELECT COUNT(*) count FROM event_evidence").get().count, evidenceCount);
  assert.ok(runtime.store.listStoryUpdates().items.some((item) => item.importance.reason_codes.includes("PUBLICATION_POLICY_CHANGED")));
  assert.equal(runtime.store.getEntityDocuments("company:tw:22099131").documents.length, 1);
  assert.throws(() => applyClassificationConvergence(runtime.store, { maxDocuments: 0 }), /bound/);
  const second = applyClassificationConvergence(runtime.store, { evaluatedAt: now });
  assert.equal(second.classification_writes + second.promotion_writes + second.event_writes + second.held_events, 0);
  const db = runtime.store.db;
  const issuer = stock.data.entity.canonical_name;
  db.prepare(`INSERT INTO entities (id,entity_type,canonical_name,country_code,metadata_json,created_at,updated_at)
    VALUES ('country:tw','country',?,'TW','{}',?,?) ON CONFLICT(id) DO UPDATE SET canonical_name=excluded.canonical_name`).run(issuer, now, now);
  db.prepare("UPDATE documents SET location_json=? WHERE id=?").run(
    JSON.stringify({ label: issuer, precision: "issuer", country_code: "TW" }), document.id);
  const alias = db.prepare("INSERT OR IGNORE INTO entity_aliases (entity_id,alias) VALUES ('country:tw',?)");
  alias.run(issuer);
  alias.run("Taiwan");
  const repair = reconcileCountryEntityNames(runtime.store);
  assert.ok(repair.removed_issuer_aliases.some(row => row.entity_id === "country:tw" && row.alias === issuer));
  assert.equal(db.prepare("SELECT canonical_name FROM entities WHERE id='country:tw'").get().canonical_name, "TW");
  assert.ok(db.prepare("SELECT alias FROM entity_aliases WHERE entity_id='country:tw' AND alias='Taiwan'").get());
  assert.equal(runtime.store.getEntityDocuments(company).documents.length, 1);
  assert.deepEqual(reconcileCountryEntityNames(runtime.store), { changed: 0, ids: [], removed_issuer_aliases: [] });
  runtime.store.db.prepare("UPDATE events SET publication_status = 'published' WHERE id = ?").run(oldEvent.id);
  assert.equal(applyClassificationConvergence(runtime.store, { evaluatedAt: now }).held_events, 1, "repair interrupted Event publication even when Document decisions are already current");
  const unresolved = createIntelDocument(source, { externalId: "unresolved", title: "公司例行公告（未解析公司）", publishedAt: now,
    rawMetadata: { disclosure_type: "company_material_information" } }, now);
  runtime.store.upsertDocument(unresolved, null, null, now);
  const pageOne = await json(`${baseUrl}/api/v1/company-disclosures?market=TWSE&limit=1`);
  assert.ok(pageOne.pagination.next_cursor);
  const pageTwo = await json(`${baseUrl}/api/v1/company-disclosures?market=TWSE&limit=1&cursor=${encodeURIComponent(pageOne.pagination.next_cursor)}`);
  assert.notEqual(pageOne.data[0].id, pageTwo.data[0].id);
  assert.deepEqual(new Set([pageOne.data[0].id, pageTwo.data[0].id]), new Set([document.id, unresolved.id]));
  assert.equal((await fetch(`${baseUrl}/api/v1/company-disclosures?market=TPEX&cursor=${encodeURIComponent(pageOne.pagination.next_cursor)}`)).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/v1/company-disclosures?exchange=TWSE&symbol=2330&cursor=${encodeURIComponent(pageOne.pagination.next_cursor)}`)).status, 400);
  assert.throws(() => applyClassificationConvergence(runtime.store, { maxDocuments: 1 }), /truncated/);
});

function fixtureSource() {
  const source = {
    id: "company-capability-fixture",
    name: "Company capability fixture",
    providerType: "official_json",
    sourceClass: "official_registry",
    authorityClass: "official",
    documentType: "financial_release",
    domains: ["finance"],
    languages: ["zh-TW"],
    countries: ["TW"],
    homepage: "https://example.test",
    docsUrl: "https://example.test/docs",
    attribution: "Fixture",
    policyNote: "Test only",
    cadenceMs: 60_000,
    timeoutMs: 1_000,
    enabled: true,
    disabledReason: null,
    catchupMode: "latest_only",
    cadence: "1m",
    mediaPolicy: {},
    coverage: { capabilities: ["company.master", "company.disclosures"], markets: ["TWSE"], guarantee: "complete_snapshot" }
  };
  source.run = async () => createSourceResult({
    source,
    startedAt: now,
    finishedAt: now,
    fetches: fixtureFetch(),
    entities: [
      {
        id: "company:tw:22099131",
        entity_type: "company",
        canonical_name: "台灣積體電路製造股份有限公司",
        country_code: "TW",
        master_authority: "official",
        aliases: ["台積電", "TSMC"],
        identifiers: [{ namespace: "business_registration", authority: "Taiwan MOEA", scope: "TW", value: "22099131" }],
        metadata: { ticker: "2330", exchange: "TWSE" }
      },
      {
        id: "security:twse:2330",
        entity_type: "security",
        canonical_name: "台積電 2330",
        country_code: "TW",
        master_authority: "official",
        aliases: ["2330"],
        identifiers: [{ namespace: "ticker", authority: "TWSE", scope: "TWSE", value: "2330" }],
        metadata: { ticker: "2330", exchange: "TWSE" }
      }
    ],
    relations: [{ from_entity_id: "company:tw:22099131", to_entity_id: "security:twse:2330", relation_type: "listed_as" }],
    documents: [createIntelDocument(source, {
      externalId: "disclosure:1",
      canonicalUrl: "https://example.test/disclosures/1",
      title: "台積電重大訊息",
      summary: "董事會決議。",
      publishedAt: now,
      eventKey: "disclosure:1",
      eventTypeCandidate: "finance.corporate",
      rawMetadata: {
        disclosure_type: "company_material_information",
        entity_hints: [{ name: "台積電", role: "issuer", identifier: { namespace: "ticker", authority: "TWSE", scope: "TWSE", value: "2330" } }]
      }
    }, now)],
    counts: { upstream_item_count: 1, processed_item_count: 1 },
    completeness: { status: "complete", snapshot_complete: true }
  });
  return source;
}

function fixtureFetch() {
  return { url: "https://example.test/feed", status: 200, contentType: "application/json", rawPayload: "{}", payloadTruncated: false };
}

async function json(url) {
  const response = await fetch(url);
  if (response.status !== 200) assert.fail(`HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}

async function mcpRequest(baseUrl, name, input) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: name,
      method: "tools/call",
      params: {
        name,
        arguments: input,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "company-regression", version: "1.0.0" }
        }
      }
    })
  });
  if (response.status !== 200) assert.fail(`HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}

test("T04 immutable same-URL revisions, replay, master repair and link-only changes", async t => {
  const store = openAtlasStore(":memory:");
  t.after(()=>store.close());
  const source = fixtureSource(), result = await source.run();
  store.registerSources([source]);
  const run = store.beginSourceRun(source,now);
  const doc = result.documents[0];
  const count = name => store.db.prepare("SELECT count(*) n FROM "+name).get().n;
  const save = d => {
    store.upsertDocument(d,run,null,now);
    return [...resumeEvidence(store,now)];
  };
  save(doc);
  assert.equal(store.db.prepare("SELECT state FROM ct_input").get().state,"unresolved");
  processSourceResult(store,run,{...result,documents:[]},now);
  assert.equal(count("ct_evidence"),1);
  assert.equal(count("ct_association"),2);
  assert.match(store.db.prepare("SELECT links_json FROM ct_association ORDER BY seq DESC").get().links_json,/company:tw:22099131/);
  const revision = {...doc,summary:"更正內容",content_hash:"v2"};
  save(revision);
  save(revision);
  assert.equal(count("ct_evidence"),2);
  assert.equal(count("ct_input"),2);
  assert.equal(count("ct_association"),3);
  const versions = store.db.prepare("SELECT * FROM ct_evidence ORDER BY id").all();
  assert.equal(versions[0].canonical_url,versions[1].canonical_url);
  assert.notEqual(versions[0].content_version,versions[1].content_version);
  assert.throws(()=>store.db.exec("UPDATE ct_evidence SET canonical_url=NULL"),/immutable/);
  assert.throws(()=>store.db.exec("DELETE FROM ct_association"),/immutable/);
  const other = {...source,id:"alternate"};
  store.registerSources([other]);
  const observed = store.upsertDocument({...revision,id:"other",source_id:other.id},null,null,now);
  assert.equal(observed.observationOnly,true);
  assert.equal(count("ct_input"),2);
  resolveDocumentEntities(store,{...revision,raw_metadata:{}},{sourceId:source.id},now);
  assert.equal(count("ct_association"),4);
  assert.equal(count("ct_evidence"),2);
  assert.equal(store.db.prepare("SELECT links_json FROM ct_association ORDER BY seq DESC").get().links_json,"[]");
  save(doc);
  assert.equal(count("ct_evidence"),2);
  assert.equal(count("ct_input"),3);
  assert.equal(count("ct_association"),5);
  store.db.exec("CREATE TRIGGER fail_input BEFORE INSERT ON ct_input BEGIN SELECT RAISE(ABORT,'interrupt'); END");
  assert.throws(()=>save({...doc,title:"failed revision"}),/interrupt/);
  assert.equal(count("ct_evidence"),2);
  assert.equal(store.getDocument(doc.id,true).title,doc.title);
});

for (const stop of ["document","before_commit","after_commit"]) {
  test("T06 process exit at "+stop+" resumes once on the original collection owner",async t=>{
    const root=mkdtempSync(join(verificationRoot(),"input-exit-"));
    const config=loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_DB_PATH:join(root,"test.sqlite")});
    const source=fixtureSource(),result=await source.run();
    const setup=openAtlasStore(config.dbPath);
    setup.registerSources([source]);
    const run=setup.beginSourceRun(source,now);
    processSourceResult(setup,run,{...result,documents:[]},now);
    setup.close();
    const child=spawnSync(process.execPath,["--input-type=module","-e",`
      import {openAtlasStore} from "./src/atlasStore.js";
      import {resumeEvidence} from "./src/atlasPipeline.js";
      const store=openAtlasStore(${JSON.stringify(config.dbPath)});
      store.upsertDocument(${JSON.stringify(result.documents[0])},${JSON.stringify(run)},null);
      const stop="${stop}";
      if(stop==="document")process.exit(71);
      store.transaction(()=>{
        if([...resumeEvidence(store,new Date().toISOString())].length!==1)throw Error("missing work");
        if(stop==="before_commit")process.exit(71);
      });
      process.exit(71);
    `],{windowsHide:true,encoding:"utf8"});
    assert.equal(child.status,71,child.stderr);
    const registry={all:[source],enabled:[source],get:id=>id===source.id?source:null};
    for(let pass=0;pass<2;pass++){
      const rt=createAtlasRuntime({config,registry});
      try {
        const db=rt.store.db;
        assert.equal(db.prepare("SELECT count(*) n FROM ct_evidence").get().n,1);
        assert.equal(db.prepare("SELECT count(*) n FROM ct_input WHERE state='resolved'").get().n,1);
        assert.equal(db.prepare("SELECT count(*) n FROM ct_association").get().n,1);
        assert.equal(db.prepare("SELECT count(*) n FROM atlas_change_sequence").get().n,0);
        assert.equal(db.prepare("PRAGMA foreign_key_check").get(),undefined);
      } finally {await rt.close();}
    }
    t.after(()=>rmSync(root,{recursive:true,force:true}));
  });
}

test("T04 superseded unresolved inputs never retry against the new body", async t => {
  const store = openAtlasStore(":memory:");
  t.after(()=>store.close());
  const source = fixtureSource(), result = await source.run();
  store.registerSources([source]);
  const run = store.beginSourceRun(source,now);
  const doc = result.documents[0];
  store.upsertDocument(doc,run,null,now);
  assert.deepEqual([...resumeEvidence(store,now)],[1]);
  assert.equal(store.db.prepare("SELECT state FROM ct_input").get().state,"unresolved");
  store.upsertDocument({...doc,summary:"replacement"},run,null,now);
  const rows=store.db.prepare(`SELECT state,reconstruction,summary_hash FROM ct_input i
    JOIN ct_evidence e ON e.id=i.evidence_id ORDER BY i.seq`).all();
  assert.deepEqual(rows.map(x=>x.state),["superseded","pending"]);
  assert.equal(rows[0].reconstruction,"NO_RAW_REFERENCE");
  assert.equal(rows[0].summary_hash,createHash("sha256").update(doc.summary).digest("hex"));
  assert.notEqual(rows[0].summary_hash,rows[1].summary_hash);
  assert.deepEqual([...resumeEvidence(store,now,true)],[2]);
  processSourceResult(store,run,{...result,documents:[]},now);
  assert.deepEqual([...resumeEvidence(store,now,true)],[]);
  assert.deepEqual(store.db.prepare("SELECT state FROM ct_input ORDER BY seq").all().map(r=>r.state),["superseded","resolved"]);
  assert.equal(store.db.prepare("SELECT count(*) n FROM ct_association WHERE input_seq=1").get().n,1);
});

test("T02 a section timeout cannot erase other research or imply zero matches",()=>{
  const disclosures={data:[{id:"doc",source_id:"test",topics:["clarification"],change_kind:"first_observed"}],
    freshness:{status:"current"},pagination:{},warnings:[]};
  const result=companyBrief({disclosures,now,limit:1,store:{companyNewsStories(){throw new DOMException("slow","TimeoutError");}}});
  assert.equal(result.data.length,6);
  assert.equal(result.data.find(s=>s.section==="news_groups").matched_in_window,null);
  assert.equal(result.warnings[0].code,"SECTION_TIMEOUT");
  assert.equal(result.data.find(s=>s.section==="review_notices").items[0].id,"doc");
});

test("T05 change profile describes only Story/Event and the registered macro decoders",()=>{
  assert.match(PROFILE_DEFINITIONS.find(p=>p.id==="change_feed_v1").description,/Story\/Event and macroeconomic/);
  assert.deepEqual(macroProducers,["macro_calendar_versions","macro_releases","macro_observations","macro_policy_decisions","macro_artifacts"]);
});

import {trackingSlice,claimDue,finishDue,coveredInterval,exchangeWindow} from "../src/entities/tracking.js";
import {trackingRead} from "../src/entities/trackingRead.js";
import {classify} from "../src/entities/trackingRules.js";

const clock="2026-12-24T08:00:00.000Z";
async function researchFixture(t) {
  const store=openAtlasStore(":memory:"), db=store.db;
  t.after(()=>store.close());
  const source=fixtureSource();
  source.id="twse-material-info";source.coverage.guarantee="bounded_window";
  const input=await source.run();
  store.registerSources([source]);
  const run=store.beginSourceRun(source,now);
  processSourceResult(store,run,{...input,documents:[]},now);
  db.exec("UPDATE ct_control SET enabled=1");
  function put(id,title,summary="",publishedAt=now,metadata={}) {
    const doc=createIntelDocument(source,{externalId:id,canonicalUrl:"https://example.test/"+id,
      title,summary,publishedAt,rawMetadata:{...input.documents[0].raw_metadata,...metadata}},clock);
    store.upsertDocument(doc,run,null,clock);
    [...resumeEvidence(store,clock)];
    return doc.id;
  }
  function drain(at=clock) {
    while(trackingSlice(store,"runner",at)) {}
  }
  return {store,db,run,source,put,drain,one:s=>db.prepare(s).get()};
}
const meeting="1.召開法人說明會之日期：115/12/15 2.召開法人說明會之時間：14 時 00 分 3.召開法人說明會之地點：富邦國際會議中心(台北市敦化南路一段108號B2F(B廳)) 4.法人說明會擇要訊息：公開資訊";
for(const order of ["forward","reverse","ambiguous"]) test("T08 same venue & minute, no original ID: "+order,async t=>{
  const {db,one,put,drain}=await researchFixture(t);
  const correction=()=>put("fix","更正公告法人說明會",meeting,"2026-12-14T06:50:02.000Z");
  if(order==="reverse") {
    correction();drain();
    assert.equal(one("SELECT disposition FROM ct_work").disposition,"unmatched");
  }
  put("first","公告法人說明會",meeting,"2026-12-14T05:46:45.000Z");
  if(order==="ambiguous") put("second","公告另一場法說會",meeting);
  put("other","另一地點法說會",meeting.replace("富邦","其他"));
  for(let i=0;i<53;i++) put("noise"+i,"routine"+i,"", "2026-12-14T06:00:00.000Z");
  if(order!=="reverse") correction();
  drain();
  assert.equal(one("SELECT count(*) n FROM ct_support WHERE role='corrects'").n,order==="ambiguous"?0:1);
  assert.equal(one("SELECT count(*) n FROM ct_item").n,order==="ambiguous"?3:2);
  assert.equal(one("SELECT count(*) n FROM ct_revision WHERE state='completed'").n,0);
  const count=()=>one("SELECT count(*) n FROM ct_change").n,n=count();
  for(let i=0;i<2;i++) {db.exec("UPDATE ct_work SET disposition=NULL");drain();assert.equal(count(),n);}
});
test("T08/09 historical deadline is immediately due, date change preserves baseline, late worker rejected",async t=>{
  const {db,store,put,drain,one,run}=await researchFixture(t);
  const id=put("goal","本公司預計2026年12月10日量產");
  drain();
  assert.equal(one("SELECT due_at FROM ct_check").due_at,clock);
  put("change","更正預計延後至2026年12月20日量產","", "2026-12-12T00:00:00.000Z",{original_document_id:id});
  drain();
  const list=()=>trackingRead(db,{exchange:"TWSE",symbol:"2330"},"company_tracking_v1",clock).data;
  assert.equal(list().length,1);
  assert.equal(list()[0].original_due,"2026-12-10");assert.equal(list()[0].current_due,"2026-12-20");
  assert.equal(classify({title:"已試產",authority_class:"official"},true).milestone,"pilot");
  assert.notEqual(classify({title:"尚未量產",authority_class:"official"},true).state,"completed");
  const retry="2026-12-25T01:00:00.000Z",ready="2026-12-25T02:00:00.000Z";
  db.prepare("UPDATE source_runs SET status='success',finished_at=? WHERE id=?").run(clock,run);
  db.prepare("INSERT OR REPLACE INTO source_schedule_state(source_id,backoff_until,updated_at) VALUES('twse-material-info',?,?)").run(ready,clock);
  const lost=claimDue(store,"lost",retry,1);
  const now2="2026-12-25T01:00:01.000Z";
  const current=claimDue(store,"restarted",now2);
  assert.equal(finishDue(store,lost,retry,now2),false);
  assert(finishDue(store,current,now2,now2));
  const last=()=>one("SELECT * FROM ct_check ORDER BY seq DESC");
  assert.equal(JSON.parse(last().coverage).reason,"SOURCE_BACKOFF");
  assert.equal(one("SELECT last_complete_at FROM ct_due").last_complete_at,null);
  const job=claimDue(store,"restarted",ready);
  const window=(from,to)=>db.prepare("UPDATE ct_window SET start_at=?,end_at=?,reason='DATED_DISCLOSURE_BATCH'").run(from,to);
  window("2026-09-01T00:00:00.000Z","2026-12-19T15:59:59.999Z");
  assert(finishDue(store,job,ready,ready));
  assert.equal(JSON.parse(last().coverage).reason,"WINDOW_NOT_COVERED");
  assert.equal(one("SELECT last_complete_at FROM ct_due").last_complete_at,null);
  window("2026-09-01T00:00:00.000Z",clock);
  const resumed=last().next_at;
  drain(resumed);
  assert.equal(last().result,"no_change");
  assert.equal(JSON.parse(last().coverage).history_complete,false);
  assert.equal(one("SELECT last_complete_at FROM ct_due").last_complete_at,"2026-12-20T15:59:59.999Z");
});
test("T09 no head, middle or tail gaps and never infer bounds from the latest article",()=>{
  const iso=n=>new Date(n).toISOString(), w=(a,b)=>({start_at:iso(a),end_at:iso(b)});
  for(const windows of [[w(2,10)],[w(1,8)],[w(1,5),w(7,10)],[]])
    assert.equal(coveredInterval(windows,iso(1),iso(10)).covered,false);
  assert(coveredInterval([w(1,5),w(6,10)],iso(1),iso(10)).covered);
  assert.equal(exchangeWindow([{"發言日期":"1151223"}],{finished_at:clock,processed_item_count:1,upstream_item_count:1}),null);
});
test("T10 frozen high water mark, same instant additions, expiry, scope, delayed filing and backlog",async t=>{
  const {db,put,drain}=await researchFixture(t);
  const query=(opts={},at=clock)=>trackingRead(db,{symbol:"2330",exchange:"TWSE",limit:1,...opts},"company_tracking_changes_v1",at);
  put("a","本公司計畫擴廠");put("b","本公司計畫送樣");drain();
  const first=query(), cursor=first.pagination.next_cursor;
  assert(cursor);
  put("c","本公司計畫量產");drain();
  const second=query({cursor});
  assert.equal(second.pagination.next_cursor,null);
  assert.notEqual(second.data[0].sequence,first.data[0].sequence);
  assert.equal(second.coverage.through_sequence,first.coverage.upper_sequence);
  assert.equal(query({after_sequence:second.coverage.through_sequence}).data.length,1);
  assert.throws(()=>query({cursor,kind:"lead"}),/rebuild/);
  assert.throws(()=>query({cursor},"2026-12-26T00:00:00Z"),/rebuild/);
  put("late","本公司計畫試產");drain("2026-12-25T08:00:00.000Z");
  assert.equal(query({limit:10,as_of:clock},"2026-12-25T08:00:00.000Z").data.length,3);
  db.exec("UPDATE ct_work SET disposition=NULL,retry_at='2026-12-26T00:00:00Z' WHERE association=1");
  const p=query().coverage.progress;
  assert(p.traversed&&!p.drained&&p.deferred===1);
});

test("T08 dated move requires both dates, unique venue, time, field 4, and an unconditional statement",async t=>{
  const {put,drain,db,one}=await researchFixture(t);
  const basis=meeting.replace("115/12/15","115/10/23").replace("公開資訊","第一場專案簡報 5.其他應敘明事項：無");
  const moved=basis.replace("10/23","10/28");
  const title="本公司原定10月23日法人說明會延期至10月28日舉行";
  put("base","本公司受邀參加法說會",basis);
  put("notice","本公司原訂於115年10月23日法人說明會如因颱風停止上班將延期舉辦");
  put("conditional","本公司法說會增加若因颱風可能延期說明",basis,"2026-10-20T07:12:00.000Z");
  put("missing","法說會延期至10月28日",moved,"2026-10-21T00:00:00.000Z");
  put("wrong-time",title,moved.replace("14 時","13 時"),"2026-10-21T00:00:01.000Z");
  put("wrong-field",title,moved.replace("第一場","第二場"),"2026-10-21T00:00:02.000Z");
  put("wrong-venue",title,moved.replace("富邦","第二場"),"2026-10-21T00:00:03.000Z");
  drain();
  assert.equal(one("SELECT count(*) n FROM ct_revision WHERE state='delayed'").n,0);
  assert.equal(one("SELECT count(*) n FROM ct_work WHERE disposition='unmatched'").n,4);
  put("move",title,moved,"2026-10-22T00:00:00.000Z");drain();
  const result=trackingRead(db,{exchange:"TWSE",symbol:"2330"},"company_tracking_v1",clock);
  assert.equal(result.data.length,1);
  const item=result.data[0];
  assert.equal(item.state,"delayed");
  assert.equal(item.original_due,"2026-10-23T14:00:00+08:00");
  assert.equal(item.current_due,"2026-10-28T14:00:00+08:00");
  assert.equal(item.actual,null);
  db.exec("update ct_work set disposition=null");drain();
  assert.equal(one("SELECT max(revision) n FROM ct_revision").n,item.revision);
});

test("unchanged SOURCE_INCOMPLETE advances live scheduling without rewriting historical checks",async t=>{
  const {db,put,drain,one,run}=await researchFixture(t);
  put("goal","本公司預計2026年12月10日量產");
  db.prepare("UPDATE source_runs SET finished_at=?,status='partial' WHERE id=?").run(clock,run);
  drain();
  const check=one("SELECT * FROM ct_check ORDER BY seq DESC");
  assert.equal(JSON.parse(check.coverage).reason,"SOURCE_INCOMPLETE");
  const retry=one("SELECT next_at FROM ct_due").next_at;
  drain(retry);
  const next=one("SELECT next_at FROM ct_due").next_at;
  assert.ok(next>retry);
  assert.equal(one("SELECT max(seq) n FROM ct_check").n,check.seq);
  const current=input=>trackingRead(db,input,"company_tracking_detail_v1",retry).data[0];
  assert.equal(current({item_id:check.item_id}).next_check_at,next);
  assert.equal(current({item_id:check.item_id,as_of:clock}).next_check_at,check.next_at);
  assert.equal(trackingRead(db,{exchange:"TWSE",symbol:"2330"},"company_tracking_v1",retry).data[0].next_check_at,next);
});
