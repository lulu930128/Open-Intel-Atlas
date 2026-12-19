import { setTimeout as delay } from "node:timers/promises";

// Keep the previous import surface for adapters and downstream clients.
export { taiwanReport, secReport } from "../../entities/equityReports.js";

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
