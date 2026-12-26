import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { join } from "node:path";
import test from "node:test";

import { createCollector } from "../src/atlasCollector.js";
import { createSourceResult } from "../src/atlasContracts.js";
import { processSourceResult, refreshPublisherLinks } from "../src/atlasPipeline.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { fetchYahooTwStockNewsTarget } from "../src/sources/finance/taiwanCompanyNews.js";
import { buildPublisherMatcher, buildTargetIdentityContext, classifyTargetRelevance, relevanceMetadata } from "../src/entities/companyNewsRelevance.js";
import { planCompanyNewsRemediation, applyCompanyNewsRemediation } from "../src/entities/remediateCompanyNews.js";
import { mergeDocumentMetadata } from "../src/atlasStore.js";

const NOW = "2026-09-06T10:00:00.000Z";

test("content relevance rejects feed scope, bare numeric collisions and unavailable identity", () => {
  const identity = { identifier: { namespace: "ticker", authority: "TWSE", value: "2330" }, names: ["台積電", "TSMC"] };
  assert.equal(classifyTargetRelevance({ title: "台生材(6649) 營收公告" }, identity).status, "not_matched");
  assert.equal(classifyTargetRelevance({ title: "營收 2330 萬元、12330、TSMCX" }, identity).status, "not_matched");
  assert.equal(classifyTargetRelevance({ title: "台積電 新聞" }, null).status, "identity_unavailable");
  for (const title of ["台積電法說", "台積電（2330）", "股票代號:2330", "TSMC earnings"]) {
    assert.equal(classifyTargetRelevance({ title }, identity).status, "matched");
  }
});

test("canonical unique two-character Chinese aliases remain usable", () => {
  const security = { id: "security", entity_type: "security", canonical_name: "鴻海證券" };
  const company = { id: "company", canonical_name: "鴻海精密工業股份有限公司" };
  const store = { findEntityByIdentifier: () => security, findCompanyForSecurity: () => company,
    findEntitiesByExactName: name => name === "鴻海" ? [company] : [company, { id: "another-company" }],
    db: { prepare: () => ({ all: () => [{ alias: "鴻海" }, { alias: "台灣" }] }) } };
  const identity = buildTargetIdentityContext(store, { identifier: { authority: "TWSE", value: "2317" } });
  assert.ok(identity.names.includes("鴻海")); assert.ok(!identity.names.includes("台灣"));
  assert.equal(classifyTargetRelevance({ title: "鴻海8月營收創同期高" }, identity).status, "matched");
});

test("target retraction preserves another target and another evidence owner", () => {
  const target = { identifier: { namespace: "ticker", authority: "TWSE", scope: "TWSE", value: "2330" } };
  const legacy = { identifier: target.identifier, role: "mentioned", confidence: 1 };
  const otherTarget = { ...legacy, identifier: { ...legacy.identifier, value: "2317" } };
  const official = { ...legacy, provenance: { source_id: "official-source" } };
  const result = mergeDocumentMetadata({ entity_hints: [legacy, otherTarget, official], discovery_targets: ["TWSE:2330", "TWSE:2317"] },
    relevanceMetadata({ title: "台生材(6649)" }, target, { identifier: target.identifier, names: ["台積電"] }), "yahoo-tw-stock-news");
  assert.deepEqual(result.entity_hints, [otherTarget, official]);
  assert.deepEqual(result.discovery_targets, ["TWSE:2330", "TWSE:2317"]);
});

test("historical repair retracts false mentions atomically, preserves documents and is idempotent", () => {
  const store = openAtlasStore(":memory:");
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW); store.registerSourceTargets(registry.all, NOW);
  seedMaster(store, registry.get("twse-company-master"), "TWSE", ["2330"]);
  const source = registry.get("yahoo-tw-stock-news");
  const target = source.targets[0];
  const runId = store.beginSourceRun(source, NOW);
  const documents = ["台生材(6649) 營收公告", "測試公司 2330（2330）法說"].map((title, i) => createIntelDocument(source, {
    title, canonicalUrl: `https://tw.stock.yahoo.com/news/repair-${i}`, publishedAt: NOW,
    rawMetadata: { event_eligible: false, discovery_targets: ["TWSE:2330"],
      entity_hints: [{ role: "mentioned", confidence: 1, identifier: target.identifier }] }
  }, NOW));
  processSourceResult(store, runId, createSourceResult({ source, documents, startedAt: NOW, finishedAt: NOW }), NOW);
  store.db.prepare("UPDATE source_targets SET last_match_at = ? WHERE source_id = ?").run(NOW, source.id);
  try {
    const plan = planCompanyNewsRemediation(store);
    assert.equal(plan.changes.length, 2);
    const original = store.replaceDocumentEntityMentions;
    store.replaceDocumentEntityMentions = () => { throw new Error("injected failure"); };
    assert.throws(() => applyCompanyNewsRemediation(store, plan), /injected failure/);
    assert.deepEqual(planCompanyNewsRemediation(store), plan, "outer transaction rolls back metadata and resolution runs");
    store.replaceDocumentEntityMentions = original;
    assert.equal(store.db.prepare("SELECT count(*) n FROM ct_association").get().n,2);
    applyCompanyNewsRemediation(store, plan);
    assert.equal(store.db.prepare("SELECT count(*) n FROM ct_evidence").get().n,2);
    assert.equal(store.db.prepare("SELECT count(*) n FROM ct_association").get().n,4);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM documents").get().count, 2);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM document_entity_mentions WHERE document_id = ?").get(documents[0].id).count, 0);
    const positive = store.db.prepare("SELECT method, confidence FROM document_entity_mentions WHERE document_id = ?").get(documents[1].id);
    assert.equal(positive.method, "content_identity_match"); assert.equal(positive.confidence, 0.9);
    assert.equal(planCompanyNewsRemediation(store).changes.length, 0);
    assert.ok(store.listSourceTargets(source.id).every(target => target.last_match_at === null));
  } finally { store.close(); }
});

