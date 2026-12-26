import assert from "node:assert/strict";
import test from "node:test";
import { createCollector } from "../src/atlasCollector.js";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { join } from "node:path";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { newsroomFeeds } from "../src/sources/news/publisherFeeds.js";
import { summarizeReports } from "../src/newsroom/localSummaries.js";

const NOW = "2026-12-19T14:00:00.000Z";
const DAY = "Sat, 19 Dec 2026 20:00:00 +0800";
const URL_CNA = "https://www.cna.com.tw/news/aopl/202612190001.aspx";
const LEAD = "（中央社台北19日電）晶片業者公布新款處理器，預計下季上市。";
const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" });
const registry = buildSourceRegistry(config);

test("public news stream supports unclassified stories, pagination, keyword and enabled channel filtering without collection", async t => {
  const options = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial",
    ATLAS_DB_PATH: join(verificationRoot(), "stream.sqlite"), SOURCE_CNA_LOCAL_ENABLED: "false" });
  options.port = 0;
  let calls = 0;
  const runtime = createAtlasRuntime({config: options, clock: () => new Date(NOW), http: { async getText(url) {
    calls++;
    const data = wrap(rss(URL_CNA, { title:"新書分享會", description: LEAD }) +
      rss(URL_CNA.replace("0001", "0002"), { title:"週末音樂會" }));
    return { url, status:200, data, rawPayload:data };
  } }});
  t.after(() => runtime.close());
  const base = "http://127.0.0.1:" + (await runtime.listen()).port + "/api/v1/documents?";
  assert.equal((await runtime.collector.runSource("cna-culture")).status, "success");
  const read = async params => (await fetch(base + params)).json();
  const first = await read("stream=all&limit=1");
  const second = await read("stream=culture&limit=1&cursor=" + encodeURIComponent(first.pagination.next_cursor));
  assert.notEqual(first.data[0].id, second.data[0].id);
  assert.equal((await read("stream=culture&q=週末")).data.length, 1);
  assert.deepEqual((await read("stream=culture&q=週末")).data[0].domains, []);
  assert.equal((await read("stream=life")).data.length, 0);
  assert.equal((await fetch(base + "stream=invalid")).status, 400);
  assert.equal(calls, 1);
  assert.equal(runtime.store.db.prepare("SELECT COUNT(*) n FROM events").get().n, 0);
});

function rss(link, { title = "晶片業者公布新款處理器", date = DAY, description = "", extra = "" } = {}) {
  return "<item><title>" + title + "</title><link>" + link + "</link><pubDate>" + date +
    "</pubDate><description>" + description + "</description>" + extra + "</item>";
}

function atom(link, extra = "") {
  return '<entry><title>New satellite communications agreement</title><link rel="alternate" href="' + link +
    '"/><updated>2026-12-19T03:00:00Z</updated><summary>Two governments reached agreement.</summary>' +
    extra + "</entry>";
}

function wrap(rows, type = "rss") {
  return type === "atom" ? "<feed>" + rows + "</feed>" : "<rss><channel>" + rows + "</channel></rss>";
}

