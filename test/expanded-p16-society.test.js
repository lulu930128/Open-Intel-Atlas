import test from "node:test";
import assert from "node:assert/strict";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { evaluateDocumentPromotion } from "../src/atlasPromotion.js";
import { classifyTopics } from "../src/atlasTopics.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { createCollector } from "../src/atlasCollector.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { loadConfig } from "../src/config.js";
import { societySources } from "../src/sources/expanded/society.js";
import { dedupeDocuments } from "../src/documents/normalize.js";

const now = () => "2026-12-26T05:00:00.000Z";
const kr = "https://www.yna.co.kr/view/AKR00000000000000000";
const date = "Sat, 26 Dec 2026 08:00:00 +0900";
const sourceFor = id => societySources.find(s => s.id === id);
const item = (link = kr, time = date, title = "학생 총회 행진 계획") =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${time}</pubDate>
   <description>excluded-body</description><media:thumbnail url="https://example.org/excluded-image"/>
   <content:encoded>excluded-article</content:encoded></item>`;
const rss = rows => `<rss><channel>${rows}</channel></rss>`;
function run(id, data) {
  const source = sourceFor(id);
  return source.run({ source, now, http: { async getText(url, options) {
    assert.equal(options.retries, 0);
    assert.equal(options.conditional, "successful_only");
    return { url, data, rawPayload: data || "", status: data === null ? 304 : 200 };
  } } });
}

test("P5 登錄表限制使用情境，個別開關不可略過權利檢查", () => {
  const flags = { ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial" };
  const enabled = buildSourceRegistry(loadConfig(flags));
  const blocked = buildSourceRegistry(loadConfig({ SOURCE_YONHAP_POLITICS_ENABLED: "true" }));
  for (const { id } of societySources) {
    assert.equal(enabled.get(id).enabled, true);
    assert.equal(blocked.get(id).enabled, false);
  }
  const off = buildSourceRegistry(loadConfig({ ...flags, SOURCE_TW_MOL_PRESS_ENABLED: "false" }));
  assert.equal(off.get("tw-mol-press").enabled, false);
});

test("P5 各頻道限定個人閱讀，沿用原文時間與署名，封存排除圖片與內文", async () => {
  assert.equal(societySources.length, 7);
  for (const source of societySources) {
    assert.deepEqual(source.allowedContentUsageContexts, ["personal_noncommercial"]);
    assert.equal(source.catchupMode, "latest_only");
    assert.equal(source.coverage.guarantee, "best_effort");
    const link = source.id === "tw-mol-press" ? "https://www.mol.gov.tw/1607/1632/1633/999999/" :
      source.id.startsWith("ltn-") ? "https://news.ltn.com.tw/news/life/breakingnews/999999" : kr;
    const result = await run(source.id, rss(item(link)));
    assert.equal(result.status, "success");
    assert.doesNotMatch(JSON.stringify(result), /excluded-/);
    const [doc] = result.documents;
    assert.equal(doc.publisher, source.attribution);
    assert.equal(doc.published_at, "2026-12-25T23:00:00.000Z");
    assert.equal(doc.raw_metadata.source_timestamp, date);
    assert.equal(doc.raw_metadata.rights.local_summary_allowed, false);
    assert.equal(doc.raw_metadata.rights.requires_unmodified_display, true);
    assert.equal(doc.raw_metadata.location, null);
    assert.equal(doc.summary, null);
    assert.equal(evaluateDocumentPromotion(doc, now()).eligible, false);
    const unchanged = await run(source.id, null);
    assert.equal(unchanged.counts.upstream_item_count, null);
    assert.equal(unchanged.documents.length, 0);
    assert.equal(unchanged.completeness.status, "unknown");
  }
});

test("P5 學生遊行預告與工會爭議可分類，不能從標題確認事件", async () => {
  const { documents: [plan] } = await run("yonhap-politics", rss(item(kr, date, "학생 집회 예정")));
  const { topics, claims } = classifyTopics(plan);
  assert.ok(topics.some(t => t.id === "society.student"));
  assert.ok(topics.some(t => t.id === "society.protest"));
  assert.ok(claims.some(c => c.type === "protest" && c.status === "announced"));
  assert.equal(evaluateDocumentPromotion(plan, now()).status, "held");
  const link = "https://www.mol.gov.tw/1607/1632/1633/999999/";
  const { documents: [notice] } = await run("tw-mol-press", rss(item(link, date, "工會勞資爭議說明")));
  assert.ok(classifyTopics(notice).topics.some(t => t.id === "society.union"));
  assert.equal(evaluateDocumentPromotion(notice, now()).status, "held");
});

test("P5 韓文跨頻道同稿只有一個出版者，同網址改標保留文件身分", async () => {
  const a = await run("yonhap-politics", rss(item() + item()));
  const b = await run("yonhap-local", rss(item()));
  assert.equal(a.counts.intentionally_skipped_count, 1);
  assert.equal(a.documents[0].publisher_key, b.documents[0].publisher_key);
  assert.equal(dedupeDocuments([...a.documents, ...b.documents]).length, 1);
  const c = await run("yonhap-politics", rss(item(kr, date, "학생 총회 행진 취소")));
  assert.equal(a.documents[0].id, c.documents[0].id);
  assert.notEqual(a.documents[0].content_hash, c.documents[0].content_hash);
});

test("P5 保留舊稿，區分、失效連結、未標時區及未來時間，拒絕全壞與截斷 RSS", async () => {
  const bad = item(kr.replace("kr/", "kr.example/")) + item(kr + "?abc") +
    item(kr, date.slice(0, -6)) + item(kr, "Sun, 27 Dec 2026 08:00:00 +0900");
  const old = item(kr + "1", "Fri, 18 Dec 2026 08:00:00 +0900");
  const result = await run("yonhap-society", rss(item() + bad + old));
  assert.equal(result.status, "partial");
  assert.equal(result.counts.failed_count, 4);
  assert.equal(result.counts.intentionally_skipped_count, 0);
  assert.equal(result.documents.length, 2);
  assert.equal(result.documents[1].observed_at, now());
  for (const xml of ["<html>blocked</html>", rss(""), rss(bad), rss(item()).slice(0, -1)]) {
    await assert.rejects(run("yonhap-society", xml), /society RSS/);
  }
});

test("P5 勞動部只收新聞稿路徑，保留發稿 GMT 和官方主張邊界", async () => {
  const link = "https://www.mol.gov.tw/1607/1632/1633/999999/";
  const result = await run("tw-mol-press", rss(item(link, "Tue, 20 Oct 2026 00:45:00 GMT", "工會勞資爭議說明")));
  assert.equal(result.documents[0].published_at, "2026-10-20T00:45:00.000Z");
  assert.equal(result.documents[0].raw_metadata.evidence_kind, "official");
  await assert.rejects(run("tw-mol-press", rss(item(link.replace("1633", "2660")))), /society RSS/);
});

test("P5 限流沿用原錯誤，交還排程退避", async () => {
  const source = sourceFor("yonhap-international");
  let calls = 0;
  const error = Object.assign(new Error("rate limit"), { status: 429 });
  await assert.rejects(source.run({ source, now, http: { async getText() { calls++; throw error; } } }),
    e => e === error);
  assert.equal(calls, 1);
});

test("P5 隔離採集同址改稿，重播維持兩版且受限時間軸不外洩", async t => {
  const config = loadConfig({ ATLAS_CONTENT_USAGE_CONTEXT: "personal_noncommercial", ATLAS_AUTO_COLLECT: "false" });
  const registry = buildSourceRegistry(config);
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  store.registerSources(registry.all, now());
  let timestamp = Date.parse(now()), title = "학생 집회 예정";
  const collector = createCollector({
    store, registry, config, clock: () => new Date(timestamp),
    http: { async getText(url) {
      const data = rss(item(kr, date, title));
      return { url, status: 200, data, rawPayload: data };
    } }
  });
  for (const id of ["yonhap-politics", "yonhap-local", "yonhap-politics", "yonhap-politics"]) {
    assert.equal((await collector.runSource(id)).status, "success");
    rebuildBatch(store.db);
    timestamp += 3600000;
    if (id === "yonhap-local") title = "학생 집회 일정 변경";
  }
  const docs = store.db.prepare("SELECT id FROM documents").all();
  assert.equal(docs.length, 1);
  const key = { documentId: docs[0].id };
  const { item: result, revisions } = timelineCapabilities({ store, config }, now).timelineDetail(key);
  assert.equal(result.kind, "lead");
  assert.equal(result.title, title);
  assert.equal(result.firstSeenAt, now());
  assert.equal(result.rights.requires_unmodified_display, true);
  assert.deepEqual(revisions.map(r => r.title), ["학생 집회 예정", title]);
  assert.notEqual(revisions[0].observedAt, revisions[1].observedAt);
  assert.throws(() => timelineCapabilities({ store, config: {} }, now).timelineDetail(key), /Record not found/);
});
