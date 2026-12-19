import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import * as presentation from "../public/newsroomPresentationModel.js";
import * as query from "../public/newsroomQueryModel.js";
import * as stocks from "../public/stocksPageModel.js";
import * as domainModel from "../public/domainPageModel.js";
import * as newsroomTime from "../public/newsroomTime.js";
import * as macroModel from "../public/macroModel.js";

// Execute the real page controllers with delayed HTTP responses and a small DOM
// surface. Browser acceptance separately verifies native DOM/layout behavior.
function controller(file, search) {
  const nodes = new Map();
  const node = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, { innerHTML: "", textContent: "", hidden: false, dataset: {},
      attributes: {}, classList: { toggle() {} }, listeners: {}, addEventListener(name, callback) { this.listeners[name] = callback; }, querySelectorAll() { return []; },
      showModal() { this.open = true; }, close() { this.open = false; },
      querySelector(child) { return node(`${selector} ${child}`); }, insertAdjacentHTML(_position, html) { this.innerHTML += html; },
      replaceChildren() { this.innerHTML = ""; },
      setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; } });
    return nodes.get(selector);
  };
  const pending = [];
  const listeners = {};
  const location = { search, pathname: "/", hash: "", href: `http://atlas.test/${search}`, origin: "http://atlas.test" };
  const history = [];
  const navigate = path => { const url = new URL(path, location.href); Object.assign(location, { href: url.href, search: url.search, pathname: url.pathname, hash: url.hash }); };
  location.assign = navigate;
  if (file === "macro.js") node("#group").value = "cpi";
  const context = vm.createContext({ ...presentation, ...query, ...stocks, ...newsroomTime, ...domainModel, ...macroModel,
    e: macroModel.escapeHtml, preserveNavigation() {}, verificationLabel: (value) => value, renderVisual: () => "",
    collapseFailedVisual() {}, markVisualLoaded() {}, URL, URLSearchParams, Intl, console, AbortSignal, AbortController,
    document: { getElementById: id => node(`#${id}`), querySelector: node, querySelectorAll: () => [], addEventListener() {}, body: { dataset: {} } },
    window: { location,
      history: { replaceState(_a, _b, path) { navigate(path); }, pushState(_a, _b, path) { history.push(path); navigate(path); } }, addEventListener(name, callback) { listeners[name] = callback; }, setTimeout },
    fetch(path, options) { return new Promise((resolve) => pending.push({ path, signal: options?.signal, resolve })); }
  });
  const laneCode = readFileSync(new URL("../public/companyLane.js", import.meta.url), "utf8").replace(/^import .*;\s*$/gm, "").replace(/^export /gm, "");
  vm.runInContext(`(() => { ${laneCode}\n globalThis.mountDocumentLane = mountDocumentLane; })()`, context);
  const code = readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8").replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, "");
  vm.runInContext(code, context);
  return { context, node, pending, listeners, location, history, run: (code) => vm.runInContext(code, context) };
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
function answer(request, data, status = 200) {
  request.resolve({ ok: status === 200, status, statusText: status === 200 ? "OK" : "Unavailable", json: async () => data });
}
const stockNews = (data, next = null, status = "current") => ({ profile: "company_news_stock_v1", stock: { exchange: "TWSE", symbol: "2330" }, data, coverage: { status }, pagination: { next_cursor: next } });

test("本機首頁先顯示已到的頭條與報導，不必等領域與其他請求", async () => {
  const app = controller("newsroom.js", "?presentation=taiwan_focus");
  scopedAnswer(app.pending.find(r => r.path.includes("/brief")), {
    highlights: [{ id: "early", title: "第一則已經到了", primary_domain: "finance" }],
  });
  scopedAnswer(app.pending.find(r => r.path.includes("/stories")));
  await flush();
  assert.match(app.node("#lead-story").innerHTML, /第一則已經到了/);
  assert.equal(app.node("#latest-stories").attributes["aria-busy"], "false");
  assert.equal(app.node("#domain-overview").attributes["aria-busy"], "true");
  const old = app.pending.splice(0);
  void app.run('refreshBrief("japan_focus")');
  for (const r of old) assert.equal(r.signal.aborted, true);
  assert.doesNotMatch(app.node("#lead-story").innerHTML, /第一則已經到了/);
});

