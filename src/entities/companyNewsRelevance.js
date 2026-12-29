import { createHash } from "node:crypto";
import { cleanText } from "../core/utils.js";
import { normalizeEntityText } from "./normalize.js";

export const NEWS_MATCH_VERSION = "yahoo-content-identity-v1";
export const NEWS_SOURCE = "yahoo-tw-stock-news";

// Short Chinese names are also ordinary words. Never expand an industry
// keyword into a company. Require a local issuer cue or an adjacent ticker.
const commonWords = new Set("世界 統一 大同 中華 南亞 東方 中國 台灣 臺灣 大眾 大成 台南 國產 建國 第一 中央 聯合 精英 新興 安心 成功 全國 新光 中興 和平 日月 開發 高端 亞太 東南 大地 正道 健康 三商 全家 永續 合一 國際 未來 友好 文化 大量 更正 光明 華南 長春 大山 生活 安全 中美 中日 中環 東海 中聯 亞光 長期 先進 聯發 通用 聯邦 大展 大統 新世紀 中信 世紀 民生 東北 國光 國泰 中正".split(" "));
const issuerCue = /^(?:股價|股票|股利|股息|股東|股臨會|股漲|股跌|股轉|法說|董事|董座|總經理|執行長|創辦人|財報|營收|獲利|毛利|每股|盈餘|配息|除權|除息|增資|減資|庫藏股|盤中|收盤|漲停|跌停|漲逾|跌逾|擴產|擴廠|接單|訂單|出貨|投資|宣布|宣佈|發布|發表|推出|研發|攜手|聯手|進軍|參展|出席|參加|回應|證實|澄清|否認|暫停|看好|看旺|拿下|取得|簽約|併購|收購|Q[1-4]|EPS|ADR|[0-9]+月營收|第[一二三四1-4]季)/i;
const contextCue = /(?:財報|個股|焦點股|熱門股|概念股|集團|子公司|供應商|代工廠|大廠|晶圓廠|面板廠|品牌廠|航運股|買超|賣超|調升|調降|加碼|持有|看好|點名|入股|收購|投資|攜手|聯手|轉單|董事長|董事會)[\s》」】︰:、]*$/u;

// Some official short names also denote a metropolitan area. Keep a
// second issuer occurrence or explicit ticker even in a weather story.
export const metroAliases = ["台北","桃園","台中","台南","高雄","新竹"].map(city => "大" + city);
export function metropolitanUsage(title, name) {
  if (!title || !metroAliases.includes(name)) return false;
  const parts = title.normalize("NFKC").split(name);
  if (parts.length < 2) return false;
  const weather = /氣象|氣溫|低溫|降雨|大雨|陣雨|偶雨|晴時|陰天|冷氣團|冷空氣|季風|寒流|颱風|降溫|高溫特報/;
  return parts.slice(1).every((after, i) => {
    if (/^\s*\(\s*\d{4,6}\s*\)/.test(after) || /\(\d{4,6}\)\s*$/.test(parts[i])) return false;
    if (/^(?:地區|都會區|生活圈|都會圈|盆地|山區|市區|沿海|近郊)/.test(after)) return true;
    return weather.test(title) && /^(?:[、及與和，, \s]|今|明|有|轉|降|氣溫|高溫|低溫|雨|冷|$)/.test(after) &&
      !issuerCue.test(after.trimStart()) && !contextCue.test(parts[i]);
  });
}