test("successful unrelated feed updates fetch success but never target match", async () => {
  const store = openAtlasStore(":memory:");
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW); store.registerSourceTargets(registry.all, NOW);
  seedMaster(store, registry.get("twse-company-master"), "TWSE", ["2330"]);
  const collector = createCollector({ store, registry, config, clock: () => new Date(NOW),
    http: { getText: async () => feedFetch("6649", "https://tw.stock.yahoo.com/news/unrelated") } });
  try {
    await collector.runSource("yahoo-tw-stock-news");
    const target = store.listSourceTargets("yahoo-tw-stock-news").find(target => target.identifier.value === "2330");
    assert.equal(target.last_success_at, NOW); assert.equal(target.last_match_at, null);
    const run = store.db.prepare("SELECT warnings_json FROM source_target_runs WHERE source_target_id = ?").get(target.id);
    assert.ok(JSON.parse(run.warnings_json).includes("NO_ENTITY_MATCH"));
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM document_entity_mentions").get().count, 0);
  } finally { store.close(); }
});

test("Yahoo company news is fail-closed until personal non-commercial use is explicit", () => {
  const blocked = buildSourceRegistry(loadConfig({ ATLAS_AUTO_COLLECT: "false" })).get("yahoo-tw-stock-news");
  assert.equal(blocked.enabled, false);
  assert.match(blocked.disabledReason, /Content usage context/);

  const enabled = buildSourceRegistry(loadConfig({
    ATLAS_AUTO_COLLECT: "false",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial"
  })).get("yahoo-tw-stock-news");
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.targets.length, 5);
});

test("Yahoo target adapter keeps publisher unknown, structured ticker lineage, and Event held", async () => {
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const source = buildSourceRegistry(config).get("yahoo-tw-stock-news");
  const target = source.targets[0];
  const result = await fetchYahooTwStockNewsTarget({
    source,
    target: { ...target, request_key: target.requestKey },
    identityContext: { identifier: target.identifier, names: ["測試公司 2330"] },
    config,
    now: () => NOW,
    http: { getText: async () => feedFetch("2330", "https://tw.stock.yahoo.com/news/fixture-2330") }
  });
  assert.equal(result.status, "success");
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0].publisher_key, "unknown");
  assert.equal(result.documents[0].raw_metadata.event_eligible, false);
  assert.equal(result.documents[0].raw_metadata.entity_hints[0].identifier.authority, "TWSE");
  assert.equal(result.documents[0].body_excerpt, null);
  assert.equal(result.documents[0].raw_metadata.attribution, "Yahoo股市");
  assert.deepEqual(result.documents[0].raw_metadata.rights, {
    usage_context: "personal_noncommercial",
    full_text_stored: false,
    attribution_required: true,
    advertising_allowed: false,
    source_link_required: true,
    requires_unmodified_display: true
  });
});