test("本機搜尋改詞與關閉都中止舊搜尋，逾時保留明確狀態", async () => {
  const app = controller("newsroom.js", "");
  app.pending.length = 0;
  function start(query) {
    app.node("#newsroom-search-input").value = query;
    void app.node("#search-form").listeners.submit({ preventDefault() {} });
    return app.pending.splice(0);
  }
  const old = start("舊關鍵字");
  const next = start("新關鍵字");
  assert.equal(old.length, 2);
  assert.ok(old.every(r => r.signal.aborted));
  answer(next[0], {}, 504);
  answer(next[1], {data:[]});
  await flush();
  const results = app.node("#search-results");
  assert.match(results.innerHTML, /情報搜尋逾時/);
  assert.doesNotMatch(results.innerHTML, /找不到|其他結果/);
  assert.equal(results.attributes["aria-busy"], "false");
  for (const r of old) answer(r, {data:[]});
  await flush();
  assert.match(results.innerHTML, /情報搜尋逾時/);
  const closing = start("再查一次");
  app.node("#search-dialog").listeners.close();
  assert.ok(closing.every(r => r.signal.aborted));
  assert.equal(results.innerHTML, "");
  assert.equal(results.attributes["aria-busy"], "false");
});

test("Home discards delayed old-region success and clears failed new-region panels", async () => {
  const app = controller("newsroom.js", "?presentation=taiwan_focus");
  const old = app.pending.splice(0);
  void app.run('refreshBrief("japan_focus")');
  assert.equal(app.node("#latest-stories").attributes["aria-busy"], "true");
  const current = app.pending.splice(0);
  for (const request of current) {
    if (request.path.includes("/stories")) answer(request, {}, 503);
    else if (request.path.includes("/domains")) answer(request, { data: [{ id: "finance", active: true }] });
    else answer(request, { data: request.path.includes("/brief") ? { highlights: [] } : [], query: { presentation: "japan_focus" } });
  }
  await flush();
  for (const request of app.pending.splice(0)) answer(request, {}, 503);
  await flush();
  assert.match(app.node("#latest-stories").innerHTML, /報導目前無法讀取/);
  assert.match(app.node("#domain-overview").innerHTML, /暫時無法讀取/);
  const before = app.node("#domain-overview").innerHTML;
  for (const request of old) answer(request, { data: [{ id: "old-tw-data", canonical_title: "old Taiwan" }], query: { presentation: "taiwan_focus" } });
  await flush();
  assert.equal(app.run("state.presentation"), "japan_focus");
  assert.equal(app.node("#domain-overview").innerHTML, before);
  assert.doesNotMatch(app.node("#latest-stories").innerHTML, /old Taiwan/);
});

test("old runtime cannot silently return global data under a regional label", () => {
  assert.throws(() => query.assertRegionalResponse("/api/v1/events?presentation=taiwan_focus", { data: [] }), /地區查詢契約/);
  assert.throws(() => query.assertRegionalResponse("/api/v1/stories?presentation=taiwan_focus", { query: { presentation: "japan_focus" } }), /地區查詢契約/);
  assert.doesNotThrow(() => query.assertRegionalResponse("/api/v1/events", { data: [] }));
});