function nameEvidence(text, name, row, names) {
  if (metropolitanUsage(text, name)) return null;
  let start = -1;
  while ((start = text.indexOf(name, start + 1)) >= 0) {
    const before = text.slice(0, start), after = text.slice(start + name.length);
    const adjacent = /^\s*\(\s*(\d{4,6})\s*\)/.exec(after);
    if (adjacent && adjacent[1] !== row.symbol) continue;
    if (adjacent || before.trimEnd().endsWith("(" + row.symbol + ")")) return "explicit_ticker";
    // Do not match a shorter alias inside another listed company's name.
    let shadowed = false;
    for (let left = Math.max(0, start - 9); left <= start && !shadowed; left++) {
      for (let right = start + name.length; right <= Math.min(text.length, left + 10); right++) {
        if (right - left > name.length && names.has(text.slice(left, right))) { shadowed = true; break; }
      }
    }
    if (shadowed) continue;
    if (/(受邀|參加|出席|參與)$/.test(before) && /^(?:券|證券)?(?:所)?(?:舉辦|主辦|召開)/.test(after)) continue;
    // A convening action and a named corporate meeting establish an issuer
    // even when the date or fiscal period separates the two.
    if (/(?:^|【公告】|[：:])$/u.test(before.trimEnd()) &&
        /^\s*(?:將|擬|預計)?召開[0-9０-９年月日度第季次上半下.\/\s-]{0,16}(?:法人說明會|法說會|董事會|股東(?:常|臨時)?會)/u.test(after))
      return "issuer_context";
    if (commonWords.has(name)) {
      if (/^(?:法說會|董事長|股東會|股價|月營收|除息|漲停|跌停|股份有限公司)/.test(after)) return "issuer_context";
      continue;
    }
    if (name.length >= 3) return "canonical_name_or_alias";
    const following = after.replace(/^\s*(?:首次|首度|主動|正式|今年|明年|今日|去年|最新|同步|將|再|已|擬|今|昨|正|也|將於|將在|傳|急|大幅|可望|重磅){0,3}\s*/, "");
    // A cue before the name cannot establish where it ends (攜手海灣繪本館).
    const independent = !after || /^[^\p{Script=Han}]|^(?:與|及|和|等|集團|公司|股份|同步|將|擬|獲|今年|去年|本季|上季)/u.test(after);
    if (issuerCue.test(following.replace(/^公布/, "")) || (contextCue.test(before) && independent)) return "issuer_context";
    if ((!before || /[：:》【「、，\s]$/.test(before)) && /^[:：]/.test(after) &&
        /財報|股|訂單|營收|伺服器|資本支出|出貨|晶片|供應鏈|投資/.test(after)) return "issuer_context";
    // A coordinated list of listed issuers with a common business predicate.
    const list = /^(?:[、與及和][\p{Script=Han}]{2,10})+/u.exec(after)?.[0];
    if (list && /擴產|出貨|營收|股價|訂單|漲停|買超|賣超|上漲|下跌/.test(text) &&
        [...names.keys()].some(other => other !== name && list.startsWith(list[0] + other) && names.get(other))) return "issuer_list";
  }
  return null;
}

export function buildPublisherMatcher(store, sourceId = "cna-finance") {
  const rows = store.db.prepare(
    "SELECT a.alias, t.scope, t.normalized_value symbol, r.from_entity_id issuer, " +
    "a.valid_from af,a.valid_to at_end,r.valid_from rf,r.valid_to rt,t.valid_from tf,t.valid_to tt FROM entity_aliases a " +
    "JOIN entity_relations r ON r.from_entity_id=a.entity_id AND r.status='active' AND r.relation_type='listed_as' " +
    "JOIN entity_identifiers t ON t.entity_id=r.to_entity_id AND t.namespace='ticker' AND t.status='active' " +
    "WHERE a.status='active' AND t.scope IN ('TWSE','TPEX') AND a.source_id=t.source_id"
  ).all();
  const names = new Map();
  for (const row of rows) {
    if (!/^\p{Script=Han}{2,10}$/u.test(row.alias)) continue;
    names.set(row.alias, names.has(row.alias) ? null : row);
  }
  if (!names.size) return null;
  const matchTitle = title => {
    const text = cleanText(title, 1000).normalize("NFKC");
    const hints = [];
    for (const [name, row] of names) {
      if (!row || !text.includes(name)) continue;
      const evidence = nameEvidence(text, name, row, names);
      if (!evidence) continue;
      const identifier = { namespace: "ticker", authority: row.scope, scope: row.scope, value: row.symbol };
      if (store.resolveStockNewsIdentity(row.scope, row.symbol).stock?.company_id !== row.issuer) continue;
      if (hints.some(hint => hint.identifier.scope === row.scope && hint.identifier.value === row.symbol)) continue;
      hints.push({ identifier, company_id: row.issuer, matched_text: name, role: "mentioned", confidence: evidence.startsWith("issuer_") ? 0.8 : 0.9,
        provenance: { source_id: sourceId, validator: "publisher-title-v2", matches: [{ field: "title", text: name, kind: evidence }] } });
    }
    return hints;
  };
  // A change in the effective catalogue (including a formerly unique name
  // becoming ambiguous) needs a new pass. Snapshot timestamps alone do not.
  matchTitle.revision = createHash("sha256").update(JSON.stringify(
    ["publisher-review-3", [...names].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)]
  )).digest("hex");
  return matchTitle;
}

