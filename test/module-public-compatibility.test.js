import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { ApiError, publicApiError } from "../src/atlasApi.js";
import { CapabilityError, CONSUMER_CONTRACT_VERSION } from "../src/atlasCapabilities.js";
import * as consumer from "../src/contracts/consumer.js";
import { buildSourceRegistry, publicSourceDefinition } from "../src/atlasSourceRegistry.js";
import * as definition from "../src/sources/definition.js";
import { statisticsDates } from "../src/macro/statisticsDates.js";
import { statisticsDates as adapterDates } from "../src/macro/sources/taiwan.js";
import { issuerSourceForListing, usIssuerNews } from "../src/sources/finance/usIssuerNews.js";
import { SEC_HISTORY, US_NEWS } from "../src/sources/finance/usStockTargets.js";
import * as identity from "../src/sources/finance/usIssuerIdentity.js";
import * as company from "../src/entities/companyIntelligence.js";
import * as reports from "../src/entities/equityReports.js";
import * as previousCompany from "../src/sources/finance/companyIntelligence.js";
import * as previousReports from "../src/sources/finance/equityReports.js";

test("公司情報與財報投影保留舊入口，SEC 採集只留在來源端", () => {
  assert.deepEqual(Object.keys(previousCompany), Object.keys(company));
  for (const key of Object.keys(company)) assert.equal(previousCompany[key], company[key]);
  assert.equal(previousReports.secReport, reports.secReport);
  assert.equal(previousReports.taiwanReport, reports.taiwanReport);
  assert.equal(typeof previousReports.loadSecConcepts, "function");
  assert.equal("loadSecConcepts" in reports, false);
});

test("既有 API 和能力入口保留同一錯誤類別、公開錯誤欄位與版本", () => {
  assert.equal(ApiError, consumer.ApiError);
  assert.equal(CapabilityError, consumer.CapabilityError);
  assert.equal(CONSUMER_CONTRACT_VERSION, consumer.CONSUMER_CONTRACT_VERSION);
  assert.equal(CONSUMER_CONTRACT_VERSION, "1.2");
  for (const Type of [consumer.ApiError, consumer.CapabilityError]) {
    const error = new Type(400, "invalid_query", "Invalid query");
    assert.equal(error.name, Type.name);
    assert.deepEqual(publicApiError(error), { status: 400, code: "invalid_query", message: "Invalid query" });
  }
  assert.deepEqual(publicApiError(new Error("internal details")), {
    status: 500, code: "internal_error", message: "Internal server error"
  });
});

test("來源登錄和儲存共用公開欄位與覆蓋範圍規則", () => {
  assert.equal(publicSourceDefinition, definition.publicSourceDefinition);
  const projected = publicSourceDefinition({
    id: "fixture", documentType: "news", cadenceMs: 300000, run() {}, requiredConfig: ["provider"]
  });
  assert.equal(projected.id, "fixture");
  assert.equal(projected.cadence_ms, 300000);
  assert.equal(projected.catchup_mode, "latest_only");
  assert.deepEqual(projected.coverage, {
    capabilities: ["documents.news"], markets: [], guarantee: "best_effort", recoverability: "latest_only", notes: null
  });
  assert.equal("run" in projected, false);
  assert.equal("requiredConfig" in projected, false);
  assert.deepEqual(definition.normalizeCoverage({
    coverage: { capabilities: ["company.news", "company.news"], markets: ["NYSE", "NYSE"] },
    catchupMode: "window"
  }), {
    capabilities: ["company.news"], markets: ["NYSE"], guarantee: "best_effort", recoverability: "window", notes: null
  });
});

test("主計總處新稿和歷史資料以同一規則辨識張貼日期與修改日期", () => {
  assert.equal(adapterDates, statisticsDates);
  const metadata = '<meta name="DC.Date" content="2026-10-13">';
  assert.deepEqual(statisticsDates(metadata + "<span>張貼日期：115-9-8</span>"), {
    date: "2026-09-08", metadata: "2026-10-13", hasPostingDate: true
  });
  assert.deepEqual(statisticsDates(metadata), { date: "2026-10-13", metadata: "2026-10-13", hasPostingDate: false });
  assert.throws(() => statisticsDates(metadata + "<span>張貼日期：未知</span>"), /Invalid DGBAS posting date/);
});

test("美股登錄與覆蓋範圍共用來源識別，維持交易所比對、採集週期及啟用條件", () => {
  assert.equal(issuerSourceForListing, identity.issuerSourceForListing);
  assert.equal(SEC_HISTORY, identity.SEC_HISTORY);
  assert.equal(US_NEWS, identity.US_NEWS);
  assert.equal(issuerSourceForListing("NASDAQ", "AAPL"), "apple-newsroom");
  assert.equal(issuerSourceForListing("NASDAQ", "NVDA"), "nvidia-newsroom");
  assert.equal(issuerSourceForListing("NYSE", "AAPL"), null);
  assert.equal(issuerSourceForListing("TWSE", "2454"), null);
  assert.deepEqual(usIssuerNews.map(source => source.id), identity.usIssuers.map(issuer => issuer.id));
  const registry = buildSourceRegistry(loadConfig({ ATLAS_US_STOCK_TARGETS: "NASDAQ:AAPL" }));
  const sources = [SEC_HISTORY, US_NEWS].map(id => publicSourceDefinition(registry.get(id)));
  assert.deepEqual(sources.map(s => [s.id, s.cadence_ms, s.catchup_mode, s.enabled]), [
    ["sec-issuer-submissions", 300000, "provider_history", false],
    ["yahoo-us-stock-news", 300000, "latest_only", false]
  ]);
});