test("Company News API aggregates companies, exposes rights, and remains a read-only GET", async (t) => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-news-api-"));
  let requestCount = 0;
  const config = loadConfig({
    ATLAS_AUTO_COLLECT: "false",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    ATLAS_DB_PATH: join(root, "atlas.sqlite"),
    HOST: "127.0.0.1",
    PORT: "1"
  });
  config.port = 0;
  const registry = buildSourceRegistry(config);
  const runtime = createAtlasRuntime({
    config,
    registry,
    clock: () => new Date(NOW),
    http: {
      async getText(url) {
        requestCount += 1;
        const ticker = new URL(url).searchParams.get("s");
        return ["2330", "2317"].includes(ticker)
          ? feedFetch(ticker, "https://tw.stock.yahoo.com/news/shared-api-article")
          : { ...feedFetch(ticker, null), data: "<rss><channel></channel></rss>", rawPayload: "<rss><channel></channel></rss>" };
      },
      async getJson() { throw new Error("unexpected getJson"); }
    }
  });
  const address = await runtime.listen();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  });

  seedMaster(runtime.store, registry.get("twse-company-master"), "TWSE", ["2330", "2317", "2454", "3035", "1101"]);
  seedMaster(runtime.store, registry.get("tpex-company-master"), "TPEX", ["6488"]);
  const collection = await runtime.collector.runSource("yahoo-tw-stock-news");
  assert.equal(collection.status, "success");
  assert.equal(requestCount, 5);

  const countsBefore = runtime.store.getStats();
  const envelope = await json(`${baseUrl}/api/v1/company-news?market=TWSE&market=TPEX&limit=20`);
  const countsAfter = runtime.store.getStats();
  assert.equal(requestCount, 5, "GET must not invoke the provider client");
  assert.deepEqual(countsAfter, countsBefore, "GET must not mutate persisted Atlas counts");
  assert.equal(envelope.profile, "company_news_latest_v1");
  assert.equal(envelope.data.length, 1);
  assert.deepEqual(envelope.data[0].companies.map((company) => company.securities[0].ticker).sort(), ["2317", "2330"]);
  assert.equal(envelope.data[0].publisher, "Unknown publisher");
  assert.equal(envelope.data[0].publisher_key, "unknown");
  assert.equal(envelope.data[0].source_attribution, "Yahoo股市");
  assert.equal(envelope.data[0].rights.requires_unmodified_display, true);
  assert.equal(envelope.coverage.scope, "limited_targets");
  assert.equal(envelope.coverage.enabled_targets, 5);
  assert.equal(envelope.coverage.eligible_targets, 6);
  assert.equal(envelope.coverage.target_mode, "canary");
  assert.equal(envelope.freshness.status, "partial");
  assert.equal(envelope.coverage.recent_success_targets, 5);
  assert.equal(envelope.coverage.current_targets, 2);
  assert.equal(envelope.coverage.no_data_targets, 3);
  assert.equal(envelope.coverage.request_count, 5);
  const commaMarkets = await json(`${baseUrl}/api/v1/company-news?market=TWSE,TPEX&limit=1`);
  assert.equal(commaMarkets.profile, "company_news_latest_v1");

  const invalid = await fetch(`${baseUrl}/api/v1/company-news?market=UNSUPPORTED`);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, "invalid_market");

  // SQLite query_only rejects INSERT/UPDATE/DELETE, including unchanged row counts.
  runtime.store.db.exec("PRAGMA query_only = ON");
  const stock = await json(`${baseUrl}/api/v1/stocks/TWSE/2330/news?limit=1`);
  assert.equal(stock.profile, "company_news_stock_v1");
  assert.equal(stock.stock.security_id, "security:twse:2330");
  assert.equal(stock.data.length, 1);
  assert.deepEqual(stock.data[0].companies.map((company) => company.securities[0].ticker).sort(), ["2317", "2330"]);
  assert.equal(stock.data[0].event_eligible, false);
  assert.equal(stock.data[0].rights.requires_unmodified_display, true);
  assert.equal(stock.coverage.scope, "stock");
  assert.equal(stock.coverage.target_count, 1);
  assert.equal(stock.coverage.target_attempt_count, 1, "canary metrics use canonical target ID even before persisted links exist");
  assert.equal(stock.coverage.request_count, 1);
  const snapshot = await json(`${baseUrl}/api/v1/stocks/TWSE/2330`);
  assert.equal(snapshot.coverage.general_news.target_attempt_count, 1);
  assert.equal(snapshot.coverage.general_news.request_count, 1);
  assert.equal(snapshot.coverage.general_news.status, stock.freshness.status);
  const unrelated = await json(`${baseUrl}/api/v1/stocks/TWSE/2454/news`);
  assert.equal(unrelated.data.length, 0);
  const uncovered = await json(`${baseUrl}/api/v1/stocks/TWSE/1101/news`);
  assert.equal(uncovered.freshness.status, "missing");
  assert.equal(uncovered.coverage.target_count, 0);
  const tpex = await json(`${baseUrl}/api/v1/stocks/TPEX/6488/news`);
  assert.equal(tpex.stock.symbol, "6488");
  assert.equal(tpex.freshness.status, "missing");
  assert.equal(tpex.coverage.recent_success_targets, 1);
  assert.equal(tpex.coverage.current_targets, 0);
  for (const [path, status] of [["NYSE/2330/news", 400], ["TWSE/9999/news", 404], ["TWSE/2330/news?cursor=bad", 400]]) {
    assert.equal((await fetch(`${baseUrl}/api/v1/stocks/${path}`)).status, status);
  }
  const wrongCursor = Buffer.from(JSON.stringify({ kind: "company_news_stock_v1", exchange: "TWSE", symbol: "2317",
    company_id: stock.stock.company_id, security_id: stock.stock.security_id, time: NOW, id: stock.data[0].id })).toString("base64url");
  assert.equal((await fetch(`${baseUrl}/api/v1/stocks/TWSE/2330/news?cursor=${wrongCursor}`)).status, 400);
  const mcp = await fetch(`${baseUrl}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "atlas.company.news" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "atlas.company.news", arguments: { exchange: "TWSE", symbol: "2330", limit: 1 },
      _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "stock-news-test", version: "1.0.0" } }
    } })
  });
  assert.deepEqual((await mcp.json()).result.structuredContent, stock);
  const briefUrl = baseUrl + "/api/v1/company-intelligence?exchange=TWSE&symbol=2330&limit=1";
  const brief = await json(briefUrl);
  assert.equal(brief.coverage.news_examined, 1);
  assert.deepEqual(brief, JSON.parse(JSON.stringify(runtime.capabilities.companyIntelligence({
    exchange: "TWSE", symbol: "2330", limit: 1
  }))));
  assert.equal(requestCount, 5);
  runtime.store.db.exec("PRAGMA query_only = OFF");
  runtime.config.contentUsageContext = "unreviewed";
  const restricted = await json(briefUrl + "&personalContent=true");
  assert.equal(restricted.coverage.news_examined, 0);
  assert.equal(restricted.data.find(item => item.section === "news_groups").items.length, 0);
  assert.equal(requestCount, 5);
  assert.equal((await fetch(`${baseUrl}/api/v1/stocks/TWSE/2330/news`)).status, 403);
  runtime.config.contentUsageContext = "personal_noncommercial";
});

test("stock news keyset pagination preserves timestamp ties, fallback times and byte bounds", async (t) => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-stock-news-pages-"));
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_COLLECT_ON_START: "false",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", ATLAS_DB_PATH: join(root, "atlas.sqlite") });
  const registry = buildSourceRegistry(config);
  const runtime = createAtlasRuntime({ config, registry, clock: () => new Date(NOW),
    http: { getText: async () => { throw new Error("provider I/O forbidden"); } } });
  t.after(async () => { await runtime.close(); rmSync(root, { recursive: true, force: true }); });
  seedMaster(runtime.store, registry.get("twse-company-master"), "TWSE", ["2330", "2317"]);
  const source = registry.get("yahoo-tw-stock-news");
  for (let index = 0; index < 3; index += 1) {
    const target = source.targets.find((item) => item.identifier.value === "2330");
    const result = await fetchYahooTwStockNewsTarget({ source, target: { ...target, request_key: target.requestKey }, config,
      identityContext: { identifier: target.identifier, names: ["測試公司 2330"] },
      now: () => NOW, http: { getText: async () => feedFetch("2330", `https://tw.stock.yahoo.com/news/page-${index}`) } });
    const runId = runtime.store.beginSourceRun(source, NOW);
    processSourceResult(runtime.store, runId, result, NOW);
  }
  runtime.store.db.exec("UPDATE documents SET published_at = NULL, observed_at = NULL");
  runtime.store.db.exec("PRAGMA query_only = ON");
  const ids = [];
  let cursor;
  do {
    const page = runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2330", limit: 1, cursor });
    ids.push(...page.data.map((item) => item.id));
    cursor = page.pagination.next_cursor;
    if (cursor) assert.throws(() => runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2317", cursor }), /cursor/);
  } while (cursor && ids.length < 10);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  runtime.store.db.exec("PRAGMA query_only = OFF");
  runtime.store.db.prepare("UPDATE documents SET title = ?").run("原".repeat(100000));
  const first = runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2330", limit: 3 });
  assert.equal(first.data.length, 1);
  assert.equal(first.pagination.truncated_by_byte_budget, true);
  assert.ok(first.pagination.serialized_bytes <= first.pagination.byte_budget);
  const second = runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2330", limit: 3, cursor: first.pagination.next_cursor });
  assert.notEqual(first.data[0].id, second.data[0].id);
  runtime.store.db.prepare(`INSERT INTO entity_relations
    (id, from_entity_id, to_entity_id, relation_type, confidence, method, status, created_at, updated_at)
    VALUES ('ambiguous-fixture', ?, 'security:twse:2330', 'listed_as', 1, 'fixture', 'active', ?, ?)`)
    .run("company:tw:fixture-twse-2317", NOW, NOW);
  assert.throws(() => runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2330" }),
    (error) => error.status === 409 && error.code === "ambiguous_stock_identity");
});