test("Stocks keeps snapshot usable while news fails, retries the same cursor and deduplicates", async () => {
  const app = controller("stocks.js", "?exchange=TWSE&symbol=2330");
  const snapshot = app.pending.find((request) => request.path.endsWith("/stocks/TWSE/2330"));
  const firstNews = app.pending.find((request) => request.path.includes("/news"));
  answer(app.pending.find((request) => request.path.includes("/company-disclosures")), {}, 503);
  app.pending.length = 0;
  answer(snapshot, { profile: "company_snapshot_v1", data: { entity: { canonical_name: "台積電", aliases: [] }, summary: { event_count: 0, document_count: 0 }, relations: [{ relation_type: "listed_as", from: { id: "company:2330", canonical_name: "台積電" }, to: { id: "security:twse:2330", canonical_name: "台積電證券" } }] }, coverage: {} });
  await flush();
  assert.equal(app.node("#dossier").hidden, false, "pending news must not delay company identity");
  answer(firstNews, {}, 503);
  await flush();
  assert.equal(app.node("#dossier").hidden, false);
  assert.match(app.node("#news-error").textContent, /新聞目前無法讀取/);
  void app.run("loadNews()");
  answer(app.pending.shift(), stockNews([{ id: "a", title: "原始標題", companies: [], canonical_url: null }], "page-2"));
  await flush();
  void app.run("loadNews()");
  const failedPage = app.pending.shift();
  answer(failedPage, {}, 503);
  await flush();
  void app.run("loadNews()");
  const retry = app.pending.shift();
  assert.equal(retry.path, failedPage.path);
  answer(retry, stockNews([{ id: "a", title: "duplicate" }, { id: "b", title: "第二則" }]));
  await flush();
  assert.equal(app.run("newsState.items.length"), 2);
  assert.equal(app.node("#news-more").hidden, true);
});

function scopedAnswer(request, data = [], status = 200, next = null) {
  const params = new URL(request.path, "http://atlas.test").searchParams;
  answer(request, { data, query: { presentation: params.get("presentation") || "global",
    region_match: params.get("region_match"), domain_match: params.get("domain_match"),
    ...(params.has("country") ? { country: params.get("country") } : {}),
    ...(params.has("domain") ? { domain: params.get("domain") } : {}) }, pagination: { next_cursor: next } }, status);
}

test("G5 all query builders roundtrip independent country and both match axes", () => {
  for (const presentation of Object.keys(query.PRESENTATION_DEFINITIONS)) for (const country of ["TW", "JP", "US"])
    for (const region_match of ["direct", "related"]) for (const domain_match of ["primary", "any"]) {
      const scope = { presentation, country, region_match, domain_match, domain: "politics" };
      for (const path of [query.buildEventsPath(scope), query.buildStoriesPath(scope), presentationModuleBrief(scope), query.buildDomainUrl("politics", scope)]) {
        assert.deepEqual(query.newsScopeFromSearch(new URL(path, "http://atlas.test").search), scope);
      }
    }
  const defaults = query.newsScopeFromSearch("");
  assert.equal(defaults.region_match, "direct"); assert.equal(defaults.domain_match, "primary");
  const stock = stocks.buildStockNewsPath({ exchange: "TWSE", symbol: "2303" }, "cursor");
  assert.doesNotMatch(stock, /country|region_match|domain_match|presentation/);
  assert.match(query.renderScopeControls(defaults), /事件／主體國家/);
});
const presentationModuleBrief = presentation.buildBriefPath;

test("G5 Home drops delayed same-region old-country/match responses and restores URL scope", async () => {
  const app = controller("newsroom.js", "?presentation=japan_focus&country=US&region_match=related&domain_match=any");
  const old = app.pending.splice(0);
  void app.run('refreshBrief({presentation:"japan_focus",country:"JP",region_match:"direct",domain_match:"primary",domain:"politics"})');
  const core = app.pending.splice(0);
  for (const request of core) {
    if (request.path.includes("/domains")) answer(request, { data: [{ id: "politics", active: true }] });
    else scopedAnswer(request, request.path.includes("/brief") ? { highlights: [] } : request.path.includes("/stories") ? [{ id: "jp-new", canonical_title: "Japan new scope", documents: [] }] : []);
  }
  await flush();
  for (const request of app.pending.splice(0)) scopedAnswer(request);
  await flush();
  assert.match(app.node("#latest-stories").innerHTML, /Japan new scope/);
  for (const request of old) scopedAnswer(request, [{ id: "old-country", canonical_title: "Wrong old country" }]);
  await flush();
  assert.doesNotMatch(app.node("#latest-stories").innerHTML, /Wrong old country/);
  assert.equal(new URL(app.location.href).searchParams.get("country"), "JP");
  assert.equal(app.history.length, 1);
  app.location.search = "?presentation=taiwan_focus&country=TW&region_match=related&domain_match=any";
  app.listeners.popstate();
  assert.equal(app.run("state.scope.country"), "TW");
  assert.equal(app.run("state.scope.region_match"), "related");
  assert.equal(app.history.length, 1, "back/forward does not push another entry");
  assert.ok(app.pending.some(request => request.path.includes("country=TW") && request.path.includes("domain_match=any")));
});

