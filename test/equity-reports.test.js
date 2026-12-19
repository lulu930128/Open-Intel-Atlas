import test from "node:test";
import assert from "node:assert/strict";
import { loadSecConcepts, secReport, taiwanReport } from "../src/sources/finance/equityReports.js";
import { buildPublisherMatcher } from "../src/entities/companyNewsRelevance.js";
import { taiwanIssuerNews } from "../src/sources/finance/usIssuerNews.js";

test("exchange disclosure reports preserve cumulative units, basic EPS, zero and absent estimates", () => {
  const doc = { source_id: "twse-material-info", title: "更正財報",
    summary: "3.財務報告或年度自結財務資訊報導期間 起訖日期(XXX/XX/XX~XXX/XX/XX):115/01/01~115/09/30 " +
    "4.1月1日累計至本期止營業收入(仟元):1,234 5.1月1日累計 10.1月1日累計至本期止基本每股盈餘(損失) (元):0 11.期末總資產" };
  const r = taiwanReport(doc);
  assert.deepEqual([r.start, r.end, r.period_basis, r.revenue, r.revenue_unit, r.eps, r.eps_basis, r.revision, r.surprise],
    ["2026-01-01","2026-09-30","year_to_date",1234,"TWD_thousands",0,"basic",true,null]);
  assert.equal(taiwanReport({...doc, summary: doc.summary.replace("1,234", "12,34")}).revenue, null);
  assert.equal(taiwanReport({...doc, summary: doc.summary.replace("09/30", "09/31")}), null);
  assert.equal(taiwanReport({...doc, source_id: "cna-finance"}), null);
});

test("conference statements are announcements with a timezone and never imply attendance", () => {
  const doc = { source_id: "tpex-material-info", title: "延期召開",
    summary: "1.召開法人說明會之日期：115/12/31 2.召開法人說明會之時間：9 時 05 分 3.地點" };
  assert.equal(taiwanReport(doc).stated_time,"2026-12-31T09:05:00+08:00");
  assert.equal(taiwanReport(doc).status,"postponed");
  assert.equal(taiwanReport({...doc, title: "取消"}).status,"cancelled");
  assert.equal(taiwanReport({...doc, summary:doc.summary.replace("9 時","24 時")}),null);
});

test("SEC fact join requires same accession, exact period and fiscal year, excluding YTD and competing facts", async () => {
  const filing = { form:"10-Q", accession:"A", report_date:"2026-09-30", filing_date:"2026-11-01" };
  const row = { accn:"A", start:"2026-07-01", end:filing.report_date, filed:filing.filing_date, form:"10-Q", fy:2027, fp:"Q1", val:-1 };
  const http = { async getJson(url) {
    const tag = url.split("/").at(-1).split(".")[0];
    const facts = tag === "Revenues" ? [{...row,val:200}, {...row,start:"2026-01-01",val:400}]
      : tag === "EarningsPerShareDiluted" ? [row] : [{...row,accn:"B"}];
    return {data:{cik:1, taxonomy:"us-gaap", tag, units:{[tag === "EarningsPerShareDiluted" ? "USD/shares":"USD"]:facts}}};
  }};
  const {metrics,fetches} = await loadSecConcepts("0000000001", http, "fixture", [filing]);
  assert.equal(fetches.length,3);
  const r = secReport(filing,metrics);
  assert.deepEqual([r.revenue,r.revenue_concept,r.eps,r.fiscal_year,r.surprise],[200,"Revenues",-1,2027,null]);
  assert.equal(secReport({...filing,form:"10-Q/A"},metrics),null);
  metrics[1].rows[0].fy = 2026;
  assert.equal(secReport(filing,metrics),null);
  metrics[1].rows.push({...row});
  assert.equal(secReport(filing,metrics),null);
});

test("publisher requires unambiguous title evidence and issuer feeds reject off-site links", async () => {
  const rows = ["短名","上市公司甲","重複公司","重複公司"].map((alias,i)=>({alias,scope:"TWSE",symbol:String(1000+i),issuer:"company"}));
  const match = buildPublisherMatcher({ db:{prepare:()=>({all:()=>rows})}, resolveStockNewsIdentity:()=>({stock:{company_id:"company"}}) });
  assert.equal(match("短名與重複公司").length,0);
  assert.equal(match("短名（1000）").length,1);
  assert.equal(match("上市公司甲發表產品")[0].identifier.value,"1001");
  const source = taiwanIssuerNews[0];
  const http = { getText: async () => ({data:"<rss><channel><item><title>Company</title><link>https://other.test/news</link></item></channel></rss>"}) };
  await assert.rejects(source.run({source,http,now:()=>new Date().toISOString()}),/issuer-owned/);
});