test("bounded master target registry waits for complete inventories and links canonical owners", async (t) => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-news-targets-"));
  const config = loadConfig({
    ATLAS_AUTO_COLLECT: "false",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    ATLAS_COMPANY_NEWS_TARGET_MODE: "master_bounded",
    ATLAS_COMPANY_NEWS_MAX_ACTIVE_TARGETS: "7",
    ATLAS_DB_PATH: join(root, "atlas.sqlite")
  });
  const registry = buildSourceRegistry(config);
  const runtime = createAtlasRuntime({ config, registry, clock: () => new Date(NOW) });
  t.after(async () => {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  });

  seedMaster(runtime.store, registry.get("twse-company-master"), "TWSE", ["2330", "2317", "2454", "3035", "1101"]);
  assert.equal(runtime.targetRegistry.reconcile().status, "deferred");
  assert.equal(runtime.store.listSourceTargets("yahoo-tw-stock-news").length, 5);

  seedMaster(runtime.store, registry.get("tpex-company-master"), "TPEX", ["6488", "8069"]);
  const result = runtime.targetRegistry.reconcile();
  assert.equal(result.status, "reconciled");
  assert.equal(result.candidate_count, 7);
  assert.equal(result.enabled_count, 7);
  const targets = runtime.store.listSourceTargets("yahoo-tw-stock-news");
  assert.equal(targets.length, 7);
  assert.equal(targets.filter((target) => target.enabled).length, 7);
  assert.equal(targets.filter((target) => target.policy.target_origin === "definition").every((target) => target.entity_id && target.security_id), true);
  assert.equal(targets.filter((target) => target.policy.target_origin === "canonical_master").length, 2);
  assert.equal(runtime.targetRegistry.reconcile().generated_count, 2, "reconcile must be idempotent");
});

test("Yahoo malformed or non-Yahoo article links fail soft as failed feed items", async () => {
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const source = buildSourceRegistry(config).get("yahoo-tw-stock-news");
  const target = { ...source.targets[0], request_key: source.targets[0].requestKey };
  const data = `<rss><channel>
    <item><title>有效項目</title><link>https://tw.stock.yahoo.com/news/valid</link></item>
    <item><title>缺少連結</title></item>
    <item><title>不允許的 host</title><link>http://127.0.0.1/private</link></item>
  </channel></rss>`;
  const result = await fetchYahooTwStockNewsTarget({
    source,
    target,
    config,
    now: () => NOW,
    http: { getText: async () => ({ ...feedFetch("2330", null), data, rawPayload: data }) }
  });
  assert.equal(result.status, "partial");
  assert.equal(result.documents.length, 1);
  assert.equal(result.counts.failed_count, 2);
  assert.deepEqual(result.warnings, ["invalid_feed_items:2"]);
});