test("G5 Domain keeps cursor and retry in full scope and resets URL cursor on a new country", async () => {
  const app = controller("domain.js", "?domain=politics&presentation=japan_focus&country=JP");
  answer(app.pending.shift(), { data: [{ id: "politics", label_zh_hant: "政治", active: true }] });
  await flush();
  for (const request of app.pending.splice(0)) scopedAnswer(request, request.path.includes("/events") ? [{ id: "a", title: "JP local" }] : [], 200, request.path.includes("/events") ? "next-JP" : null);
  await flush();
  void app.run("loadMore()");
  const failed = app.pending.shift();
  const url = new URL(failed.path, "http://atlas.test");
  for (const [key, value] of Object.entries({ domain: "politics", presentation: "japan_focus", country: "JP", region_match: "direct", domain_match: "primary", cursor: "next-JP" })) assert.equal(url.searchParams.get(key), value);
  scopedAnswer(failed, [], 503); await flush();
  void app.run("loadMore()");
  const retry = app.pending.shift(); assert.equal(retry.path, failed.path);
  scopedAnswer(retry, [{ id: "b", title: "JP next" }]); await flush();
  assert.equal(app.run("state.events.length"), 2);
  app.node("#news-scope-controls").listeners.change({ target: { name: "country", value: "US" } });
  assert.equal(new URL(app.location.href).searchParams.get("country"), "US");
  assert.equal(new URL(app.location.href).searchParams.get("cursor"), null);
});

test("G5 Company lane discards remounted responses and rejects an incorrect exact company scope", async () => {
  const app = controller("stocks.js", "?exchange=TWSE&symbol=2330&country=JP&region_match=related");
  const old = app.pending.find(request => request.path.includes("company-disclosures"));
  void app.run('mountDocumentLane(document.querySelector("#stock-disclosures"), {path:"/api/v1/company-disclosures?exchange=TWSE&symbol=2317&limit=12",profile:"company_disclosures_v1"})');
  const current = app.pending.at(-1);
  answer(current, { profile: "company_disclosures_v1", data: [{ id: "new", title: "2317 current" }], coverage: { stock: { exchange: "TWSE", symbol: "2317" } } });
  await flush();
  answer(old, { profile: "company_disclosures_v1", data: [{ id: "old", title: "2330 delayed" }], coverage: { stock: { exchange: "TWSE", symbol: "2330" } } });
  await flush();
  assert.match(app.node("#stock-disclosures .lane-documents").innerHTML, /2317 current/);
  assert.doesNotMatch(app.node("#stock-disclosures .lane-documents").innerHTML, /2330 delayed/);
  void app.run('mountDocumentLane(document.querySelector("#stock-disclosures"), {path:"/api/v1/company-disclosures?exchange=TWSE&symbol=2330&limit=12",profile:"company_disclosures_v1"})');
  answer(app.pending.at(-1), { profile: "company_disclosures_v1", data: [{ id: "wrong", title: "wrong scope" }], coverage: { stock: { exchange: "TWSE", symbol: "2317" } } });
  await flush();
  assert.match(app.node("#stock-disclosures .lane-state").textContent, /不一致/);
  assert.doesNotMatch(app.node("#stock-disclosures .lane-documents").innerHTML, /wrong scope/);
});

test("G5 Home detail response cannot overwrite a newer selection", async () => {
  const app = controller("newsroom.js", "");
  void app.run('openDetail("event", "A")'); const old = app.pending.at(-1);
  void app.run('openDetail("event", "B")'); const current = app.pending.at(-1);
  answer(current, { data: { title: "new event B", evidence: [] } }); await flush();
  answer(old, { data: { title: "old event A", evidence: [] } }); await flush();
  assert.match(app.node("#detail-content").innerHTML, /new event B/);
  assert.doesNotMatch(app.node("#detail-content").innerHTML, /old event A/);
});

