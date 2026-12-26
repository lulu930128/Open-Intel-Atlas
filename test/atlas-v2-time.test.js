import assert from "node:assert/strict";
import test from "node:test";
import { newsTime, eventTimeMarkup } from "../public/newsroomTime.js";

const now = Date.parse("2026-10-26T00:00:00Z");
test("future source publication keeps its original timestamp with an explicit data warning", () => {
  const value = "2026-11-05T00:00:00Z";
  const html = newsTime(value, "發布", { now });
  assert.ok(html.includes(`datetime="${value}"`));
  assert.match(html, /來源時間在未來，待核對/);
  assert.doesNotMatch(html, /未來事件日期/);
});
test("event date never stands in for missing update time", () => {
  const html = eventTimeMarkup({ occurred_at: "2026-11-05T00:00:00Z" }, { now });
  assert.match(html, /更新時間未提供/);
  assert.match(html, /未來事件日期；不代表已發生/);
  assert.doesNotMatch(html, /來源時間在未來/);
});
test("invalid and absent dates remain unknown without inventing now", () => {
  for (const value of [null, "", "bad-date"]) assert.equal(newsTime(value, "發布", { now }), "<span>發布時間未提供</span>");
});
test("valid historical update and event timestamps stay separate", () => {
  const html = eventTimeMarkup({ last_updated_at: "2026-10-25T12:00:00Z", occurred_at: "2026-10-24T12:00:00Z" }, { now });
  assert.equal((html.match(/<time /g) || []).length, 2);
  assert.match(html, /更新/);
  assert.match(html, /事件/);
  assert.doesNotMatch(html, /date-warning/);
});
test("time labels escape source markup", () => {
  assert.doesNotMatch(newsTime("2026-10-25T00:00:00Z", '<img onerror="alert(1)">', { now }), /<img/);
});

test("future CAP effectiveness is labelled separately from an already issued alert", () => {
  const html = eventTimeMarkup({ representative_document_id: "doc:tw-ncdr-active-cap-alerts:1",
    last_updated_at: "2026-12-21T06:04:59Z", occurred_at: "2026-12-21T09:00:14Z" },
  { now: Date.parse("2026-12-21T08:00:00Z") });
  assert.match(html, /更新/);
  assert.match(html, /預定生效/);
  assert.doesNotMatch(html, /來源時間在未來/);
});