test("target collector isolates one 429 and persists observations per target", async () => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-news-collector-"));
  const store = openAtlasStore(join(root, "atlas.sqlite"));
  const config = loadConfig({
    ATLAS_AUTO_COLLECT: "false",
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    COLLECTOR_CONCURRENCY: "1"
  });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW);
  store.registerSourceTargets(registry.all, NOW);
  const http = {
    async getText(url) {
      const ticker = new URL(url).searchParams.get("s");
      if (ticker === "2454") {
        const error = new Error("HTTP 429 fixture");
        error.status = 429;
        throw error;
      }
      const article = ["2330", "2317"].includes(ticker)
        ? "https://tw.stock.yahoo.com/news/shared-article"
        : `https://tw.stock.yahoo.com/news/${ticker}`;
      return feedFetch(ticker, article);
    },
    async getJson() { throw new Error("unexpected getJson"); }
  };
  const clock = () => new Date(NOW);
  const collector = createCollector({ store, registry, http, config, clock, logger: { warn() {} } });
  try {
    const result = await collector.runSource("yahoo-tw-stock-news");
    assert.equal(result.status, "partial");
    const targetRuns = store.db.prepare("SELECT status, COUNT(*) count FROM source_target_runs GROUP BY status ORDER BY status").all().map((row) => ({ ...row }));
    assert.deepEqual(targetRuns, [{ status: "rate_limited", count: 1 }, { status: "success", count: 4 }]);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM documents WHERE source_id = 'yahoo-tw-stock-news'").get().count, 3);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM document_observations WHERE source_id = 'yahoo-tw-stock-news'").get().count, 4);
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM events").get().count, 0);
    const shared = store.db.prepare("SELECT raw_metadata_json FROM documents WHERE canonical_url = 'https://tw.stock.yahoo.com/news/shared-article'").get();
    assert.deepEqual(JSON.parse(shared.raw_metadata_json).discovery_targets.sort(), ["TWSE:2317", "TWSE:2330"]);
    const failedTarget = store.listSourceTargets("yahoo-tw-stock-news").find((target) => target.identifier.value === "2454");
    assert.equal(failedTarget.last_outcome, "rate_limited");
    assert.equal(failedTarget.consecutive_failures, 1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("successful empty target run records fetch success without fabricating current content", async () => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-news-empty-"));
  const store = openAtlasStore(join(root, "atlas.sqlite"));
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW);
  store.registerSourceTargets(registry.all, NOW);
  const collector = createCollector({
    store,
    registry,
    config,
    clock: () => new Date(NOW),
    logger: { warn() {} },
    http: {
      getText: async () => ({ ...feedFetch("empty", null), data: "<rss><channel></channel></rss>", rawPayload: "<rss><channel></channel></rss>" }),
      getJson: async () => { throw new Error("unexpected getJson"); }
    }
  });
  try {
    const result = await collector.runSource("yahoo-tw-stock-news");
    assert.equal(result.status, "success");
    const targets = store.listSourceTargets("yahoo-tw-stock-news");
    assert.equal(targets.every((target) => target.last_success_at === NOW), true);
    assert.equal(targets.every((target) => target.last_match_at === null), true);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("exact canonical URL dedupe preserves the first Document owner and both discovery observations", () => {
  const root = mkdtempSync(join(verificationRoot(), "atlas-company-news-cross-source-"));
  const store = openAtlasStore(join(root, "atlas.sqlite"));
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW);
  store.registerSourceTargets(registry.all, NOW);
  try {
    const canonicalUrl = "https://publisher.example.test/articles/canonical-1";
    const sources = [registry.get("yahoo-tw-stock-news"), registry.get("bbc-world-rss")];
    for (const [index, source] of sources.entries()) {
      const runId = store.beginSourceRun(source, NOW);
      const document = createIntelDocument(source, {
        externalId: `${source.id}:external`,
        canonicalUrl,
        title: "同一篇 canonical 公司新聞",
        summary: "fixture",
        publisher: index === 0 ? "Unknown publisher" : "Publisher",
        publisherKey: index === 0 ? "unknown" : "publisher",
        language: "zh-TW",
        domains: [{ domain: "finance", confidence: 1 }],
        rawMetadata: {
          event_eligible: false,
          source_target_id: index === 0 ? "yahoo-tw-stock-news:TWSE:2330" : null,
          discovery_provider: source.name,
          discovered_url: canonicalUrl
        }
      }, NOW);
      const result = createSourceResult({ source, documents: [document], startedAt: NOW, finishedAt: NOW });
      processSourceResult(store, runId, result, NOW);
    }
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM documents WHERE canonical_url = ?").get(canonicalUrl).count, 1);
    const document = store.db.prepare("SELECT source_id, publisher_key FROM documents WHERE canonical_url = ?").get(canonicalUrl);
    assert.equal(document.source_id, "yahoo-tw-stock-news");
    assert.equal(document.publisher_key, "unknown");
    assert.equal(store.db.prepare("SELECT COUNT(*) count FROM document_observations WHERE document_id = (SELECT id FROM documents WHERE canonical_url = ?)").get(canonicalUrl).count, 2);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("full-master activation reclaims overdue legacy dates while preserving cadence and issuer backoff", async t => {
  const config=loadConfig({ATLAS_AUTO_COLLECT:"false",ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial",
    ATLAS_COMPANY_NEWS_TARGET_MODE:"master_all",ATLAS_DB_PATH:":memory:"});
  const registry=buildSourceRegistry(config);
  const runtime=createAtlasRuntime({config,registry,clock:()=>new Date(NOW),store:openAtlasStore(":memory:"),endpointStatePath:null});
  t.after(()=>runtime.close());
  seedMaster(runtime.store,registry.get("twse-company-master"),"TWSE",["1101","1102","1103"]);
  seedMaster(runtime.store,registry.get("tpex-company-master"),"TPEX",["8069"]);
  runtime.targetRegistry.reconcile();
  const future="2026-09-07T09:00:00.000Z",old="2026-08-01T10:00:00.000Z";
  const shift=runtime.store.db.prepare("UPDATE source_targets SET next_due_at=?,last_attempt_at=?,backoff_until=? WHERE identifier_value=?");
  shift.run(future,old,null,"1101");
  shift.run(future,NOW,null,"1102");
  shift.run(future,old,future,"1103");
  runtime.targetRegistry.reconcile();
  const due=runtime.store.db.prepare("SELECT next_due_at FROM source_targets WHERE identifier_value=?");
  assert.equal(due.get("1101").next_due_at,NOW);
  assert.equal(due.get("1102").next_due_at,future);
  assert.equal(due.get("1103").next_due_at,future);
});

for (const maxActive of [25, 50, 100]) test(`bounded ${maxActive}-target offline batch preserves priority, rotation, request cap and coverage`, async t => {
  let time = NOW;
  let requests = 0, active = 0, peak = 0;
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    ATLAS_COMPANY_NEWS_TARGET_MODE: "master_bounded", ATLAS_COMPANY_NEWS_MAX_ACTIVE_TARGETS: String(maxActive),
    ATLAS_COMPANY_NEWS_PRIORITY_TARGETS: "TWSE:2303,TWSE:9999", ATLAS_DB_PATH: ":memory:" });
  const runtime = createAtlasRuntime({ config, store: openAtlasStore(":memory:"), clock: () => new Date(time), http: {
    async getText(url) {
      requests++; active++; peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      const ticker = new URL(url).searchParams.get("s");
      if (ticker === "2454") { const error = new Error("bounded 429"); error.status = 429; throw error; }
      if (ticker === "2317") return { ...feedFetch(ticker, null), status: 304 };
      if (ticker === "3035") return feedFetch("unrelated", "https://tw.stock.yahoo.com/news/unrelated-batch");
      return feedFetch(ticker, `https://tw.stock.yahoo.com/news/batch-${ticker}`);
    }
  } });
  t.after(() => runtime.close());
  seedMaster(runtime.store, runtime.registry.get("twse-company-master"), "TWSE", ["2330", "2317", "2454", "3035", "2303", ...Array.from({ length: 120 }, (_, i) => String(4000 + i))]);
  seedMaster(runtime.store, runtime.registry.get("tpex-company-master"), "TPEX", ["6488"]);
  const initial = runtime.targetRegistry.reconcile();
  assert.equal(initial.enabled_count, maxActive);
  assert.deepEqual(initial.priority_targets, ["yahoo-tw-stock-news:TWSE:2303"]);
  assert.deepEqual(initial.unselected_priority_targets, ["yahoo-tw-stock-news:TWSE:9999"]);
  const enabled = () => runtime.store.listSourceTargets("yahoo-tw-stock-news").filter(target => target.enabled).map(target => target.id);
  const first = enabled();
  assert.deepEqual((runtime.targetRegistry.reconcile(), enabled()), first, "same-day selection is stable");
  for (let batch = 0; batch < Math.ceil(maxActive / 5); batch++) {
    const before = requests;
    await runtime.collector.runSource("yahoo-tw-stock-news");
    assert.ok(requests - before <= 5);
  }
  assert.equal(requests, maxActive);
  assert.equal(peak, 1);
  assert.equal(runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2303" }).data.length, 1);
  let prepares = 0;
  const original = runtime.store.db.prepare.bind(runtime.store.db);
  runtime.store.db.prepare = (...args) => { prepares++; return original(...args); };
  const started = performance.now();
  const coverage = runtime.store.getCompanyNewsCoverage(["TWSE", "TPEX"], time);
  const duration = performance.now() - started;
  runtime.store.db.prepare = original;
  assert.ok(prepares <= 8, `coverage uses ${prepares} SQL preparations, independent of target count`);
  assert.equal(coverage.coverage.registered_targets, 126);
  assert.equal(coverage.coverage.enabled_targets, maxActive);
  assert.equal(coverage.coverage.current_targets, maxActive - 3);
  assert.equal(coverage.coverage.recent_success_targets, maxActive - 1);
  assert.equal(coverage.coverage.no_data_targets, 1);
  assert.equal(coverage.coverage.failed_targets, 1);
  assert.equal(coverage.coverage.request_count, requests);
  const feedStates = new Map(coverage.coverage.target_coverage.map(target => [target.query_scope, target]));
  assert.equal(feedStates.get("TWSE:2317").last_feed_status, "not_modified");
  assert.equal(feedStates.get("TWSE:3035").last_feed_status, "unrelated");
  assert.equal(feedStates.get("TWSE:2454").status, "failed");
  const exact = runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol: "2303" });
  const snapshot = runtime.capabilities.companySnapshot({ exchange: "TWSE", symbol: "2303" });
  assert.equal(snapshot.coverage.general_news.status, exact.freshness.status);
  assert.equal(snapshot.coverage.general_news.current_targets, exact.coverage.current_targets);
  for (const symbol of ["2317", "2454", "3035"]) {
    const news = runtime.capabilities.companyNewsStock({ exchange: "TWSE", symbol });
    const company = runtime.capabilities.companySnapshot({ exchange: "TWSE", symbol });
    assert.equal(company.coverage.general_news.status, news.freshness.status);
    assert.equal(company.coverage.general_news.recent_success_targets, news.coverage.recent_success_targets);
  }
  time = "2026-09-07T10:00:00.000Z";
  // The existing collector path reconciles a new UTC day without a second scheduler.
  await runtime.collector.runSource("yahoo-tw-stock-news");
  assert.notDeepEqual(enabled(), first);
  for (const id of ["TWSE:2330", "TWSE:2317", "TWSE:2454", "TWSE:3035", "TPEX:6488", "TWSE:2303"]) assert.ok(enabled().includes(`yahoo-tw-stock-news:${id}`));
  t.diagnostic(JSON.stringify({ maxActive, requests_before_rotation: maxActive, peak_concurrency: peak, coverage_sql_prepares: prepares, coverage_ms: Number(duration.toFixed(2)) }));
});

test("priority config rejects malformed scope and keeps canary mode opt-in", () => {
  assert.deepEqual(loadConfig({ ATLAS_COMPANY_NEWS_PRIORITY_TARGETS: "twse:2303,TWSE:2303" }).companyNewsTargets.priorityTargets, ["TWSE:2303"]);
  assert.throws(() => loadConfig({ ATLAS_COMPANY_NEWS_PRIORITY_TARGETS: "2303" }), /PRIORITY_TARGETS/);
  assert.equal(loadConfig({}).companyNewsTargets.mode, "canary");
});

function feedFetch(ticker, link) {
  const item = link ? `<item><title>測試公司 ${ticker}(${ticker}) 公司新聞</title><link>${link}</link><pubDate>Sun, 06 Sep 2026 18:00:00 +0800</pubDate><description>僅保存 RSS 摘要。</description></item>` : "";
  const data = `<rss version="2.0"><channel>${item}</channel></rss>`;
  return {
    url: `https://tw.stock.yahoo.com/rss?s=${ticker}`,
    status: 200,
    contentType: "application/rss+xml",
    etag: null,
    lastModified: null,
    rawPayload: data,
    payloadTruncated: false,
    data
  };
}

test("general headlines require issuer context for short names and reject sponsors and ticker conflicts", () => {
  const rows = ["鴻海","華碩","統一","福邦證","廣達","緯創","緯穎","英業達","長榮","長榮航"].map((alias, i) =>
    ({ alias, scope: "TWSE", issuer: "issuer", symbol: String(2000 + i) }));
  rows.push({ alias: "海灣", scope: "TWSE", issuer: "issuer", symbol: "2010" });
  const match = buildPublisherMatcher({ db: { prepare: () => ({ all: () => rows }) },
    resolveStockNewsIdentity: () => ({ stock: { company_id: "issuer" } }) }, "cna-world");
  for (const title of ["鴻海首次參展CES", "施崇棠：華碩主動暫停出貨", "焦點股》華碩：AI伺服器訂單"]) {
    assert.equal(match(title)[0].provenance.source_id, "cna-world");
  }
  for (const title of ["統一發票開獎", "張先生拿到2000元", "其他公司受邀參加福邦證券舉辦之法說會", "華碩（2000）出貨"]) {
    assert.deepEqual(match(title), []);
  }
  assert.deepEqual(match("廣達、緯創、緯穎及英業達同步擴產").map(h => h.matched_text), ["廣達","緯創","緯穎","英業達"]);
  assert.deepEqual(match("長榮航營收創高").map(h => h.matched_text), ["長榮航"]);
  assert.deepEqual(match("集保結算所攜手海灣繪本館發表新書"), []);
  assert.equal(match("海灣公布股利").length, 1);
  assert.equal(match("海灣股東會通過配息").length, 1);
});

test("first 304 after master availability links archived titles without changing observation times or event eligibility", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
  const registry = buildSourceRegistry(config);
  store.registerSources(registry.all, NOW);
  const source = registry.get("cna-local");
  const xml = "<rss><channel><item><title>鴻海首次參展CES</title><link>https://www.cna.com.tw/news/aloc/202609060001.aspx</link>" +
    "<pubDate>Sun, 06 Sep 2026 09:00:00 GMT</pubDate></item></channel></rss>";
  let requests = 0;
  const http = { async getText(url) {
    return requests++ ? { url, status: 304, data: null, rawPayload: "" } : { url, status: 200, data: xml, rawPayload: xml, etag: "v1" };
  } };
  const collector = createCollector({ store, registry, config, http, clock: () => new Date(Date.parse(NOW) + requests * 60000) });
  assert.equal((await collector.runSource(source.id)).status, "success");
  const original = () => store.db.prepare("SELECT id, source_run_id, raw_fetch_id, fetched_at, last_seen_at, published_at FROM documents").get();
  const before = original();
  assert.ok(before);
  seedMaster(store, registry.get("twse-company-master"), "TWSE", ["2317"], { 2317: ["鴻海"] });
  assert.equal((await collector.runSource(source.id)).http_status, 304);
  assert.deepEqual(original(), before);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM document_observations").get().n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM events").get().n, 0);
  assert.equal(store.db.prepare("SELECT method FROM document_entity_mentions").get()?.method, "content_identity_match");
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM story_entity_links").get().n, 1);
  assert.equal(store.listDocuments({streamSources: [source.id]}).items[0].companies[0].securities[0].ticker, "2317");
  assert.deepEqual(store.listDocuments({streamSources: []}).items, []);
  assert.equal(store.listDocuments().items[0].companies, undefined);
});

