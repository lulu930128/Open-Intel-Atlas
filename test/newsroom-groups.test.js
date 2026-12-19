import assert from "node:assert/strict";
import test from "node:test";
import { selectHeadlines } from "../src/atlasNewsroom.js";
import { groupReports, reportPublisher } from "../src/newsroom/storyGroups.js";

const at = hours => new Date(Date.parse("2026-07-03T06:00:00Z") + hours * 3_600_000).toISOString();
const article = (id, title, hours = 0, fields = {}) => Object.freeze({
  id, title, source_id: id, published_at: at(hours), ...fields
});
const ids = rows => groupReports(Object.freeze(rows)).map(group => group.map(row => row.id));
const pair = (first, second) => [
  article("a", first), article("b", second, 1)
];

test("groupReports preserves ranked originals, singleton rows, and independent evidence metadata", () => {
  const lead = article("first", "台積電在亞利桑那州興建 2 奈米晶圓廠", 0, {
    summary: "原文", unmodified: 1, verification_status: "single_source", independent_source_count: 1
  });
  const extra = article("third", "TSMC builds 2nm fab in Arizona", 4);
  const rows = [lead, article("second", "台北科技論壇開幕"), extra, article("fourth", "TSMC builds 2nm fab in Arizona!", -2)];
  const groups = groupReports(rows);
  assert.deepEqual(ids(rows), [["first", "third", "fourth"], ["second"]]);
  assert.equal(groups[0][0], lead);
  assert.equal(groups[0][1], extra);
  assert.equal(lead.independent_source_count, 1);
  assert.deepEqual(groupReports([]), []);
});

test("groupReports matches paraphrases and bilingual reports only with concrete shared facts", () => {
  for (const [left, right] of [
    ["輝達發表新一代 Blackwell AI 晶片", "Nvidia unveils Blackwell GPUs for AI"],
    ["OpenAI 推出 GPT-7，首度導入離線功能", "OpenAI launches GPT 7 model for offline use"],
    ["晶片巨頭美光與蘋果深化合作，供應記憶體", "Apple expands memory partnership with Micron"],
    ["聯準會降息一碼", "Fed cuts rates by 25 basis points"],
    ["俄烏交換戰俘", "Russia and Ukraine begin prisoner exchange"],
    ["以色列與哈瑪斯達成停火", "Israel and Hamas agree to ceasefire"],
    ["科技大會開幕，量子計算成今年焦點", "量子計算成今年焦點 科技大會開幕"],
    ["Supernova Labs unveils a new quantum processor at annual summit", "Supernova Labs unveils quantum processor at summit"],
    ["台積電宣布投資10億美元興建晶圓廠", "TSMC invests $1 billion in new fab"]
  ]) assert.deepEqual(ids(pair(left, right)), [["a", "b"]], left + " / " + right);
});

test("groupReports preserves currency signs without interpreting product hyphens as negatives", () => {
  const earnings = "TSMC reports quarterly earnings of ";
  assert.deepEqual(ids(pair(earnings + "USD-2", earnings + "USD2")), [["a"], ["b"]]);
  assert.deepEqual(ids(pair(earnings + "USD-2", earnings + "-2美元")), [["a", "b"]]);
  assert.deepEqual(ids(pair(earnings + "A$2", earnings + "US$2")), [["a"], ["b"]]);
  assert.deepEqual(ids(pair("OpenAI launches GPT-5 model", "OpenAI 推出 GPT 5 模型")), [["a", "b"]]);
  assert.deepEqual(ids(pair("Lab releases COVID-19 tests for industry", "Lab releases COVID 19 tests for industry")), [["a", "b"]]);
});

