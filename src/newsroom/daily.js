import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { byline, canDisplay } from "../atlasNewsroom.js";

const DAY = 86400000;
const sec = ["sec-current-filings", "sec-issuer-submissions"];
const trade = ["federal-register", "us-trade-public-inspection", "ustr-press",
  "tw-trade-press", "white-house-actions", "white-house-statements"];
const beats = [
  ["台積電", "company:tw:22099131", ["twse-material-info"]],
  ["聯發科", "company:tw:84149961", ["twse-material-info", "mediatek-newsroom"]],
  ["NVIDIA", "company:sec:0001045810", [...sec, "nvidia-newsroom"]],
  ["AMD", "company:sec:0000002488", [...sec, "amd-newsroom"]],
  ["Intel", "company:sec:0000050863", [...sec, "intel-newsroom"]],
  ["ASML", "company:sec:0000937966", [...sec, "asml-press"]],
  ["出口管制", null, trade, /出口管制|輸出管制|制裁|實體清單|export (?:control|administration|restriction)|entity list|sanction|semiconductor/i],
  ["關稅與補貼", null, trade, /關稅|補貼|反傾銷|tariff|subsid|antidumping|countervailing|duties|section (?:232|301)|safeguard/i],
  ["央行決策", null, ["fed-board-press","fed-fomc-release","tw-cbc-decision","ecb-press","boj-news"],
    /貨幣政策|利率|理監事|monetary policy|interest rate|FOMC statement|金融政策/i]
];

export function stage(row) {
  if (row.source_id === "us-trade-public-inspection") return "公報預覽";
  if (row.source_id === "federal-register") {
    if (/proposed/i.test(row.federal_type)) return "擬議規則";
    return /^rule$/i.test(row.federal_type) ? "規則公布" : "公報刊登";
  }
  if (/更正|修正|correction|\/A - /i.test(row.title)) return "修訂";
  if (/財測|展望|guidance|outlook/i.test(row.title)) return "展望";
  if (/量產|試產|mass production/i.test(row.title)) return "投產線索";
  return sec.includes(row.source_id) ? "SEC 申報" : "官方發布";
}

export function track(store, now) {
  const since = new Date(Date.parse(now) - 31 * DAY).toISOString();
  const health = new Map(store.listSources().map(s => [s.id, s]));
  const seen = new Set();
  const cache = new Map();
  return beats.map(([name, company, sources, pattern]) => {
    const key = company || sources.join();
    if (!cache.has(key)) cache.set(key, store.dailyDocuments(company, sources, since, now));
    const docs = cache.get(key);
    const gaps = sources.filter(id => {
      const s = health.get(id);
      return !s?.enabled || (s.recovery && s.recovery.gap_status !== "none") || s.health?.status !== "healthy" || s.health?.freshness_status !== "current";
    });
    const reports = [];
    for (const row of docs) {
      if (!canDisplay(row) || (pattern && !pattern.test(row.title))) continue;
      if (sec.includes(row.source_id) && !/^(?:8-K|6-K|10-Q|10-K|20-F|40-F|DEF 14A)\b/i.test(row.title)) continue;
      const id = ["us-trade-public-inspection","federal-register"].includes(row.source_id) && row.external_id
        ? "fr:" + row.external_id : row.representative_url;
      if (seen.has(id)) continue;
      seen.add(id);
      reports.push({ ...byline(row), seen: row.first_seen_at, stage: stage(row) });
      if (reports.length === 3) break;
    }
    return { name, kind: company ? "company" : "policy", gaps, limited: false, reports };
  });
}

// A standalone editorial snapshot. The source connection remains read-only.
// Only the edition worker publishes, never a REST request.
export function dailyReader(store) {
  const dir = store.dbPath + ".editions";
  let cached, checked = 0;
  return ({ generated_at: now, data }) => {
    const time = Date.parse(now);
    const local = new Date(time + 8 * 3600000).toISOString().slice(0, 10);
    const cutoff = Date.parse(local + "T07:30:00+08:00");
    if (cached && time >= checked && time - checked < 300000 && !(checked < cutoff && time >= cutoff)) return cached;
    const topics = track(store, now);
    const prior = data.calendar.releases.filter(r => r.actual != null).flatMap(r => {
      const prev = store.priorReading(r.indicator_id, r.reference_period, now);
      return prev && Number.isFinite(prev.actual) ? [{ id: r.id, ...prev }] : [];
    });
    mkdirSync(dir, { recursive: true });
    const archive = [];
    for (let i = 0; i < 7; i++) {
      const date = new Date(cutoff + 8 * 3600000 - i * DAY).toISOString().slice(0, 10);
      const file = join(dir, date + ".json");
      if (!i && time >= cutoff && !existsSync(file)) {
        const reports = [];
        const urls = new Set();
        const add = (label, row, seen) => {
          if (!row || !seen || Date.parse(seen) <= time - DAY || urls.has(row.representative_url)) return;
          urls.add(row.representative_url);
          reports.push({ ...byline({ ...row, unmodified: row.rights.requires_unmodified_display }), seen, stage: label });
        };
        for (const desk of ["world","technology","finance"]) {
          const row = data.highlights.find(r => r.desk === desk);
          add(({ world:"國際", technology:"科技", finance:"市場" })[desk], row, row?.published_at || row?.last_updated_at);
        }
        for (const topic of topics) add(topic.name, topic.reports[0], topic.reports[0]?.seen);
        const tmp = file + "." + process.pid + ".tmp";
        writeFileSync(tmp, JSON.stringify({ at: now, reports, gaps: topics.filter(t => t.gaps.length).map(t => t.name) }));
        renameSync(tmp, file);
      }
      if (existsSync(file)) archive.push(JSON.parse(readFileSync(file, "utf8")));
    }
    checked = time;
    return cached = { at: now, topics, prior, archive };
  };
}
