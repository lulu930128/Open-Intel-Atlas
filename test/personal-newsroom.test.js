import assert from "node:assert/strict";
import test from "node:test";
import { editionSources, personalNewsroom, selectHeadlines } from "../src/atlasNewsroom.js";
import { selectBriefEvents } from "../src/atlasBriefSelector.js";

const now = "2026-12-19T13:00:00.000Z";
test("只統計本期主稿與延伸報導的不同來源，保留失敗、未知和無效時間", () => {
  const edition = {
    highlights: [{ source_id: "one", related_reports: [{source_id:"two"}, {source_id:"one"}] }],
    more_reports: [{ source_id: "three", related_reports: [{source_id:"four"}, {source_id:"absent"}] }]
  };
  const health = {status:"healthy", freshness_status:"current", last_success_at:now, last_error:"private"};
  const rows = editionSources(edition, [
    {id:"one", health},
    {id:"two", health:{...health, status:"failed", freshness_status:"stale"}},
    {id:"three", health:{...health, last_success_at:"2027-01-01T00:00:00Z"}},
    {id:"four", enabled:false, health},
    {id:"unrelated", health:{status:"failed"}}
  ], now);
  assert.deepEqual(rows, [
    {source_id:"one", status:"healthy", freshness_status:"current", last_success_at:now},
    {source_id:"two", status:"failed", freshness_status:"stale", last_success_at:now},
    {source_id:"three", status:"healthy", freshness_status:"missing", last_success_at:null},
    {source_id:"four", status:"disabled", freshness_status:"current", last_success_at:now},
    {source_id:"absent", status:"unknown", freshness_status:"missing", last_success_at:null}
  ]);
  assert.deepEqual(editionSources({highlights:[]}, [], now), []);
});

function item(id, title, changes = {}) {
  return {
    id, title, source_id: "cna-finance", source_attribution: "新聞社", representative_source: "財經", primary_domain: "finance",
    representative_url: "https://example.test/" + id, last_updated_at: now, published_at: now,
    verification_status: "single_source", lifecycle: "ongoing", ...changes
  };
}

test("精選分流科技、市場與國際，排除政黨口水與例行警報，保留實質政策", () => {
  const rows = [
    item("a", "晶片廠明年擴產", { unmodified: 1, summary: "不可顯示" }),
    item("b", "美股收高 待本週財報", { primary_domain: "technology" }),
    item("c", "朝野通過晶片出口管制法案", { country_code: "TW", primary_domain: "politics" }),
    item("d", "藍綠為台積電互批搶功", { country_code: "TW" }),
    item("e", "今彩開獎"),
    item("f", "Winter Storm Warning issued tonight", { primary_domain: "hazards" }),
    item("g", "Japan approves major defence spending boost", { primary_domain: "politics" }),
    item("h", "CVE-2026-1234 vulnerability", { primary_domain: "technology" }),
    item("i", "美股收高，待本週財報"),
    item("j", "新一代晶片", { representative_url: "https://example.test/a" }),
    item("k", "朝野為國防預算隔空互嗆", { country_code: "TW" })
  ];
  const highlights = selectHeadlines(rows, now);
  assert.deepEqual(highlights.map(h => h.id), ["a", "b", "c", "g"]);
  assert.equal(new Set(highlights.slice(0, 3).map(h => h.desk)).size, 3);
  assert.equal(highlights[0].source_attribution, "新聞社");
  assert.equal(highlights[0].summary, undefined);
  assert.equal(highlights[0].rights.requires_unmodified_display, true);
  assert.equal(highlights[1].primary_domain, "technology");
  assert.equal(highlights[1].desk, "finance");
  assert.equal(highlights[2].desk, "world");
  assert.deepEqual(selectHeadlines(rows.reverse(), now), highlights);
  const cyber = item("cyber", "Why cyber-attacks are rising", { primary_domain: "technology" });
  assert.equal(selectHeadlines([cyber], now)[0].desk, "technology");
});

test("國際報導可從不同語言比對同一政策，保留中文稿的逐字導言及各自的來源", () => {
  const intro = "（測試通訊社電）政府公布最新難民遣返政策，個案仍須審查。";
  const local = item("local", "英國准遣返部分敘利亞難民", {
    primary_domain: "politics", source_id: "cna-world", unmodified: 1, verbatim_lead: 1,
    summary: intro, independent_source_count: 1, evidence_count: 1
  });
  const wire = item("agency", "UK says some Syrian refugees could be deported", {
    primary_domain: "politics", source_id: "bbc-world-rss", source_attribution: "World news"
  });
  const [top, next] = selectHeadlines([wire, local], now, { summaries: {
    lookup() { assert.fail("Neither article allows model input"); }
  } });
  assert.equal(next, undefined);
  assert.equal(top.desk, "world");
  assert.equal(top.id, local.id);
  assert.deepEqual(top.summary_zh, { method: "publisher", text: intro, source_ids: [local.source_id] });
  assert.deepEqual(top.related_reports.map(r => r.event_id), [wire.id]);
  assert.equal(top.independent_source_count, 1);
  assert.equal(top.verification_status, "single_source");
});

