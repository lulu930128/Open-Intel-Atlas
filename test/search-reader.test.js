import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sourceFetchResult } from "../src/atlasContracts.js";
import { createSearchReader } from "../src/atlasSearchReader.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";

const clock = () => new Date("2026-10-30T00:00:00.000Z");
async function fixture(t, readerOptions = {}) {
  const dbPath = join(mkdtempSync(join(verificationRoot(), "atlas-search-")), "atlas.sqlite");
  const config = loadConfig({ ATLAS_DB_PATH: dbPath, ATLAS_AUTO_COLLECT: "false" });
  config.port = 0;
  const source = {
    id: "test-search", name: "Fixture", enabled: true, providerType: "test",
    docsUrl: null, attribution: "Fixture", policyNote: "Test only", disabledReason: null,
    sourceClass: "publisher", authorityClass: "professional_media", documentType: "news",
    domains: ["politics"], countries: ["TW"], languages: ["zh"], cadenceMs: 60000, timeoutMs: 1000,
    async run({ now }) {
      const at = now();
      const document = createIntelDocument(source, {
        externalId: "policy", title: "政府宣布基礎建設政策", summary: "基礎建設擴大。",
        url: "https://fixture.example.test/policy", publishedAt: at, publisher: "Fixture",
        publisherKey: "fixture.example.test", eventKey: "policy", eventTypeCandidate: "politics.regulation"
      }, at);
      return sourceFetchResult(source, { url: source.homepage, status: 200, rawPayload: "{}" }, [document], at, at);
    },
    homepage: "https://fixture.example.test/"
  };
  const registry = { all: [source], enabled: [source], get: id => id === source.id ? source : null };
  const searchReader = createSearchReader({ dbPath, clock, ...readerOptions });
  const runtime = createAtlasRuntime({ config, registry, clock, searchReader });
  t.after(() => runtime.close());
  assert.equal((await runtime.collector.runSource(source.id)).status, "success");
  runtime.store.db.exec(`INSERT INTO entities (id,entity_type,canonical_name,metadata_json,created_at,updated_at)
    VALUES ('fixture-a','company','基礎甲','{}','2026-01-01','2026-01-01'),
           ('fixture-b','company','基礎乙','{}','2026-01-01','2026-01-01')`);
  const { port } = await runtime.listen();
  const base = `http://127.0.0.1:${port}`;
  const get = (path, options) => fetch(`${base}/api/v1/${path}`, options);
  const mcp = async (name, input, signal, legacy = false) => {
    const response = await fetch(base + "/mcp", {
      method: "POST", signal,
      headers: {
        Accept: "application/json, text/event-stream", "Content-Type": "application/json",
        ...(!legacy && { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name })
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: name, method: "tools/call", params: {
          name, arguments: input, _meta: legacy ? undefined : {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "search-test", version: "1" }
          }
        }
      })
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    const message = response.headers.get("content-type").includes("application/json")
      ? text : text.split(/\r?\n/).find(line => line.startsWith("data:")).slice(5);
    return JSON.parse(message).result;
  };
  return { runtime, get, mcp };
}

test("普通搜尋、profile 及所有帶 q 的清單共用既有投影，HTTP 執行緒不執行查詢", async t => {
  const { runtime, get } = await fixture(t);
  const { store, capabilities } = runtime;
  const requested = { q: "基礎", limit: 12 };
  const raw = store.search(requested.q, requested.limit);
  for (const key of ["documents", "stories", "events", "entities"]) assert.ok(raw[key].length, key);
  const profile = capabilities.search(requested);
  const latest = capabilities.latest(requested);
  const companies = capabilities.companyList({ ...requested, limit: 1 });
  const brief = capabilities.brief(requested);
  const json = value => JSON.parse(JSON.stringify(value));
  const version = () => store.db.prepare("PRAGMA data_version").get().data_version;
  const before = version();
  for (const key of ["search", "listDocuments", "listStories", "listEvents", "listEntities"]) {
    t.mock.method(store, key, () => assert.fail("synchronous fallback: " + key));
  }
  const read = async path => {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.equal(result.contract_version, "1.2");
    return result;
  };
  const query = "q=基礎&limit=12";
  assert.deepEqual((await read("search?" + query)).data, json(raw));
  assert.deepEqual(await read("search?profile=search_results_v1&" + query), json(profile));
  assert.deepEqual(await read("events?profile=latest_events_v1&" + query), json(latest));
  assert.deepEqual(await read("brief?" + query), json(brief));
  for (const key of ["documents", "stories", "events", "entities"]) {
    const page = await read(key + "?" + query);
    assert.deepEqual(page.data, json(raw[key]), key);
    assert.equal(page.pagination.count, raw[key].length);
  }
  const first = await read("companies?q=基礎&limit=1");
  assert.deepEqual(first, json(companies));
  const next = encodeURIComponent(first.pagination.next_cursor);
  assert.notEqual((await read("companies?q=基礎&limit=1&cursor=" + next)).data[0].id, first.data[0].id);
  for (const [path, code] of [
    ["companies?q=其他&cursor=" + next, "invalid_cursor"],
    ["events?q=基礎&presentation=other", "invalid_presentation"],
    ["search?q=基礎&profile=other", "invalid_profile"],
    ["search?q=a", "invalid_query"], ["documents?q=test&limit=X", "invalid_limit"]
  ]) {
    const response = await get(path);
    assert.equal(response.status, 400, path);
    assert.equal((await response.json()).error.code, code);
  }
  const miss = await read("search?q=查無此文&limit=1");
  assert.deepEqual(miss.data, { query: "查無此文", documents: [], stories: [], events: [], entities: [] });
  assert.equal(version(), before, "the isolated readers never commit to the fixture");
});

