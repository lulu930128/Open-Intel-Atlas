import assert from "node:assert/strict";
import test from "node:test";
import { deriveRegionalRelevance } from "../src/atlasPromotion.js";
import { readerGeo, regionCodes, titleRegions } from "../src/documents/readerGeo.js";

test("reader extracts subject and regional title evidence even without structured locations", () => {
  for (const [title, regions] of [
    ["歐盟通膨降至3.7%", ["EU", "EUROPE"]],
    ["歐洲創投資金四分之三湧向AI", ["EUROPE"]],
    ["俄羅斯飛彈疑似侵犯芬蘭領空 歐盟譴責", ["RU", "FI", "EU", "EUROPE"]],
    ["大雪衝擊日本陸空交通", ["JP", "ASIA"]],
    ["美國政策間接衝擊日本", ["US", "N_AMERICA"]],
    ["秒飛日本！台中秘境成打卡熱點", ["TW", "ASIA"]],
    ["EU condemns Russian missiles entering Finnish airspace", ["EU", "RU", "FI", "EUROPE"]],
    ["米国と中国が協議、日本も参加", ["US", "N_AMERICA", "CN", "JP", "ASIA"]],
    ["한국과 일본의 반도체 투자", ["KR", "JP", "ASIA"]],
    ["欧洲央行降息", ["EUROPE"]],
    ["The software lets us fix a bug", []],
    ["台北秒飛日本！不用出國也能感受歐洲風情", ["TW", "ASIA"]],
    ["南亞科新開發平台中心啟用", []],
    ["今日本站新功能上線", []],
    ["日本の大雪、交通に影響", ["JP", "ASIA"]],
    ["日本語翻訳ツールを更新", []],
    ["台中韓國料理餐廳人氣高", ["TW", "ASIA"]],
    ["印度尼西亞遭遇洪災", ["ID", "ASIA"]]
  ]) {
    assert.deepEqual(titleRegions(title).sort(), [...regions].sort(), title);
    assert.deepEqual(readerGeo({ title }).directRegions.sort(), [...regions].sort(), title);
  }
});

test("reader expands normalized locations to their groups, never to sibling countries", () => {
  for (const [code, groups] of Object.entries({
    JP: ["ASIA"], TW: ["ASIA"], KR: ["ASIA"], CN: ["ASIA"], US: ["N_AMERICA"],
    DE: ["EUROPE"], EU: ["EUROPE"], BR: ["S_AMERICA"], NZ: ["OCEANIA"],
    EG: ["AFRICA", "MIDDLE_EAST"], AE: ["ASIA", "MIDDLE_EAST"]
  })) {
    const locationJson = JSON.stringify({ country_code: code, precision: "issuer" });
    assert.deepEqual(readerGeo({ locationJson }), { directRegions: [code, ...groups], relatedRegions: [] });
    for (const value of [code, ...groups]) assert.ok(regionCodes.has(value));
  }
  assert.equal(regionCodes.has("ZZ"), false);
});

test("reader separates documented direct and indirect targets; direct wins per matching code", () => {
  assert.deepEqual(readerGeo({
    title: "美國政策對日本的影響",
    affectedCountriesJson: [{ country_code: "JP", impact: "indirect", evidence_ref: "article §2" }]
  }), { directRegions: ["US", "N_AMERICA"], relatedRegions: ["JP", "ASIA"] });
  const result = readerGeo({
    locationJson: { country_code: "JP" },
    affectedCountriesJson: JSON.stringify([
      { country_code: "TW", impact: "indirect", evidence_ref: "article §1" },
      { country_code: "US", impact: "indirect", evidence_ref: "article §2" },
      { country_code: "US", impact: "direct", evidence_ref: "article §3" },
      { country_code: "TW", impact: "indirect", evidence_ref: "article §4" }
    ])
  });
  assert.deepEqual(result, { directRegions: ["JP", "ASIA", "US", "N_AMERICA"], relatedRegions: ["TW"] });
});

test("reader rejects opaque metadata, malformed evidence and implied geography", () => {
  const empty = { directRegions: [], relatedRegions: [] };
  for (const value of [undefined, null, "{}", "[", 42, { country_code: "ZZ" }, { label: "Japan" }]) {
    assert.deepEqual(readerGeo({ locationJson: value, affectedCountriesJson: value }), empty);
  }
  assert.deepEqual(readerGeo({
    title: "最新の技術情報", language: "ja", source_scope: "JP", publisher: "Japan Times",
    affectedCountriesJson: [
      null, "US", { iso3: "USA" }, { country_code: "US", impact: "direct", evidence_ref: "　 " },
      { country_code: "JP", impact: "indirect" }, { country_code: "TW", impact: "possible", evidence_ref: "ref" },
      { country_code: "TW", impact: "indirect", evidence_ref: "x".repeat(501) }
    ]
  }), empty);
});

test("reader honors event locations and only supported direct evidence from RegionalRelevance", () => {
  const doc = {
    id: "d", source_id: "s", authority_class: "official", source_countries: ["JP"],
    raw_metadata: { affected_countries: [{ country_code: "US", impact: "direct", evidence_ref: "§2" }] }
  };
  const locations = [{ country_code: "FR", precision: "country" }];
  const relevance = deriveRegionalRelevance({ locations }, [doc]).map(row => ({
    region_code: row.region_code, score: row.score,
    reason_codes_json: JSON.stringify(row.reason_codes), evidence_json: JSON.stringify(row.evidence)
  }));
  assert.deepEqual(readerGeo({ locations, relevance, supportingSources: [doc] }),
    { directRegions: ["FR", "EUROPE", "US", "N_AMERICA"], relatedRegions: [] });
  for (const supportingSources of [[], [{ id: "d", source_id: "wrong" }], [{ id: "other", source_id: "s" }]]) {
    assert.deepEqual(readerGeo({ locations, relevance, supportingSources }),
      { directRegions: ["FR", "EUROPE"], relatedRegions: [] });
  }
});