test("refugee policy coverage needs the same jurisdiction, affected group, stage and time", () => {
  const lead = "美政府准遣返部分索馬利亞難民，約2000人可能受影響";
  const other = "US says thousands of Somali refugees could be deported";
  assert.deepEqual(ids(pair(lead, other)), [["a", "b"]]);
  assert.deepEqual(ids(pair("英國允許遣返部分敘利亞難民", "UK confirms Syrian refugees may be deported")), [["a", "b"]]);
  for (const different of [
    "US weighs whether Somali refugees could be deported",
    "US proposes that Somali refugees could be deported",
    "US court blocks notice that Somali refugees could be deported",
    "US says Somali refugees were deported",
    "US says Somali refugees cannot be deported",
    "US says 800 Somali refugees could be deported",
    "UK says thousands of Somali refugees could be deported",
    "US says thousands of Afghan refugees could be deported",
    "US says Somali and Afghan refugees could be deported",
    "US and UK say Somali refugees could be deported",
    "美政府研議是否准遣返部分索馬利亞難民",
    "美政府不准遣返部分索馬利亞難民",
    "美政府未允許遣返部分索馬利亞難民",
    "美政府已遣返部分索馬利亞難民"
  ]) assert.deepEqual(ids(pair(lead, different)), [["a"], ["b"]], different);
  assert.deepEqual(ids([article("a", lead), article("b", other, 13)]), [["a"], ["b"]]);
  assert.deepEqual(ids(pair(other, other.replace("Somali", "Sudanese"))), [["a"], ["b"]]);
});

test("same topic is insufficient when actors, actions, dates, direction or figures conflict", () => {
  for (const [left, right] of [
    ["台積電在亞利桑那州興建 2 奈米晶圓廠", "台積電在德州興建 2 奈米晶圓廠"],
    ["台積電宣布台南廠量產2奈米晶片", "台積電宣布高雄廠量產2奈米晶片"],
    ["台積電在亞利桑那州興建 2 奈米晶圓廠", "三星在亞利桑那州興建 2 奈米晶圓廠"],
    ["台積電公布第一季財報", "台積電大舉裁員"],
    ["輝達發表新一代 AI 晶片 RTX 6000", "輝達發表新一代 AI 晶片 RTX 5000"],
    ["Nvidia launches H200 chip for cloud servers", "Nvidia launches B200 chip for cloud servers"],
    ["Nvidia plans to launch H200 chip in Asia", "Nvidia launches H200 chip in Asia"],
    ["TSMC invests $10 million in new chip factory", "TSMC invests $10 billion in new chip factory"],
    ["台積電宣布在美國建廠投資80億美元", "台積電宣布在美國建廠投資80億日圓"],
    ["台股收盤上漲 投資人聚焦科技股", "美股收盤上漲 投資人聚焦科技股"],
    ["美股收盤上漲 市場聚焦科技股走勢", "美股收盤下跌 市場聚焦科技股走勢"],
    ["美股開盤上漲 市場聚焦科技股走勢", "美股收盤上漲 市場聚焦科技股走勢"],
    ["聯準會降息一碼", "Fed raises rates by 25 basis points"],
    ["俄烏結束新一輪停火談判", "俄烏達成新一輪停火協議"],
    ["俄烏達成停火協議", "俄烏違反停火協議"],
    ["俄烏宣布停火今天生效", "俄烏宣布停火今天失效"],
    ["美國對中國晶片出口管制正式生效", "美國解除對中國晶片出口管制"],
    ["US introduces export controls on Chinese chips", "US lifts export controls on Chinese chips"],
    ["Ukraine and Russia agree to ceasefire", "Ukraine and Russia ceasefire expires"],
    ["Ukraine attacks Russian refinery near Rostov", "Ukraine attacks Russian refinery near Saratov"],
    ["Ukraine and Russia exchange prisoners", "Ukraine and Russia agree to a ceasefire"],
    ["Orchid unveils AI processor for cloud servers", "Riverstone unveils AI processor for cloud servers"],
    ["中東情勢持續緊張", "中東地區局勢升溫"]
  ]) assert.deepEqual(ids(pair(left, right)), [["a"], ["b"]], left + " / " + right);
});

