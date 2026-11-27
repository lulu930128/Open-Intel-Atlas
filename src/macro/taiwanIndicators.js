const agency = "https://www.stat.gov.tw";
export const taiwanGroups = {
  tw_prices: { name: "台灣消費者與生產者物價", host: "www.stat.gov.tw", source_id: "tw-dgbas-prices", period_kind: "month" },
  tw_gdp: { name: "台灣實質經濟成長", host: "www.stat.gov.tw", source_id: "tw-dgbas-gdp", period_kind: "quarter" },
  tw_cbc: { name: "中央銀行理監事會決議", host: "www.cbc.gov.tw", source_id: "tw-cbc-decision", period_kind: "event" }
};
for (const [key,group] of Object.entries(taiwanGroups)) {
  group.country_code = "TW";
  group.calendar_source_id = key === "tw_cbc" ? "tw-cbc-calendar" : "tw-dgbas-calendar";
}
taiwanGroups.tw_cbc.watch = {before_ms:0,after_ms:86400000,poll_ms:300000};
export const taiwanIndicators = [
  ["TW_CPI_YOY", "消費者物價總指數年增率", "tw_prices", "yoy", "NSA"],
  ["TW_PPI_YOY", "生產者物價總指數年增率", "tw_prices", "yoy", "NSA"],
  ["TW_GDP_YOY", "實質 GDP 年增率", "tw_gdp", "yoy", "NSA"],
  ["TW_GDP_SAAR", "實質 GDP 季增年率", "tw_gdp", "qoq_annualized", "SA"],
  ["TW_CBC_DISCOUNT_RATE", "重貼現率", "tw_cbc", "rate", "NA"],
  ["TW_CBC_SECURED_RATE", "擔保放款融通利率", "tw_cbc", "rate", "NA"],
  ["TW_CBC_SHORT_RATE", "短期融通利率", "tw_cbc", "rate", "NA"]
].map(([id,name,group,transformation,seasonal_adjustment]) => ({
  id,name,country_code:"TW",authority:group==="tw_cbc"?"CBC":"DGBAS",release_group:group,
  period_kind:taiwanGroups[group].period_kind,frequency:({month:"monthly",quarter:"quarterly",event:"event"})[taiwanGroups[group].period_kind],
  category:({tw_prices:"inflation",tw_gdp:"growth",tw_cbc:"monetary_policy"})[group],
  source_id:taiwanGroups[group].source_id,unit:"percent",transformation,seasonal_adjustment,
  official_url:group==="tw_cbc"?"https://www.cbc.gov.tw/tw/lp-357-1.html":agency
}));