test("MCP 五個帶 q 的工具維持相同 profile、游標與錯誤契約", async t => {
  const { runtime, mcp } = await fixture(t);
  const input = { q: "基礎", limit: 1 };
  const expected = Object.entries({
    "atlas.search": "search", "atlas.stories": "stories", "atlas.latest": "latest",
    "atlas.brief": "brief", "atlas.company.list": "companyList"
  }).map(([name, method]) => [name, JSON.parse(JSON.stringify(runtime.capabilities[method](input)))]);
  for (const key of ["search", "listDocuments", "listStories", "listEvents", "listEntities"]) {
    t.mock.method(runtime.store, key, () => assert.fail("synchronous MCP fallback: " + key));
  }
  for (const [name, projected] of expected) {
    const result = await mcp(name, input);
    assert.deepEqual(result.structuredContent, projected, name);
    assert.deepEqual(JSON.parse(result.content[0].text), projected);
  }
  const legacySearch = await mcp("atlas.search", input, undefined, true);
  assert.deepEqual(legacySearch.structuredContent, expected[0][1]);
  const invalid = await mcp("atlas.stories", { ...input, cursor: "invalid" });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent.error.code, "invalid_cursor");
});

function installSlowView(runtime) {
  // Install an expensive query only in the test database, after startup stats.
  runtime.store.db.exec(`
    ALTER TABLE entities RENAME TO fixture_entities;
    CREATE VIEW entities AS SELECT * FROM fixture_entities WHERE (
      WITH RECURSIVE slow(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM slow WHERE n < 50000000)
      SELECT sum(n) FROM slow
    ) > 0;
  `);
}

test("耗時 SQLite 查詢不會占住健康檢查，逾時會終止程序，下一筆查詢仍可使用", { timeout: 12000 }, async t => {
  const started = Promise.withResolvers();
  const { runtime, get, mcp } = await fixture(t, {
    timeoutMs: 1500, maxQueued: 0,
    forkProcess(module, args, options) {
      const child = fork(module, args, options);
      started.resolve({ child, options });
      return child;
    }
  });
  installSlowView(runtime);
  const running = get("entities?q=基礎");
  const { child, options } = await started.promise;
  assert.equal(options.windowsHide, true);
  assert.equal(options.execPath, process.execPath);
  assert.equal(options.shell, false);
  assert.ok(options.env.SystemDrive && options.env.ProgramData);
  assert.doesNotMatch(options.env.ProgramData, /%SystemDrive%/i);
  assert.deepEqual(Object.keys(options.env).sort(), ["SystemDrive","ProgramData","SystemRoot","TEMP","TMP","TMPDIR","PROJECT_TEST_TEMP"].sort());
  await delay(300);
  assert.equal((await get("health")).status, 200);
  const busy = await get("search?q=基礎");
  assert.equal(busy.status, 503);
  assert.equal((await busy.json()).error.code, "search_busy");
  const busyTool = await mcp("atlas.search", { q: "基礎" });
  assert.equal(busyTool.isError, true);
  assert.equal(busyTool.structuredContent.error.code, "search_busy");
  const company = await get("company-intelligence?exchange=TWSE&symbol=2330");
  assert.equal(company.status, 503);
  assert.equal((await company.json()).error.code, "search_busy");
  const companyTool = await mcp("atlas.company.intelligence", { exchange: "TWSE", symbol: "2330" });
  assert.equal(companyTool.isError, true);
  assert.equal(companyTool.structuredContent.error.code, "search_busy");
  const slow = await running;
  assert.equal(slow.status, 504);
  assert.equal((await slow.json()).error.code, "search_timeout");
  if (child.exitCode === null && child.signalCode === null) await once(child, "close");
  assert.ok(child.signalCode || child.exitCode !== 0);
  runtime.store.db.exec("DROP VIEW entities; ALTER TABLE fixture_entities RENAME TO entities");
  assert.equal((await get("entities?q=基礎")).status, 200);
});