async function project(id, ...rows) {
  const source = registry.get(id);
  const data = wrap(rows.join(""), source.providerType);
  return source.run({ source, now: () => NOW, http: {
    async getText(url, options) {
      assert.match(url, /^https:\/\//);
      if (id !== "cna-finance") {
        assert.equal(options.conditional, "successful_only");
        assert.equal(options.retries, 0);
      }
      return { url, status: 200, data, rawPayload: data };
    }
  } });
}

test("新聞來源共用既有個人用途與逐來源開關，不以媒體國別充當事件地點", () => {
  const blocked = buildSourceRegistry(loadConfig({ SOURCE_CNA_WORLD_ENABLED: "true" }));
  for (const entry of newsroomFeeds) {
    assert.equal(blocked.get(entry.id).enabled, false);
    const source = registry.get(entry.id);
    assert.equal(source.enabled, entry.id !== "sk-hynix-newsroom");
    assert.equal(source.catchupMode, "latest_only");
    assert.equal(source.coverage.guarantee, "best_effort");
    if (source.authorityClass !== "official") assert.deepEqual(source.countries, []);
  }
  for (const section of ["technology", "finance", "politics", "life", "culture", "latest"]) {
    assert.ok(newsroomFeeds.some(entry => entry.newsSection === section));
  }
  const off = buildSourceRegistry(loadConfig({
    ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", SOURCE_ITHOME_TECHNOLOGY_ENABLED: "false"
  }));
  assert.equal(off.get("ithome-technology").enabled, false);
});

test("中央社各 feed 共用出版者、保留帶訊頭的完整前言，財經語意維持原標題", async () => {
  for (const id of ["cna-technology", "cna-world", "cna-finance", "cna-politics", "cna-mainland"]) {
    const { documents: [document] } = await project(id, rss(URL_CNA, { description: LEAD }));
    const { rights } = document.raw_metadata;
    assert.equal(document.publisher_key, "cna.com.tw");
    assert.equal(document.publisher, "中央通訊社");
    assert.equal(document.summary, id === "cna-finance" ? null : LEAD);
    assert.equal(rights.verbatim_lead_text, id === "cna-finance" ? LEAD : undefined);
    assert.equal(rights.verbatim_lead, true);
    assert.equal(rights.local_summary_allowed, false);
    assert.equal(rights.requires_unmodified_display, true);
    assert.equal(document.raw_metadata.location, null);
  }
  const financeOnly = await project("cna-technology", rss(URL_CNA.replace("aopl", "afe")));
  assert.equal(financeOnly.counts.intentionally_skipped_count, 1);
  assert.equal(financeOnly.documents.length, 0);
});

test("中央社缺訊頭、內嵌標記、跳脫前言或超長文字時不偽造原文，也不擷取全文", async () => {
  for (const description of ["缺少通訊社訊頭", LEAD + "<em>標記</em>", LEAD + "x".repeat(440), LEAD + "&amp;測試", ""]) {
    const result = await project("cna-world", rss(URL_CNA, { description, extra: "<content:encoded>不可收錄</content:encoded>" }));
    assert.equal(result.documents[0].summary, null);
    assert.equal(result.documents[0].raw_metadata.rights.verbatim_lead, false);
    assert.doesNotMatch(JSON.stringify(result), /不可收錄|缺少通訊社訊頭|<em>|xxxxxxx|&amp;/);
  }
});

test("iThome 與 NVIDIA 不儲存內文、前言、圖片和作者信箱，原廠多入口只算一個出版者", async () => {
  const body = '<media:thumbnail url="https://images.example.org/do-not-archive.jpg"/><content>private-body</content>';
  const feeds = [
    ["ithome-technology", rss("https://www.ithome.com.tw/news/12345", { description: "private-body", extra: body })],
    ["nvidia-developer", atom("https://developer.nvidia.com/blog/new-container/", body)]
  ];
  for (const [id, xml] of feeds) {
    const result = await project(id, xml);
    assert.equal(result.documents[0].raw_metadata.rights.local_summary_allowed, false);
    assert.equal(result.documents[0].summary, null);
    assert.deepEqual(result.documents[0].media, []);
    assert.doesNotMatch(JSON.stringify(result), /private-body|do-not-archive|Two governments/);
    if (id === "nvidia-developer") {
      assert.equal(result.documents[0].publisher_key, new URL(registry.get("nvidia-newsroom").homepage).hostname);
    }
  }
});

test("署名、授權與日期語意隨英文科技及外交原件傳遞，聲明例外授權時不採用", async () => {
  for (const [id, link] of [["nist-news", "https://www.nist.gov/news-events/news/n"], ["nasa-technology", "https://www.nasa.gov/technology/one/"]]) {
    const result = await project(id,
      rss(link, { description: "A technology update.", extra: "<dc:creator>Example Author</dc:creator>" }),
      rss(link + "blocked", { extra: "<dc:rights>Proprietary</dc:rights>" }));
    assert.equal(result.counts.document_count, 1);
    const { rights } = result.documents[0].raw_metadata;
    assert.equal(rights.local_summary_allowed, true);
    assert.equal(rights.author, "Example Author");
    assert.equal(result.documents[0].summary, "A technology update.");
  }
  const release = await project("uk-fcdo",
    atom("https://www.gov.uk/government/news/international-agreement"),
    atom("https://www.gov.uk/foreign-travel-advice/japan"),
    atom("https://www.gov.uk/government/speeches/other", "<rights>Copyright</rights>"));
  assert.equal(release.counts.document_count, 1);
  assert.equal(release.documents[0].published_at, null);
  assert.equal(release.documents[0].observed_at, "2026-12-19T03:00:00.000Z");
  assert.match(release.documents[0].raw_metadata.rights.license_url, /open-government-licence\/version\/3\/$/);
});

test("先排除過期聯播，近期非核可主機及無時區的舊文仍標記異常", async () => {
  const result = await project("nasa-technology", rss("https://www.nasa.gov/technology/launch/"),
    rss("https://science.nasa.gov/technology/launch/", { date: "2026-12-04T01:00:00Z" }),
    rss("https://www.nasa.gov/old/", { date: "2026-12-04T02:00:00" }),
    rss("https://science.nasa.gov/telemetry/"), rss("https://science.nasa.gov.example.org/test/"));
  assert.equal(result.documents.length, 1);
  assert.equal(result.counts.intentionally_skipped_count, 1);
  assert.equal(result.counts.failed_count, 3);
  assert.ok(!result.fetches[0].payload_text.includes("science.nasa.gov"));
});

test("僅採基金會署名稿，去除 RSS HTML 圖片並帶回 CC BY，不轉存信箱和聯播稿", async () => {
  const link = "https://www.linuxfoundation.org/press/ai-initiative";
  const extra = "<author>news@linuxfoundation.org (The Linux Foundation)</author>";
  const result = await project("linux-foundation-press",
    rss(link, { description: '&lt;img src="https://example.org/hidden.jpeg"/&gt;New open initiative', extra }),
    rss(link + "-other", { extra: "<author>guest@example.org (Third Party)</author>" }),
    rss(link + "-wire", { description: "Originally published by another team.", extra }));
  assert.equal(result.counts.document_count, 1);
  assert.equal(result.documents[0].summary, "New open initiative");
  assert.equal(result.documents[0].raw_metadata.rights.license_url, "https://creativecommons.org/licenses/by/3.0/");
  assert.equal(result.documents[0].author, "The Linux Foundation");
  assert.doesNotMatch(JSON.stringify(result), /hidden\.jpeg|news@|guest@|Third Party|another team/);
});

test("美國之音限自家部門署名，不推論個別作者、通訊社稿與圖片的權利", async () => {
  const link = "https://www.voanews.com/a/news/";
  const extra = "<category>VOA Mandarin</category><author>webdesk@voanews.com (VOA Mandarin)</author>";
  const result = await project("voa-world",
    rss(link + "1", { description: "Diplomats met today.", extra }),
    rss(link + "2", { extra: extra.replace("(VOA Mandarin)", "(Guest)") }),
    rss(link + "3", { extra, description: "Reuters" }),
    rss(link + "4", { extra: extra + "<copyright>AP</copyright>" }),
    rss(link + "5", { extra: "<category>VOA Mandarin</category>" }));
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0].author, "VOA Mandarin");
  assert.equal(result.documents[0].raw_metadata.rights.local_summary_allowed, true);
  assert.doesNotMatch(JSON.stringify(result), /Reuters|webdesk@|Guest/);
});

