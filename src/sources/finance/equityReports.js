import { setTimeout as delay } from "node:timers/promises";

const noEstimate = {
  consensus: null, surprise: null, surprise_reason: "no_licensed_pre_release_estimate"
};

function rocDate(value) {
  const parts = /^(\d{3})\/(\d\d?)\/(\d\d?)$/.exec(value || "");
  if (!parts) return null;
  const date = [Number(parts[1]) + 1911, parts[2].padStart(2, "0"), parts[3].padStart(2, "0")].join("-");
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : null;
}

function numberField(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  const value = matches.length === 1 && matches[0][1];
  if (!value || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
  const n = Number(value.replaceAll(",", ""));
  return Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null;
}

// Only extract explicitly labelled fields in the exchange disclosure. Never
// infer meeting completion, a quarterly EPS, or a forecast from a headline.
export function taiwanReport(document) {
  if (!["twse-material-info", "tpex-material-info"].includes(document.source_id)) return null;
  const text = (document.summary || "").normalize("NFKC").replace(/\s+/g, "");
  const title = document.title || "";
  const board = text.match(/董事會預計召開日期:(\d{3}\/\d\d?\/\d\d?)3\.預計提報董事會/);
  if (board && rocDate(board[1]) && /財務報告|財報|自結財務/.test(text)) {
    return { kind: "results_board_meeting", stated_time: rocDate(board[1]), precision: "date",
      time_zone: "Asia/Taipei", status: /取消/.test(title) ? "cancelled" : /延期|延後/.test(title) ? "postponed"
        : /更正|變更/.test(title) ? "revised" : "announced" };
  }
  const meeting = text.match(/召開法人說明會之日期:(\d{3}\/\d\d?\/\d\d?)2\.召開法人說明會之時間:(\d\d?)時(\d\d?)分3\./);
  if (meeting && rocDate(meeting[1]) && +meeting[2] < 24 && +meeting[3] < 60 && !/多場|多次|詳說明/.test(title)) {
    const local = rocDate(meeting[1]) + "T" + meeting[2].padStart(2, "0") + ":" + meeting[3].padStart(2, "0") + ":00+08:00";
    const status = /取消/.test(title) ? "cancelled" : /延期|延後/.test(title) ? "postponed" : /更正|變更/.test(title) ? "revised" : "announced";
    return { kind: "investor_conference", status, stated_time: local, time_zone: "Asia/Taipei", precision: "minute" };
  }
  const period = text.match(/報導期間起訖日期[^:]{0,40}:(\d{3}\/01?\/01?)~(\d{3}\/\d\d?\/\d\d?)4\./);
  const start = rocDate(period?.[1]), end = rocDate(period?.[2]);
  if (!start || !end || start.slice(0, 4) !== end.slice(0, 4) || !/-(03-31|06-30|09-30|12-31)$/.test(end)) return null;
  const revenue = numberField(text, /4\.1月1日累計至本期止營業收入\(仟元\):(.{1,24}?)5\.1月1日/g);
  const eps = numberField(text, /10\.1月1日累計至本期止基本每股盈餘\(損失\)\(元\):(.{1,20}?)11\.期末/g);
  if (revenue === null && eps === null) return null;
  return { kind: "financial_report", period_basis: "year_to_date", start, end, revision: /更正|重編/.test(title),
    revenue, revenue_unit: "TWD_thousands", eps, eps_basis: "basic", eps_unit: "TWD/shares", ...noEstimate };
}

const concepts = [
  ["eps", "EarningsPerShareDiluted", "USD/shares"],
  ["revenue", "RevenueFromContractWithCustomerExcludingAssessedTax", "USD"]
];

export async function loadSecConcepts(cik, http, userAgent, filings = []) {
  const fetches = [], metrics = [];
  const requests = [...concepts];
  for (const [key, tag, unit] of requests) {
    await delay(500);
    const url = "https://data.sec.gov/api/xbrl/companyconcept/CIK" + cik + "/us-gaap/" + tag + ".json";
    const response = await http.getJson(url, { userAgent, conditional: false, retries: 0, archiveCompleteArtifact: true });
    const data = response.data;
    if (String(data?.cik).padStart(10, "0") !== cik || data.taxonomy !== "us-gaap" || data.tag !== tag
        || !Array.isArray(data.units?.[unit])) throw new Error("SEC concept identity or units mismatch");
    fetches.push(response);
    metrics.push({ key, tag, unit, url, rows: data.units[unit] });
    if (key === "revenue" && tag !== "Revenues" && filings.length
        && !data.units[unit].some(row => filings.some(f => f.accession === row.accn))) {
      metrics.pop();
      requests.push(["revenue", "Revenues", "USD"]);
    }
  }
  return { fetches, metrics };
}

export function secReport(filing, metrics) {
  if (!/^10-[QK](?:\/A)?$/.test(filing.form) || !filing.report_date) return null;
  const annual = filing.form.startsWith("10-K");
  const report = { kind: "financial_report", period_basis: annual ? "annual" : "quarter",
    end: filing.report_date, revision: filing.amendment, eps_basis: "diluted", taxonomy: "us-gaap", ...noEstimate };
  for (const { key, tag, unit, url, rows } of metrics) {
    const matches = rows.filter(row => {
      const days = (Date.parse(row.end) - Date.parse(row.start)) / 86400000 + 1;
      return row.accn === filing.accession && row.form === filing.form && row.end === filing.report_date
        && row.filed === filing.filing_date && Number.isFinite(row.val) && Number.isInteger(row.fy)
        && (annual ? row.fp === "FY" && days >= 350 && days <= 380 : /^Q[1-3]$/.test(row.fp) && days >= 80 && days <= 100);
    });
    if (matches.length !== 1) return null;
    const [row] = matches;
    if (report.start && (report.start !== row.start || report.fiscal_year !== row.fy || report.fiscal_period !== row.fp)) return null;
    Object.assign(report, { start: row.start, fiscal_year: row.fy, fiscal_period: row.fp,
      [key]: row.val, [key + "_unit"]: unit, [key + "_concept"]: tag, [key + "_url"]: url });
  }
  return report.start && report.eps != null && report.revenue != null ? report : null;
}