test("失去父程序連線會終止仍在執行 SQLite 的子程序", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const { runtime, get } = await fixture(t, { forkProcess(...args) {
    const child = fork(...args);
    started.resolve(child);
    return child;
  } });
  installSlowView(runtime);
  const running = get("entities?q=基礎");
  const child = await started.promise;
  await delay(300);
  child.disconnect();
  const response = await running;
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "search_unavailable");
  assert.ok(child.signalCode || child.exitCode !== 0);
});

for (const transport of ["REST", "MCP"]) {
  test(transport + " 用戶中斷會取消進行中的讀取，不會占用下一筆的名額", { timeout: 5000 }, async t => {
    const started = Promise.withResolvers();
    const { get, mcp } = await fixture(t, { forkProcess(...args) {
      const child = fork(...args);
      started.resolve(child);
      return child;
    } });
    const controller = new AbortController();
    const pending = transport === "MCP" ? mcp("atlas.search", { q: "基礎" }, controller.signal)
      : get("search?q=基礎", { signal: controller.signal });
    const child = await started.promise;
    const closed = once(child, "close");
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    const [code, signal] = await closed;
    assert.ok(signal || code !== 0);
    assert.equal((await get("search?q=基礎")).status, 200);
  });
}

test("關機會終止還在執行的程序並釋放等候中的查詢", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const { runtime, get } = await fixture(t, { forkProcess(...args) {
    const child = fork(...args);
    started.resolve(child);
    return child;
  } });
  const running = get("search?q=基礎");
  const child = await started.promise;
  const queued = assert.rejects(runtime.searchReader.read("search", { q: "基礎" }), { code: "search_unavailable" });
  await runtime.close();
  await queued;
  assert.ok(child.signalCode || child.exitCode !== null);
  const response = await running;
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "search_unavailable");
});

test("排隊使用原始時限，取消及關機不會留下等待者或重疊的程序", async t => {
  const children = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reader = createSearchReader({ dbPath: "fixture", maxQueued: 2, timeoutMs: 1000, forkProcess() {
    const child = new EventEmitter();
    child.send = () => {};
    child.kill = () => { child.killed = true; };
    children.push(child);
    return child;
  } });
  const read = signal => reader.read("search", { q: "基礎" }, signal);
  const first = assert.rejects(read(), { code: "search_timeout" });
  t.mock.timers.tick(200);
  const second = assert.rejects(read(), { code: "search_timeout" });
  const controller = new AbortController();
  const cancelled = assert.rejects(read(controller.signal), { name: "AbortError" });
  controller.abort();
  await cancelled;
  t.mock.timers.tick(800);
  await first;
  assert.equal(children[0].killed, true);
  assert.equal(children.length, 1);
  children[0].emit("close", null);
  assert.equal(children.length, 2);
  t.mock.timers.tick(200);
  await second;
  const closing = [read(), read()].map(p => assert.rejects(p, { code: "search_unavailable" }));
  const done = reader.close();
  children[1].emit("close", null);
  await Promise.all([done, ...closing]);
  await assert.rejects(read(), { code: "search_unavailable" });
  assert.equal(children.length, 2);
});

test("讀取不可共用的記憶體資料庫或缺少的檔案會回報 503，不建立新檔", async () => {
  const missing = join(mkdtempSync(join(verificationRoot(), "atlas-search-missing-")), "missing.sqlite");
  for (const dbPath of [":memory:", missing]) {
    const reader = createSearchReader({ dbPath });
    try {
      await assert.rejects(reader.read("search", { q: "基礎" }), { status: 503, code: "search_unavailable" });
    } finally {
      await reader.close();
    }
  }
  assert.equal(existsSync(missing), false);
});

