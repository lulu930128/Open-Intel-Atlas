import test from "node:test";
import assert from "node:assert/strict";
import { classifyTopics } from "../src/atlasTopics.js";
import { categoryCodes, readerCategories, readerEligible } from "../src/documents/readerCategories.js";

function categories(title, fields = {}) {
  const doc = { title, ...fields };
  return readerCategories(doc, classifyTopics(doc).topics);
}

test("reader recognises version changes and AI papers without needing event eligibility", () => {
  for (const [title, product] of [
    ["GPT-6.3 is here"], ["Codex CLI Release: 0.180.0"],
    ["Structured outputs change on Claude Opus 5.6"],
    ["Projects can now message each other", "Claude"],
    ["Stable v1.2", "Gemini API"], ["AI 推論成本減半"]
  ]) {
    assert.deepEqual(categories(title, { product, documentType:"official_statement" }), ["ai","technology"], title);
  }
  assert.deepEqual(categories("Retrieval across sessions", {
    sourceId:"arxiv-ai", documentType:"research"
  }), ["ai","science"]);
  assert.deepEqual(categories("Stable v1.2"), []);
  assert.deepEqual(categories("Taiwan Capital Credit"), []);
});

test("reader categories overlap in R4 order and cover all desks", () => {
  const covered = new Set();
  for (const [title, expected] of [
    ["日本與韓國啟動跨境晶片研發計畫", ["technology","semiconductor"]],
    ["美歐重啟關稅談判", ["finance","politics","international"]],
    ["歐洲議會討論人工智慧模型的透明度要求", ["ai","technology","politics"]],
    ["南美洲天文台公開新一批星系觀測資料", ["science"]],
    ["日本沿岸強震後，部分交通路線暫停營運", ["society","hazards"]]
  ]) {
    assert.deepEqual(categories(title), expected, title);
    for (const code of expected) covered.add(code);
  }
  assert.deepEqual(covered, categoryCodes);
  assert.deepEqual(categories("Release", { summary:"Foundry capacity" }), ["technology","semiconductor"]);
});

test("lead eligibility reuses newsroom display and attribution rules", () => {
  const doc = {
    sourceId:"openai-changelog", sourceName:"OpenAI", sourceAttribution:"OpenAI",
    title:"CLI release", url:"https://developers.openai.com/codex/changelog",
    rightsJson: JSON.stringify({ attribution_required:true, requires_unmodified_display:true, local_summary_allowed:false })
  };
  assert.equal(readerEligible(doc), true);
  for (const bad of [
    { sourceAttribution:null }, { url:"http://localhost/page" }, { title:"" },
    { rightsJson: { license_url:"https://example.com" } }, { sourceId:"osv-dev" },
    { sourceId:"sec-current-filings" }, { sourceId:"sec-issuer-submissions" }, { sourceId:"cisa-kev" }
  ]) assert.equal(readerEligible({ ...doc, ...bad }), false, JSON.stringify(bad));
});
