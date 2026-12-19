import test from "node:test";
import assert from "node:assert/strict";
import { companyBrief, disclosureLabels, guidance, newsGroups, relationships } from "../src/sources/finance/companyIntelligence.js";
import { taiwanReport } from "../src/sources/finance/equityReports.js";

function doc(id, title, summary) {
  const row = { id, title, summary, published_at: "2026-12-0" + id + "T00:00:00Z", source_id: "twse-material-info" };
  return { ...row, ...disclosureLabels(row), report: taiwanReport(row) };
}
function brief(data) {
  const disclosures = { data, freshness: { status: "current" }, pagination: {}, warnings: [] };
  return companyBrief({ disclosures, stock: {}, now: "2026-12-11T16:01:00Z", limit: 10,
    store: { companyNewsStories: () => [] } }).data;
}

test("outlooks compare only issuer ranges for the same period, never invent consensus", () => {
  const summary = "展望2026年第四季，預估營業收入為NT$4,800億元至5,300億元，預估毛利率介於4.35%至4.55%，預估EPS為NT$5.13元至5.81元。";
  const newest = doc(3, "財測更新", summary);
  const rows = brief([newest, doc(2, "財測", summary.replace("四", "三")), doc(1, "財測", summary.replace("5.13", "5.01"))]);
  const [outlook] = rows.find(s => s.section === "guidance").items;
  assert.equal(outlook.previous_document_id, 1);
  assert.equal(outlook.range_changes.eps.low_delta, 0.12);
  assert.equal(outlook.revenue.low, 4800);
  assert.equal(outlook.gross_margin.unit, "percent");
  assert.equal(outlook.consensus, null);
  assert.equal(guidance(doc(1, "未發布財測", summary)), null);
  assert.equal(guidance(doc(1, "撤回財測", summary)).eps, null);
  assert.equal(guidance(doc(1, "財測", summary + summary)).period, null);
});

test("Taipei dates distinguish a board schedule from evidence of occurrence", () => {
  const meeting = "董事會預計召開日期:115/12/123.預計提報董事會財務報告";
  const d = doc(1, "財報", meeting);
  const [row] = brief([d]).find(s => s.section === "calendar").items;
  assert.equal(row.timing, "today_time_unknown");
  assert.equal(row.calendar_days_until, 0);
  assert.equal(row.occurrence_confirmed, false);
  const revised = brief([doc(2, "取消財報董事會", meeting), d]).find(s => s.section === "calendar");
  assert.ok(revised.items.every(r => r.timing === "review_required"));
});

test("named counterparty and reprint evidence remain distinct from unsupported inference", () => {
  const a = doc(1, "停止與供應商往來", "主要買主或供應商名稱:Example Ltd 3.最近");
  const b = doc(2, a.title, a.summary.replace("Example Ltd", "某供應商"));
  const links = relationships({}, {}, [a, b], false);
  assert.equal(links.length, 1);
  assert.equal(links[0].status, "termination_notice");
  assert.equal(links[0].listing, null);
  const [group] = newsGroups([a,b], [{ document_id: 1, id: "story", status: "disputed" }]);
  assert.equal(group.originals.length, 2);
  assert.equal(group.originals[0].stories[0].status, "disputed");
  assert.equal(group.independent_confirmations, null);
});