test("Macro Taiwan and US read their own groups; unsupported Japan remains pending", () => {
  for (const country of ["JP"]) {
    const app = controller("macro.js", `?country=${country}`);
    assert.equal(app.pending.length, 0);
    assert.match(app.node("#page-status").textContent, /Pending.*官方指標資料尚未就緒/);
    assert.doesNotMatch(app.node("#page-status").textContent, /G3|API ready/);
    assert.equal(app.node("#macro-us-content").hidden, true);
    assert.equal(app.node("#group").disabled, true);
  }
  const tw = controller("macro.js", "?country=TW");
  assert.equal(tw.pending.length, 2);
  assert.ok(tw.pending.every(request => request.path.includes("group=tw_prices")));
  const us = controller("macro.js", "?country=US");
  assert.equal(us.pending.length, 2);
  assert.ok(us.pending.every(request => request.path.includes("/api/v1/macro/") && request.path.includes("group=cpi")));
});

test("G5 geography renders canonical subject and source roles without inventing an event location", () => {
  const markup = query.eventScopeMarkup({ primary_domain: "finance", geography: {
    event_locations: [], subject_locations: [{ label: "TW issuer" }], affected_countries: [], source_countries: ["JP"]
  } });
  assert.match(markup, /事件所在地：未提供/);
  assert.match(markup, /主體所在地：TW issuer/);
  assert.match(markup, /來源國家：JP/);
});

test("G5 snapshot and news reject a different company even when the selected region is present in URL", async () => {
  const app = controller("stocks.js", "?exchange=TWSE&symbol=2330&country=JP&presentation=japan_focus");
  const snapshot = app.pending.find(request => request.path.endsWith("/stocks/TWSE/2330"));
  const news = app.pending.find(request => request.path.includes("/news"));
  assert.ok(app.pending.every(request => !/country|presentation|region_match|domain_match/.test(request.path)));
  answer(snapshot, { profile: "company_snapshot_v1", data: { entity: { canonical_name: "wrong" }, relations: [{ relation_type: "listed_as", to: { id: "security:twse:2317" } }] } });
  answer(news, { profile: "company_news_stock_v1", stock: { exchange: "TWSE", symbol: "2317" }, data: [{ id: "wrong", title: "wrong company" }] });
  await flush();
  assert.match(app.node("#page-error").innerHTML, /不一致/);
  assert.match(app.node("#news-error").textContent, /不一致/);
  assert.doesNotMatch(app.node("#company-news").innerHTML, /wrong company/);
});

test("G5 legacy coverage preserves missing counters and a legitimate zero in Domain and Stocks", async () => {
  for (const value of [undefined, null, NaN, -1, "0"]) assert.equal(query.coverageCount(value), "未提供");
  assert.equal(query.coverageCount(0), "0");
  const stock = controller("stocks.js", "?exchange=TWSE&symbol=2330");
  const request = stock.pending.find(request => request.path.includes("/news"));
  answer(request, { ...stockNews([]), coverage: { status: "current", enabled_targets: 0 } });
  await flush();
  assert.match(stock.node("#news-coverage").innerHTML, /已註冊 未提供 · 啟用 0 · 近期 RSS 成功 未提供 · 當前文章 未提供 · 無資料 未提供 · 失敗 未提供/);
  const domain = controller("domain.js", "?domain=finance");
  domain.run('state.domain={id:"finance"};state.companyNewsEnvelope={data:[],freshness:{status:"current"},coverage:{enabled_targets:0}};renderCompanyNews()');
  assert.match(domain.node("#company-news-coverage").innerHTML, /<strong>0 \/ 未提供<\/strong>/);
  assert.match(domain.node("#company-news-coverage").innerHTML, /<strong>未提供 \/ 未提供 \/ 未提供<\/strong>/);
});
