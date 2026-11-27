import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  appendUniqueEvents,
  buildCompanyNewsPath,
  buildDomainEventsPath,
  domainAvailability,
  selectDomain
} from "../public/domainPageModel.js";
import { VERIFICATION_LABELS, verificationLabel } from "../public/verificationLabels.js";

const registry = [
  { id: "politics", label_zh_hant: "政治", active: true },
  { id: "technology", label_zh_hant: "科技發展", active: true },
  { id: "archived", label_zh_hant: "封存", active: false }
];

test("verification labels 精確覆蓋 backend canonical states", () => {
  assert.deepEqual(Object.keys(VERIFICATION_LABELS), [
    "unverified",
    "single_source",
    "multi_source",
    "primary_source_confirmed",
    "official_confirmed",
    "disputed",
    "corrected",
    "retracted"
  ]);
  assert.equal(verificationLabel("multi_source"), "多來源交叉確認");
  assert.equal(verificationLabel("primary_source_confirmed"), "第一手來源確認");
  assert.equal(verificationLabel("corrected"), "已更正");
  assert.equal(verificationLabel("retracted"), "已撤回");
});

test("verification labels 對未知或缺漏值 fail closed", () => {
  assert.equal(verificationLabel("source_reported"), "驗證狀態未知");
  assert.equal(verificationLabel("future_state"), "驗證狀態未知");
  assert.equal(verificationLabel(null), "驗證狀態未知");
});

test("domain page 只接受 backend registry 中啟用的 canonical domain", () => {
  assert.equal(selectDomain("?domain=politics", registry)?.label_zh_hant, "政治");
  assert.equal(selectDomain("?domain=archived", registry), null);
  assert.equal(selectDomain("?domain=infrastructure", registry), null);
  assert.equal(selectDomain("", registry), null);
});

test("domain event query 使用 bounded v1 cursor", () => {
  const path = buildDomainEventsPath("technology", { cursor: "next page", limit: 999 });
  const url = new URL(path, "http://atlas.test");
  assert.equal(url.pathname, "/api/v1/events");
  assert.equal(url.searchParams.get("domain"), "technology");
  assert.equal(url.searchParams.get("cursor"), "next page");
  assert.equal(url.searchParams.get("limit"), "200");
  assert.throws(() => buildDomainEventsPath("not valid"), /canonical domain id/);
});

test("company news query 使用固定台灣市場與 bounded limit", () => {
  const path = buildCompanyNewsPath({ markets: ["TPEX", "TWSE", "TWSE", "NYSE"], cursor: "next page", limit: 999 });
  const url = new URL(path, "http://atlas.test");
  assert.equal(url.pathname, "/api/v1/company-news");
  assert.deepEqual(url.searchParams.getAll("market"), ["TPEX", "TWSE"]);
  assert.equal(url.searchParams.get("cursor"), "next page");
  assert.equal(url.searchParams.get("limit"), "50");
  assert.throws(() => buildCompanyNewsPath({ markets: ["NYSE"] }), /supported company news market/);
});

test("domain pagination 會去重並遵守 client cap", () => {
  const current = [{ id: "event-1" }, { id: "event-2" }];
  const incoming = [{ id: "event-2" }, { id: "event-3" }, { title: "missing id" }];
  assert.deepEqual(appendUniqueEvents(current, incoming, 3).map((event) => event.id), ["event-1", "event-2", "event-3"]);
});

test("partial coverage 優先成為 domain outward state", () => {
  const result = domainAvailability({
    data: {
      freshness: { status: "stale", data_as_of: "2026-08-30T00:00:00.000Z" },
      coverage: { status: "partial", successful_sources: 2, expected_sources: 3 },
      warnings: [{ code: "SOURCE_FAILED" }]
    }
  });
  assert.equal(result.state, "partial");
  assert.equal(result.freshness.status, "stale");
  assert.equal(result.warnings.length, 1);
});

test("首頁摘要與共用 domain 子頁使用分層導覽", () => {
  const index = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const newsroom = readFileSync(new URL("../public/newsroom.js", import.meta.url), "utf8");
  const newsroomCss = readFileSync(new URL("../public/newsroom.css", import.meta.url), "utf8");
  const domainHtml = readFileSync(new URL("../public/domain.html", import.meta.url), "utf8");
  const domainClient = readFileSync(new URL("../public/domain.js", import.meta.url), "utf8");

  assert.match(index, /id="domain-overview"/);
  assert.match(index, /\/domain\.html\?domain=politics/);
  assert.doesNotMatch(index, /class="domain-grid"|data-domain-list=/);
  assert.match(newsroom, /slice\(0, 6\)/);
  assert.match(newsroom, /\/api\/v1\/domains/);
  assert.match(newsroom, /limit=2/);

  assert.match(domainHtml, /src="\/domain\.js"/);
  assert.match(domainHtml, /id="domain-load-more"/);
  assert.match(domainHtml, /id="company-news-section"/);
  assert.match(domainHtml, /COMPANY NEWS \/ BEST EFFORT/);
  assert.match(domainClient, /buildDomainEventsPath/);
  assert.match(domainClient, /buildCompanyNewsPath/);
  assert.match(domainClient, /source_attribution/);
  assert.match(newsroom, /import \{ verificationLabel \} from "\.\/verificationLabels\.js"/);
  assert.match(domainClient, /import \{ verificationLabel \} from "\.\/verificationLabels\.js"/);
  assert.doesNotMatch(newsroom, /const VERIFICATION_LABELS/);
  assert.doesNotMatch(domainClient, /const VERIFICATION_LABELS/);
  assert.match(domainClient, /\/api\/v1\/freshness\?domain=/);
  assert.match(domainClient, /\/api\/v1\/sources\?domain=/);
  assert.doesNotMatch(domainClient, /\/api\/dashboard|COUNTRY_HINTS|fetch\([^)]*https?:/);
  assert.match(newsroomCss, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(newsroomCss, /\.domain-warning p\s*\{[^}]*overflow-wrap:\s*anywhere/s);
});