test("section and ticker feeds keep one Yahoo document and independently retract their evidence", t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const registry = buildSourceRegistry(loadConfig({ ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" }));
  store.registerSources(registry.all, NOW);
  const id = { namespace: "ticker", authority: "TWSE", scope: "TWSE", value: "2330" };
  const title = "台積電法說會";
  function ingest(sourceId, evidence) {
    const source = registry.get(sourceId);
    const runId = store.beginSourceRun(source, NOW);
    const doc = createIntelDocument(source, { title, canonicalUrl: "https://tw.stock.yahoo.com/news/example",
      rawMetadata: { discovery_provider: "Yahoo Taiwan Stock", event_eligible: false, ...evidence } }, NOW);
    processSourceResult(store, runId, createSourceResult({ source, documents: [doc], startedAt: NOW, finishedAt: NOW }), NOW);
  }
  const section = "yahoo-tw-market";
  ingest(section, {entity_hints: [{identifier:id, provenance:{source_id:section,validator:"publisher-title-v2"}}]});
  const target = {identifier:id};
  ingest("yahoo-tw-stock-news", relevanceMetadata({title}, target, {identifier:id, names:["台積電"]}));
  const metadata = () => JSON.parse(store.db.prepare("SELECT raw_metadata_json FROM documents").get().raw_metadata_json);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM documents").get().n, 1);
  assert.equal(store.db.prepare("SELECT COUNT(DISTINCT source_id) n FROM document_observations").get().n, 2);
  assert.equal(metadata().entity_hints.length, 2);
  ingest(section, {entity_hints:[]});
  assert.equal(metadata().entity_hints[0].provenance.target_scope, "TWSE:2330");
  ingest("yahoo-tw-stock-news", relevanceMetadata({title}, target, null));
  assert.deepEqual(metadata().entity_hints, []);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM ct_evidence").get().n,1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM ct_input").get().n,1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM ct_input WHERE state='pending'").get().n,0);
  assert.equal(store.db.prepare("SELECT source_id FROM ct_association ORDER BY seq DESC").get().source_id,"yahoo-tw-stock-news");
});

function seedMaster(store, source, market, tickers, aliases = {}) {
  const masterItems = tickers.map((ticker) => {
    const companyId = `company:tw:fixture-${market.toLowerCase()}-${ticker}`;
    const securityId = `security:${market.toLowerCase()}:${ticker}`;
    return {
      key: `${market}:${ticker}`,
      entities: [
        {
          id: companyId,
          entity_type: "company",
          canonical_name: `測試公司 ${ticker}`,
          country_code: "TW",
          master_authority: "official",
          aliases: aliases[ticker] || [],
          identifiers: [{ namespace: "business_registration", authority: "Taiwan MOEA", scope: "TW", value: `${market}${ticker}` }]
        },
        {
          id: securityId,
          entity_type: "security",
          canonical_name: `測試證券 ${ticker}`,
          country_code: "TW",
          master_authority: "official",
          aliases: [ticker],
          identifiers: [{ namespace: "ticker", authority: market, scope: market, value: ticker }]
        }
      ],
      relations: [{ from_entity_id: companyId, to_entity_id: securityId, relation_type: "listed_as", status: "active" }]
    };
  });
  const runId = store.beginSourceRun(source, NOW);
  const result = createSourceResult({
    source,
    masterItems,
    startedAt: NOW,
    finishedAt: NOW,
    counts: { upstream_item_count: masterItems.length, processed_item_count: masterItems.length },
    completeness: { status: "complete", snapshot_complete: true }
  });
  const persisted = processSourceResult(store, runId, result, NOW);
  store.finishSourceRun(runId, {
    finishedAt: NOW,
    status: persisted.status,
    itemCount: persisted.itemCount,
    processedItemCount: persisted.processedItemCount,
    failedCount: persisted.failedItemCount,
    documentCount: 0,
    entityCount: persisted.entityCount,
    relationCount: persisted.relationCount,
    insertedCount: 0,
    updatedCount: 0,
    warnings: persisted.warnings
  });
}

async function json(url) {
  const response = await fetch(url);
  if (!response.ok) assert.fail(`HTTP ${response.status}: ${await response.text()}`);
  return response.json();
}

test("T04 startup publisher reassessment changes only the association",async t=>{
  const store=openAtlasStore(":memory:");
  t.after(()=>store.close());
  const registry=buildSourceRegistry(loadConfig({ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial"}));
  store.registerSources(registry.all,NOW);
  seedMaster(store,registry.get("twse-company-master"),"TWSE",["2330"]);
  const source=registry.get("yahoo-tw-market");
  const run=store.beginSourceRun(source,NOW);
  const doc=createIntelDocument(source,{title:"測試公司 2330",canonicalUrl:"https://example.test/startup",
    rawMetadata:{event_eligible:false,discovery_provider:"Yahoo Taiwan Stock"}},NOW);
  processSourceResult(store,run,createSourceResult({source,documents:[doc],startedAt:NOW,finishedAt:NOW}),NOW);
  const match=()=>[{identifier:{namespace:"ticker",authority:"TWSE",scope:"TWSE",value:"2330"},
    provenance:{source_id:source.id,validator:"publisher-title-v2"}}];
  await refreshPublisherLinks(store,source.id,match,NOW);
  await refreshPublisherLinks(store,source.id,match,NOW);
  assert.equal(store.db.prepare("SELECT count(*) n FROM ct_evidence").get().n,1);
  assert.equal(store.db.prepare("SELECT count(*) n FROM ct_association").get().n,2);
  assert.match(store.db.prepare("SELECT links_json FROM ct_association ORDER BY seq DESC").get().links_json,/2330/);
});
