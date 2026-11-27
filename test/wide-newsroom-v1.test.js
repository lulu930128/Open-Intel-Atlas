import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { landingState, landingUrl, LANDING_VIEWS } from "../public/stocksLandingModel.js";
import { documentRow, mountDocumentLane } from "../public/companyLane.js";

test("landing URL restores explicit tab over retained query and normalizes input", () => {
  assert.equal(landingState("?q=2330").view, "directory");
  const state = { market: "TPEX", query: "台灣 & 公司", view: "overview" };
  assert.deepEqual(landingState(landingUrl(state).split("?")[1]), state);
  assert.deepEqual(landingState("?market=bad&view=bad&q=%20"), { market: "TWSE", query: "", view: "overview" });
  assert.equal(landingState(`?q=${"x".repeat(250)}`).query.length, 200);
});

function node() {
  const children = new Map(), listeners = {};
  return { innerHTML: "", textContent: "", hidden: false, dataset: {}, attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    querySelector(key) { if (!children.has(key)) children.set(key, node()); return children.get(key); },
    insertAdjacentHTML(_where, html) { this.innerHTML += html; },
    addEventListener(key, fn) { listeners[key] = fn; },
    focus() {}, listeners
  };
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
const payload = { profile: "company_news_latest_v1", data: Array.from({ length: 8 }, (_, id) => ({ id, title: `新聞 ${id}` })), pagination: { next_cursor: "next" }, freshness: { status: "partial" } };

test("preview bounds rows and retries failed request without exposing pagination", async () => {
  const root = node(), original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => ({ ok: ++calls > 1, status: 503, json: async () => payload });
  try {
    await mountDocumentLane(root, { path: "/api/v1/company-news?limit=5", profile: payload.profile, preview: true });
    assert.equal(root.querySelector("button").hidden, false);
    assert.match(root.querySelector("button").textContent, /重試/);
    await root.querySelector("button").listeners.click();
    assert.equal((root.querySelector(".lane-documents").innerHTML.match(/<article/g) || []).length, 5);
    assert.equal(root.querySelector("button").hidden, true);
    assert.match(root.querySelector(".lane-state").textContent, /部分資料/);
  } finally { globalThis.fetch = original; }
});

test("official styling follows variant and keeps source URL safe", () => {
  const row = documentRow({ title: "【公告】媒體報導", canonical_url: "javascript:alert(1)" });
  assert.doesNotMatch(row, /company-disclosure-row|href=/);
  assert.match(documentRow({ title: "正式來源" }, "disclosure"), /company-disclosure-row/);
});

test("landing loads no directory initially and does not remount pending tabs", async () => {
  const document = node();
  const requests = [];
  const context = vm.createContext({ document, URLSearchParams, landingState, landingUrl, LANDING_VIEWS,
    escapeText: String, companyLink: () => null,
    readEnvelope: async (path) => { requests.push(path); return { profile: "company_list_v1", data: [] }; },
    mountDocumentLane: (_root, { path }) => { requests.push(path); return new Promise(() => {}); },
    window: { location: { search: "" }, history: { pushState() {} }, addEventListener() {} }
  });
  const code = readFileSync(new URL("../public/stocksLanding.js", import.meta.url), "utf8").replace(/^import .*;\s*$/gm, "").replace("export async", "async");
  vm.runInContext(`${code}\nvoid mountStocksLanding();`, context);
  await flush();
  assert.equal(requests.length, 2);
  assert.ok(requests.every((path) => !path.includes("/companies?") && path.includes("limit=5")));
  const root = document.querySelector("#stock-landing");
  const click = (view) => root.listeners.click({ target: { closest: () => ({ dataset: { stockView: view } }) } });
  click("news"); click("overview"); click("news");
  await flush();
  assert.equal(requests.filter((path) => path.includes("limit=20")).length, 1);
  click("directory"); await flush();
  assert.equal(requests.filter((path) => path.includes("/companies?")).length, 1);
});