test("延伸閱讀補足次要同題與可翻譯原件，不改首頁五則、重複事件或放寬時間限制", () => {
  const rows = [];
  for (const [primary_domain, title] of [["technology", "晶片產業"], ["politics", "外交談判"], ["finance", "美股財報"]]) {
    for (let i = 0; i < 12; i++) {
      rows.push(item(primary_domain + i, title + "專題報導" + i, {
        source_id: "daily" + i, publisher_key: "wire" + i, local_summary_allowed: 1, primary_domain
      }));
    }
  }
  rows.push(item("future", "晶片廠新投資", { local_summary_allowed: 1, published_at: "2026-12-20T00:00:00Z" }));
  const read = () => personalNewsroom({ newsroomCandidates: domain => rows.filter(r => r.primary_domain === domain) },
    () => ({ data: [], coverage: { status: "current" } }), now);
  const { highlights, more_reports: more } = read();
  assert.deepEqual(highlights, selectHeadlines(rows, now));
  assert.equal(highlights.length, 15);
  assert.equal(more.length, 12);
  assert.equal(new Set([...highlights, ...more].map(h => h.id)).size, 27);
  for (const desk of ["finance", "technology", "world"]) assert.equal(more.filter(h => h.desk === desk).length, 4);
  assert.ok(more.every(r => r.id !== "future" && r.rights.local_summary_allowed));
  rows.reverse();
  assert.deepEqual(read().more_reports, more);
});

test("較早的跨媒體配對可留在延伸閱讀，受限單篇不會因有同題而送模型", () => {
  const rows = Array.from({ length: 6 }, (_, i) => item("focus" + i, "AI 晶片科技專題" + i));
  for (const n of [1, 2]) {
    for (const source of ["one", "two"]) rows.push(item("pair" + n + source, "晶片實驗室發布第" + n + "號測試", {
      published_at: "2026-12-17T04:00:00.000Z", publisher_key: source, source_id: source, unmodified: 1
    }));
  }
  const { highlights, more_reports: more } = personalNewsroom({
    newsroomCandidates: domain => domain === "finance" ? rows : []
  }, () => ({ data: [], coverage: { status: "current" } }), now, { lookup() { assert.fail("restricted report"); } });
  assert.equal(highlights.filter(h => h.related_reports.length).length, 1);
  assert.equal(more.length, 1);
  assert.equal(more[0].related_reports.length, 1);
  assert.notEqual(more[0].id, highlights.find(h => h.related_reports.length).id);
});

test("同來源連發同一主題時先呈現不同國際事件，相關報導仍保留查證入口", () => {
  const rows = [
    item("a", "美國宣布出口管制清單"),
    item("b", "出口管制新規 專家談影響"),
    item("c", "兩國外交部同意重啟協商")
  ];
  const results = selectHeadlines(rows, now);
  assert.deepEqual(results.map(h => h.id), ["a", "c", "b"]);
});

test("超長、非公開連結或缺必要署名的單筆報導不會擠掉整份摘要", () => {
  const rows = [
    { representative_url: "https://example.test/" + "字".repeat(460) },
    { representative_url: "http://127.0.0.1/local" },
    { representative_url: "https://user@example.test/" },
    { representative_url: "https://private.local/article" },
    { source_attribution: null, unmodified: 1 },
    { source_attribution: " ", attribution_required: 1 },
    { source_attribution: " " }
  ].map((patch, i) => item(String(i), "美股" + i, patch));
  const picked = selectHeadlines(rows, now);
  assert.deepEqual(picked.map(r => r.id), ["6"]);
  assert.equal(picked[0].source_attribution, null);
});

test("兩種摘要都擋下未來與失效事件，空欄不補無關消息", () => {
  const future = "2026-12-20T13:00:00.000Z";
  const rows = [
    { last_updated_at: future }, { occurred_at: future }, { published_at: future },
    { published_at: "unknown" }, { last_updated_at: "2026-12-01T00:00:00Z" },
    { verification_status: "unverified" }, { verification_status: "disputed" },
    { verification_status: "retracted" }, { lifecycle: "cancelled" }, { lifecycle: "superseded" }
  ].map((patch, i) => item(String(i), "美股" + i, patch));
  assert.deepEqual(selectBriefEvents(rows, { now, presentation: "global", limit: 15 }).events, []);
  assert.deepEqual(selectHeadlines(rows, now), []);
  const one = Array.from({ length: 12 }, (_, i) => item(String(i), "半導體實驗室" + i));
  assert.equal(selectHeadlines(one, now).length, 5);
});

test("預告、到期未取得、已公布與前期修正分開處理，零值保留，日期精度不提升", () => {
  const indicator_id = "US_CPI_HEADLINE_YOY";
  const reference_period = "2026-11";
  const release = {
    id: "cpi", release_group: "cpi", country_code: "US", reference_period, status: "released",
    observations: [
      { indicator_id, reference_period: "2026-10", actual: 7 },
      { indicator_id, reference_period, actual: 0, display_semantics: { value_suffix: "%" } }
    ]
  };
  const calendar = () => ({
    data: [
      release,
      { id: "rate", release_group: "tw_cbc", country_code: "TW", scheduled_at: null, scheduled_date: "2026-12-17", status: "due", observations: [] },
      { ...release, id: "next", status: "scheduled" }
    ],
    coverage: { status: "partial" }
  });
  const { highlights, calendar: result } = personalNewsroom({ newsroomCandidates: () => [] }, calendar, now);
  assert.deepEqual(highlights, []);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.releases.map(r => [r.status, r.actual]), [["released", 0], ["due", null], ["scheduled", null]]);
  assert.equal(result.releases[0].value_suffix, "%");
  assert.equal(result.releases[1].scheduled_date, "2026-12-17");
  assert.equal(result.releases[1].scheduled_at, null);
});