export function buildTargetIdentityContext(store, target) {
  const id = target.identifier || {};
  const security = store.findEntityByIdentifier({ namespace: "ticker", authority: id.authority,
    scope: id.scope || id.authority, normalizedValue: id.value });
  const company = security && store.findCompanyForSecurity(security.id);
  if (!company || security.entity_type !== "security") return null;
  const names = [company.canonical_name, security.canonical_name];
  for (const entity of [company, security]) {
    for (const alias of store.db.prepare("SELECT alias FROM entity_aliases WHERE entity_id = ? AND status = 'active'").all(entity.id)) {
      const candidates = store.findEntitiesByExactName(normalizeEntityText(alias.alias));
      if (candidates.length && candidates.every(candidate => [company.id, security.id].includes(candidate.id))) names.push(alias.alias);
    }
  }
  return { identifier: { ...id }, company_id: company.id, security_id: security.id,
    names: [...new Set(names.map(name => cleanText(name, 500).normalize("NFKC")).filter(name =>
      (name.length >= 3 || /^\p{Script=Han}{2}$/u.test(name)) && !/^\d+$/.test(name)
      && !["台灣", "臺灣", "公司", "科技", "股份", "上市", "上櫃"].includes(name)))] };
}

export function classifyTargetRelevance(item, identity) {
  if (!identity) return { status: "identity_unavailable", method: NEWS_MATCH_VERSION, matches: [] };
  const fields = { title: item.title, summary: item.summary ?? item.description };
  const matches = [];
  for (const [field, value] of Object.entries(fields)) {
    const text = cleanText(value || "", 16000).normalize("NFKC");
    for (const name of identity.names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const expression = /^[\x00-\x7f]+$/.test(name)
        ? new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu")
        : new RegExp(escaped, "iu");
      if (expression.test(text)) matches.push({ field, text: name, kind: "canonical_name_or_alias" });
    }
    // Bare numbers can be money, dates or quantities. Require ticker syntax.
    const ticker = String(identity.identifier.value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:[（(]\\s*${ticker}\\s*[)）]|(?:股票代號|證券代號|代號|TWSE|TPEX)\\s*[:：]?\\s*${ticker}(?!\\d))`, "i").test(text)) {
      matches.push({ field, text: identity.identifier.value, kind: "explicit_ticker" });
    }
  }
  return { status: matches.length ? "matched" : "not_matched", method: NEWS_MATCH_VERSION, matches };
}

export function relevanceMetadata(item, target, identity) {
  const scope = `${target.identifier.authority}:${target.identifier.value}`;
  const result = classifyTargetRelevance(item, identity);
  return {
    entity_hint_retractions: [{ source_id: NEWS_SOURCE, target_scope: scope }],
    target_relevance: { [scope]: result },
    entity_hints: result.status === "matched" ? [{ role: "mentioned", confidence: 0.9,
      identifier: { ...target.identifier }, company_id: identity.company_id, method: "content_identity_match",
      matched_text: result.matches.map(match => match.text).join("; "),
      provenance: { source_id: NEWS_SOURCE, target_scope: scope, validator: NEWS_MATCH_VERSION, matches: result.matches }
    }] : []
  };
}

export function isRetractableNewsHint(hint, retraction) {
  const id = hint?.identifier;
  if (retraction.source_id !== NEWS_SOURCE || `${id?.authority}:${id?.value}` !== retraction.target_scope) return false;
  if (hint.provenance) return hint.provenance.source_id === NEWS_SOURCE && hint.provenance.target_scope === retraction.target_scope;
  // Exact legacy adapter signature, not arbitrary official/structured hints.
  return hint.role === "mentioned" && hint.confidence === 1 && id?.namespace === "ticker"
    && Object.keys(hint).every(key => ["role", "confidence", "identifier"].includes(key));
}