test("canonical evidence with contradictory facts is excluded from bylines and both kinds of summary", () => {
  const lead = article("daily", "台積電宣布赴美國亞利桑那州投資20億美元興建晶圓廠", 0, {
    primary_domain: "technology", evidence_count: 6, independent_source_count: 2, last_updated_at: at(0),
    representative_url: "https://example.org/daily", representative_source: "Daily", verification_status: "single_source"
  });
  const other = (id, title, fields) => ({
    id: lead.id, source_id: id, representative_source: id, representative_url: "https://example.org/" + id,
    published_at: at(-1), title, ...fields
  });
  const conflictingTitle = lead.title.replace("20億", "80億");
  const store = { newsroomEvidence: () => [
    other("wire", conflictingTitle, { verbatim_lead: 1, source_attribution: "Wire", unmodified: 1,
      summary: "台積電宣布將在亞利桑那州投資80億美元興建晶圓廠。" }),
    other("press", conflictingTitle, { local_summary_allowed: 1 }),
    other("archive", lead.title, { published_at: at(-48) }),
    other("unconfirmed", lead.title, { published_at: null }),
    other("lab", lead.title, { local_summary_allowed: 1 })
  ] };
  const calls = [];
  const summaries = { lookup(inputs) { calls.push(inputs.map(i => i.source_id)); } };
  const [top] = selectHeadlines([lead], at(0), { store, summaries });
  assert.deepEqual(top.related_reports.map(r => r.source_id), ["lab"]);
  assert.deepEqual(calls, [["lab"]]);
  assert.equal(top.summary_zh, undefined);
  assert.equal(top.evidence_count, 6);
  assert.equal(top.independent_source_count, 2);
});

test("a supporting document must also agree with the other publishers already shown", () => {
  const lead = article("daily", "美國公布對中國晶片出口管制細節", 0, {
    primary_domain: "politics", evidence_count: 3, last_updated_at: at(0), verification_status: "single_source",
    representative_url: "https://example.org/daily", representative_source: "Daily"
  });
  const support = (source_id, title) => ({
    id: lead.id, source_id, title, published_at: at(-1), representative_source: source_id,
    representative_url: "https://example.org/" + source_id
  });
  const store = { newsroomEvidence: () => [
    support("lifted", "美國解除對中國晶片出口管制"),
    support("first", "美國將20家企業列入晶片出口管制清單"),
    support("second", "美國將80家企業列入晶片出口管制清單")
  ] };
  const [top] = selectHeadlines([lead], at(0), { store });
  assert.deepEqual(top.related_reports.map(r => r.source_id), ["first"]);
});

test("publisher aliases and shared publication channels cannot inflate a group", () => {
  const title = "台股收盤上漲 投資人聚焦科技股";
  const a = article("a", title, 0, { publisher_key: "www.bbc.com" });
  const b = article("b", title, 0, { publisher_key: "bbc.co.uk" });
  assert.equal(reportPublisher(a), reportPublisher(b));
  assert.equal(reportPublisher({ source_id: "cna-finance" }), reportPublisher({ publisher_key: "cna.com.tw" }));
  assert.equal(reportPublisher({ representative_url: "https://WWW.Example.com/story" }), "example.com");
  assert.equal(reportPublisher({}), "");
  assert.deepEqual(ids([a, b]), [["a"], ["b"]]);
  const shared = { representative_url: "https://example.test/shared-link" };
  assert.deepEqual(ids([article("a", title, 0, shared), article("b", title, 0, shared)]), [["a"], ["b"]]);
  assert.deepEqual(ids([article("one", title, 0, { source_id: "federal-register", publisher_key: "agency:1" }),
    article("two", title, 0, { source_id: "federal-register", publisher_key: "agency:2" })]), [["one"], ["two"]]);
});

test("invalid times, different market dates and disconnected time chains stay separate", () => {
  const title = "兩國代表就海上救援聯合簽署備忘錄";
  assert.deepEqual(ids([article("a", title, 0), article("b", title, 24), article("c", title, 48)]),
    [["a", "b"], ["c"]]);
  assert.deepEqual(ids([article("a", title), article("b", title, -18), article("c", title, 18)]),
    [["a", "b"], ["c"]]);
  assert.deepEqual(ids([article("a", title), article("b", title, 0, { published_at: "invalid" })]), [["a"], ["b"]]);
  const close = "台股收盤上漲 市場聚焦科技股走勢";
  assert.deepEqual(ids([article("a", close, 9), article("b", close, 10)]), [["a"], ["b"]]);
  assert.deepEqual(ids([article("a", close), article("b", close, 24)]), [["a"], ["b"]]);
});

test("large recurring subject batches keep every original row and never join different numbers", () => {
  const rows = Array.from({ length: 960 }, (_, i) => article(String(i), "台積電宣布投資 " + (i + 1) + " 億美元興建晶圓廠"));
  assert.deepEqual(groupReports(rows), rows.map(row => [row]));
});