test("建立失敗或子程序意外退出時回報 503，沒有同步回退或私有錯誤訊息", async t => {
  let count = 0;
  const { runtime, get } = await fixture(t, { forkProcess(...args) {
    if (++count === 1) throw new Error("private fixture diagnostic");
    const child = fork(...args);
    if (count === 2) child.kill("SIGKILL");
    return child;
  } });
  t.mock.method(runtime.store, "search", () => assert.fail("synchronous fallback"));
  for (let i = 0; i < 2; i++) {
    const failed = await get("search?q=基礎");
    assert.equal(failed.status, 503);
    const body = await failed.json();
    assert.equal(body.error.code, "search_unavailable");
    assert.doesNotMatch(JSON.stringify(body), /private fixture diagnostic/);
  }
  assert.equal((await get("search?q=基礎")).status, 200);
});

test("pooled REST and MCP keep independent cancellation, deadlines and snapshots", async t => {
  const children=[];
  const {runtime,get,mcp}=await fixture(t,{concurrency:3,maxQueued:12,forkProcess(...args){
    const child=fork(...args);
    children.push(child);
    return child;
  }});
  const burst=await Promise.all(Array.from({length:12},(_,i)=>i%2
    ? get("timeline?limit=4").then(r=>r.status)
    : mcp("atlas.search",{q:"基礎",limit:4}).then(r=>r.isError?500:200)));
  assert.deepEqual(burst,Array(12).fill(200));
  assert.equal(children.length,3);
  const reader=runtime.searchReader;
  assert.equal(reader.status().busy,0);
  installSlowView(runtime);
  const controller=new AbortController();
  const slow=reader.read("entities",{q:"基礎"},controller.signal);
  const other=await get("documents?q=基礎");
  assert.equal(other.status,200);
  const cancelled=assert.rejects(slow,{name:"AbortError"});
  controller.abort();
  await cancelled;
  runtime.store.db.exec("DROP VIEW entities; ALTER TABLE fixture_entities RENAME TO entities");
  assert.equal((await get("search?q=基礎")).status,200);
  assert.equal(reader.status().cancelled,1);
  assert.ok(children.length<=4);
  assert.equal(reader.status().waiting,0);
});

test("cold company queries share the bounded reader, personal reads stay independent", async t => {
  const {runtime,get,mcp}=await fixture(t,{allowPersonalContent:()=>true,companyNewsMode:"master_bounded"});
  runtime.store.listCompanyDisclosures=runtime.store.listCompanyNews=()=>{throw Error("main loop query")};
  const [disclosures,news,watch]=await Promise.all([
    get("company-disclosures?limit=3"),get("company-news?limit=3"),get("watches",{headers:{"x-atlas-personal":"1"}})
  ]);
  assert.equal(watch.status,200);
  assert.equal(disclosures.status,200);
  assert.equal(news.status,200);
  assert.equal((await news.json()).coverage.target_mode,"master_bounded");
  assert.equal((await get("watches")).status,403);
  const result=await mcp("atlas.company.disclosures",{limit:3});
  assert.equal(result.structuredContent.profile,"company_disclosures_v1");
  const {api_reads_since_start:stats,search_readers:readers}=await (await get("health")).json();
  assert.ok(readers.completed>=3);
  assert.ok(stats.recent.some(x=>x.resource==="watches" && x.status===200 && !x.aborted));
  assert.ok(!JSON.stringify(stats).includes("limit"));
});

test("R4 personal selections stay behind loopback and share the REST read worker", async t=>{
  const {get,mcp}=await fixture(t);
  const headers={"x-atlas-personal":"1","Content-Type":"application/json"};
  const post=(input,h=headers)=>get("timeline",{method:"POST",headers:h,body:JSON.stringify({reader:true,...input})});
  for(const query of ["watchId=all","savedIds=a","excludeIds=a"]) {
    assert.equal((await get("timeline?reader=true&"+query)).status,403);
  }
  assert.equal((await post({savedIds:[]},{})).status,403);
  assert.equal((await post({savedIds:[]},{...headers,origin:"https://example.org"})).status,403);
  const saved=await post({savedIds:[]});
  assert.equal(saved.status,200);
  assert.equal(saved.headers.get("cache-control"),"no-store");
  assert.equal((await saved.json()).total,0);
  const counts=await post({watchId:"all",countsOnly:true,excludeIds:["e"]});
  assert.deepEqual((await counts.json()).watchCounts,[]);
  assert.equal((await get("timeline?reader=true&regions=NOT_A_PLACE")).status,400);
  const publicPage=await mcp("atlas_timeline",{reader:true,regions:["EUROPE"]});
  assert.equal(publicPage.structuredContent.total,0);
});