test("異常日期、主機與 credentials 不發布，過期與重複跳過，壞 feed 會失敗", async () => {
  const record = rss(URL_CNA);
  const result = await project("cna-world", record, record,
    rss(URL_CNA, { date: "Sun, 20 Dec 2026 20:00:00 +0800" }),
    rss(URL_CNA, { date: "2026-12-19" }), rss(URL_CNA, { date: "Tue, 01 Dec 2026 00:00:00 GMT" }),
    rss("https://127.0.0.1/news/1"), rss("https://abc@www.cna.com.tw/news/aopl/3.aspx"),
    rss("https://www.cna.com.tw.example.org/news/aopl/2.aspx"));
  assert.equal(result.status, "partial");
  assert.equal(result.counts.upstream_item_count, 8);
  assert.equal(result.counts.processed_item_count, 1);
  assert.equal(result.counts.intentionally_skipped_count, 2);
  assert.equal(result.counts.failed_count, 5);
  assert.doesNotMatch(JSON.stringify(result), /127\.0\.0|abc@|example\.org/);
  await assert.rejects(project("cna-world", rss("https://example.org/news/1")), /no valid dated/);
  await assert.rejects(project("nist-news"), /No parseable/);
  const limited = await project("nist-news", ...Array.from({ length: 57 }, (_, i) => rss("https://www.nist.gov/news/" + i)));
  assert.equal(limited.documents.length, 40);
  assert.equal(limited.counts.intentionally_skipped_count, 17);
});

test("同篇跨欄只有一份事件原件，保留兩條來源觀測。304 沿用既有文件，原文不送入模型", async t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources(registry.all, NOW);
  const requests = [];
  const http = { async getText(url, options) {
    requests.push({ url, headers: options.headers });
    const xml = wrap(rss(URL_CNA, { description: LEAD }));
    if (options.headers?.["If-None-Match"]) return { url, status: 304, data: null, rawPayload: "", etag: "feed-v1" };
    return { url, status: 200, data: xml, rawPayload: xml, etag: "feed-v1" };
  } };
  const collector = createCollector({ store, registry, config, http, clock: () => new Date(NOW) });
  for (const id of ["cna-finance", "cna-world", "cna-world"]) {
    assert.equal((await collector.runSource(id)).status, "success");
  }
  assert.equal(requests[2].headers["If-None-Match"], "feed-v1");
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM document_observations").get().n, 2);
  assert.deepEqual({ ...store.db.prepare("SELECT source_id, summary FROM documents").get() }, { source_id: "cna-finance", summary: null });
  const rows = store.newsroomCandidates("technology", "2026-12-16T00:00:00Z", NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].independent_source_count, 1);
  assert.equal(rows[0].summary, LEAD);
  assert.equal(rows[0].verbatim_lead, 1);
  assert.deepEqual(summarizeReports(rows, { lookup: () => assert.fail("CNA cannot enter model input") }),
    { method: "publisher", text: LEAD, source_ids: ["cna-finance"] });
});
