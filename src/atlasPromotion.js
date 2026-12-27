export const PROMOTION_METHOD = "deterministic-document-promotion";
export const PROMOTION_VERSION = "1.1.0";
export const REGIONAL_RELEVANCE_METHOD = "deterministic-structured-relevance";
export const REGIONAL_RELEVANCE_VERSION = "1.1.0";

const DEFAULT_INELIGIBLE_TYPES = new Set(["research", "market_observation"]);
const EAST_ASIA_REGIONS = ["TW", "JP"];
const SUPPORTED_REGIONS = [...EAST_ASIA_REGIONS, "US"];

export function evaluateDocumentPromotion(document, evaluatedAt = new Date().toISOString()) {
  const metadata = document?.raw_metadata || {};
  const eventKey = document.event_key || metadata.event_key || null;
  const location = document.location || metadata.location || null;
  const reasons = [];
  let status;
  let eligible;

  if (isProviderCancellation(document)) {
    status = "cancelled";
    eligible = false;
    reasons.push("provider_cancelled");
  } else if (metadata.event_eligible === false) {
    status = "held";
    eligible = false;
    reasons.push("provider_explicit_ineligible");
  } else if ((document.classification || metadata.classification)?.status === "unknown") {
    status = "held";
    eligible = false;
    reasons.push("domain_classification_unknown");
  } else if (isCompanyDisclosure(document)) {
    const materiality = companyDisclosureMateriality(document);
    status = materiality.eligible ? "promoted" : "held";
    eligible = materiality.eligible;
    reasons.push(materiality.reason);
  } else if (metadata.event_eligible === true) {
    status = "promoted";
    eligible = true;
    reasons.push("provider_structured_event");
  } else if (DEFAULT_INELIGIBLE_TYPES.has(document.document_type)) {
    status = "held";
    eligible = false;
    reasons.push("document_type_ineligible");
  } else {
    status = "promoted";
    eligible = true;
    reasons.push("document_type_policy");
  }

  if (!eventKey) reasons.push("event_key_missing");
  if (!location) reasons.push("location_missing");

  return {
    status,
    eligible,
    reason_codes: reasons,
    method: PROMOTION_METHOD,
    version: PROMOTION_VERSION,
    evaluated_at: evaluatedAt,
    details: {
      source_id: document.source_id,
      document_type: document.document_type,
      event_key: eventKey,
      provider_event_eligible: metadata.event_eligible ?? null,
      provider_evidence_support: metadata.evidence_support ?? null
    }
  };
}

export function isCompanyDisclosure(document) {
  return document.document_type === "financial_release"
    && (["twse-material-info", "tpex-material-info"].includes(document.source_id)
      || document.raw_metadata?.disclosure_type === "company_material_information");
}

export function companyDisclosureMateriality(document) {
  const title = String(document.title || "");
  // Notice-only subjects must not borrow materiality from boilerplate in the body.
  if (/法人說明會|法說會|說明會.*通知|股東.*會.*(召開|通知)|受邀參加|會議通知/.test(title)) {
    return { eligible: false, reason: "routine_company_disclosure" };
  }
  const excerpt = `${document.summary || ""} ${document.body_excerpt || ""}`;
  if (/工安|職災|事故/.test(title) && !/澄清|否認|演練/.test(title)
      && /不治身亡|不幸身亡|(?:造成|導致)\s*[一二三四五六七八九十\d]+\s*(?:人|名員工)?\s*死亡/.test(excerpt)) {
    return { eligible: true, reason: "official_fatal_incident" };
  }
  // Require an asserted action, not the bare word 'investment' or a statutory clause.
  if (!/不實|澄清|否認|未有|無此|尚未|不予評論/.test(title)
      && /(?:董事會通過|決議|宣布|公告|簽訂|發生|取得|處分|終止|聲請|申請|停工|停產).*(?:合併(?:案|契約|計畫)|併購|收購|重大投資|重大資本支出|重大訴訟|重大職災|重大工安|控制權|破產|重整|財務危機|重大營運)|(?:重大工安|重大職災|破產|停工|停產).*(?:事故|發生|影響|聲請|申請)/.test(title)) {
    return { eligible: true, reason: "material_company_action" };
  }
  return { eligible: false, reason: "company_materiality_unconfirmed" };
}

export function promotionAllowsEventCreation(decision, document = {}) {
  if (decision?.status) return decision.status === "promoted";
  return Boolean(document.event_eligible);
}

export function promotionAllowsEvidenceAttachment(decision, document = {}) {
  if (decision?.status === "promoted" || decision?.status === "cancelled") return true;
  if (decision?.status === "held") return document.raw_metadata?.evidence_support === true;
  return Boolean(
    document.event_eligible
    || document.raw_metadata?.evidence_support === true
    || isProviderCancellation(document)
  );
}

export function promotionAllowsEvidenceSupport(decision, document = {}) {
  if (decision?.status === "cancelled") return false;
  if (decision?.status === "promoted") return true;
  const providerPolicy = document.raw_metadata?.evidence_support;
  if (typeof providerPolicy === "boolean") return providerPolicy;
  if (decision?.status) return false;
  return Boolean(document.event_eligible);
}

export function deriveRegionalRelevance(event, documents, evaluatedAt = new Date().toISOString()) {
  const byRegion = new Map(SUPPORTED_REGIONS.map((region) => [region, emptyRegion(region)]));

  for (const location of event.locations || []) {
    const region = normalizeRegion(location.country_code);
    if (!byRegion.has(region)) continue;
    addEvidence(byRegion.get(region), 1, location.precision === "issuer" ? "subject_location_country" : "event_location_country", {
      type: location.precision === "issuer" ? "subject_location" : "event_location",
      location_id: location.id || null,
      country_code: region
    });
  }

  for (const document of documents || []) {
    // Only normalized, explicit assertions qualify. Opaque provider country names,
    // source scopes and topical mentions never establish an affected country.
    for (const assertion of affectedCountryAssertions(document.source_id, document.raw_metadata?.affected_countries)) {
      const { country_code, impact, evidence_ref } = assertion;
      const direct = impact === "direct";
      const evidence = { type: direct ? "direct_impact" : "indirect_impact",
        document_id: document.id, source_id: document.source_id, country_code, evidence_ref };
      if (!validImpact(evidence)) continue;
      if (!byRegion.has(country_code)) byRegion.set(country_code, emptyRegion(country_code));
      addEvidence(byRegion.get(country_code), direct ? 1 : 0.75,
        direct ? "explicit_affected_country" : "explicit_indirect_country", evidence);
    }
    const scopes = new Set([
      ...(document.source_countries || []).map(normalizeRegion),
      normalizeRegion(document.raw_metadata?.source_scope)
    ].filter(Boolean));
    for (const region of scopes) {
      if (!byRegion.has(region) || document.authority_class !== "official") continue;
      addEvidence(byRegion.get(region), 0.75, "official_source_scope", {
        type: "official_source_scope",
        document_id: document.id,
        source_id: document.source_id,
        country_code: region
      });
    }
  }

  const regions = [...byRegion.values()].filter((entry) => entry.score > 0);
  const eastAsia = regions.filter(entry => EAST_ASIA_REGIONS.includes(entry.region_code));
  const memberRegions = eastAsia.map((entry) => entry.region_code);
  const eastAsiaScore = Math.max(0, ...eastAsia.map((entry) => entry.score));
  if (eastAsiaScore > 0) {
    regions.push({
      region_code: "EAST_ASIA",
      score: eastAsiaScore,
      reason_codes: ["member_region_relevance"],
      evidence: [{ type: "member_regions", region_codes: memberRegions }]
    });
  }

  return regions.map((entry) => ({
    ...entry,
    method: REGIONAL_RELEVANCE_METHOD,
    version: REGIONAL_RELEVANCE_VERSION,
    evaluated_at: evaluatedAt
  }));
}

function isProviderCancellation(document) {
  const metadata = document?.raw_metadata || {};
  return metadata.info_type === "取消"
    || metadata.provider_status === "cancelled"
    || /(?:^|\s)(?:cancelled|canceled|withdrawn|retracted)(?:\s|$)/i.test((document.tags || []).join(" "));
}

function emptyRegion(regionCode) {
  return { region_code: regionCode, score: 0, reason_codes: [], evidence: [] };
}

const evidenceKeys = new WeakMap();
function addEvidence(entry, score, reason, evidence) {
  entry.score = Math.max(entry.score, score);
  if (!entry.reason_codes.includes(reason)) entry.reason_codes.push(reason);
  if (!evidenceKeys.has(entry)) evidenceKeys.set(entry, new Set());
  const keys = evidenceKeys.get(entry);
  const key = JSON.stringify(evidence);
  if (!keys.has(key)) {
    keys.add(key);
    entry.evidence.push(evidence);
  }
}

function normalizeRegion(value) {
  const region = String(value || "").trim().toUpperCase();
  return SUPPORTED_REGIONS.includes(region) ? region : null;
}

// Geographic contract stays with the existing RegionalRelevance owner. Reads
// interpret stored evidence; they do not reclassify or rewrite canonical rows.
export function countriesForRegions(regions) {
  return [...new Set(regions.flatMap(region => region === "EAST_ASIA" ? EAST_ASIA_REGIONS : [region]))];
}

// ISO 3166-1 pairs, independent of the reader's navigation groups.
const isoPairs = `ABWAW AFGAF AGOAO AIAAI ALAAX ALBAL ANDAD AREAE ARGAR ARMAM ASMAS ATAAQ ATFTF ATGAG AUSAU AUTAT AZEAZ
BDIBI BELBE BENBJ BESBQ BFABF BGDBD BGRBG BHRBH BHSBS BIHBA BLMBL BLRBY BLZBZ BMUBM BOLBO BRABR BRBBB BRNBN BTNBT BVTBV BWABW
CAFCF CANCA CCKCC CHECH CHLCL CHNCN CIVCI CMRCM CODCD COGCG COKCK COLCO COMKM CPVCV CRICR CUBCU CUWCW CXRCX CYMKY CYPCY CZECZ
DEUDE DJIDJ DMADM DNKDK DOMDO DZADZ ECUEC EGYEG ERIER ESHEH ESPES ESTEE ETHET FINFI FJIFJ FLKFK FRAFR FROFO FSMFM
GABGA GBRGB GEOGE GGYGG GHAGH GIBGI GINGN GLPGP GMBGM GNBGW GNQGQ GRCGR GRDGD GRLGL GTMGT GUFGF GUMGU GUYGY
HKGHK HMDHM HNDHN HRVHR HTIHT HUNHU IDNID IMNIM INDIN IOTIO IRLIE IRNIR IRQIQ ISLIS ISRIL ITAIT JAMJM JEYJE JORJO JPNJP
KAZKZ KENKE KGZKG KHMKH KIRKI KNAKN KORKR KWTKW LAOLA LBNLB LBRLR LBYLY LCALC LIELI LKALK LSOLS LTULT LUXLU LVALV
MACMO MAFMF MARMA MCOMC MDAMD MDGMG MDVMV MEXMX MHLMH MKDMK MLIML MLTMT MMRMM MNEME MNGMN MNPMP MOZMZ MRTMR MSRMS MTQMQ MUSMU MWIMW MYSMY MYTYT
NAMNA NCLNC NERNE NFKNF NGANG NICNI NIUNU NLDNL NORNO NPLNP NRUNR NZLNZ OMNOM PAKPK PANPA PCNPN PERPE PHLPH PLWPW PNGPG POLPL PRIPR PRKKP PRTPT PRYPY PSEPS PYFPF
QATQA REURE ROURO RUSRU RWARW SAUSA SDNSD SENSN SGPSG SGSGS SHNSH SJMSJ SLBSB SLESL SLVSV SMRSM SOMSO SPMPM SRBRS SSDSS STPST SURSR SVKSK SVNSI SWESE SWZSZ SXMSX SYCSC SYRSY
TCATC TCDTD TGOTG THATH TJKTJ TKLTK TKMTM TLSTL TONTO TTOTT TUNTN TURTR TUVTV TWNTW TZATZ UGAUG UKRUA UMIUM URYUY USAUS UZBUZ VATVA VCTVC VENVE VGBVG VIRVI VNMVN VUTVU WLFWF WSMWS YEMYE ZAFZA ZMBZM ZWEZW`;
const isoCodes = new Map(isoPairs.split(/\s+/).map(pair => [pair.slice(0,3), pair.slice(3)]));
export function iso3ToIso2(value) {
  return typeof value === "string" ? isoCodes.get(value.trim().toUpperCase()) ?? null : null;
}
const countries = new Set(isoCodes.values());
const validRef = ref => typeof ref === "string" && ref.trim().length > 0 && ref.length <= 500;

// Preserve the original array and its offsets. Only GDACS explicitly defines
// these provider records as affected countries. Never parse a label or a tag.
export function affectedCountryAssertions(sourceId, items) {
  if (!Array.isArray(items)) return [];
  const result = [];
  const providerCountries = new Set();
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if ("impact" in item || "country_code" in item || "evidence_ref" in item) {
      if (countries.has(item.country_code) && ["direct","indirect"].includes(item.impact) && validRef(item.evidence_ref)) {
        result.push({ country_code: item.country_code, impact: item.impact, evidence_ref: item.evidence_ref });
      }
      continue;
    }
    if (sourceId !== "gdacs-events") continue;
    const iso2 = typeof item.iso2 === "string" ? item.iso2.trim().toUpperCase() : null;
    const mapped = iso3ToIso2(item.iso3);
    if ((item.iso2 != null && !countries.has(iso2)) || (item.iso3 != null && !mapped)
        || (iso2 && mapped && iso2 !== mapped) || !(iso2 || mapped)) continue;
    const code = iso2 || mapped;
    if (providerCountries.has(code)) continue;
    providerCountries.add(code);
    result.push({ country_code: code, impact: "direct", evidence_ref: `properties.affectedcountries[${index}]` });
  }
  return result;
}

function validImpact(evidence) {
  return countries.has(evidence?.country_code)
    && typeof evidence.document_id === "string" && Boolean(evidence.document_id)
    && typeof evidence.source_id === "string" && Boolean(evidence.source_id)
    && validRef(evidence.evidence_ref);
}

export function isDirectImpactEvidence(evidence) {
  return evidence?.type === "direct_impact" && validImpact(evidence);
}

export function indirectImpactEvidenceForRegion(entry) {
  if (!(Number(entry.score) > 0) || !Array.isArray(entry.reason_codes)
      || !entry.reason_codes.includes("explicit_indirect_country") || !Array.isArray(entry.evidence)) return [];
  return entry.evidence.filter(item => item?.type === "indirect_impact" && validImpact(item) && item.country_code === entry.region_code);
}

export function projectEventGeography(locations, relevance, supportingSources) {
  const supported = new Map(supportingSources.map(document => [document.id, document.source_id]));
  const impacts = relevance.flatMap(directImpactEvidenceForRegion)
    .filter(item => supported.get(item.document_id) === item.source_id);
  const annotated = locations.map(location => ({ ...location,
    role: location.precision === "issuer" ? "subject_location" : "event_location" }));
  const countries = values => [...new Set(values.filter(value => /^[A-Z]{2}$/.test(value || "")))].sort();
  const affected = countries(impacts.map(item => item.country_code));
  return {
    event_locations: annotated.filter(location => location.role === "event_location"),
    subject_locations: annotated.filter(location => location.role === "subject_location"),
    event_location_status: annotated.some(location => location.role === "event_location" && location.country_code) ? "known" : "unknown",
    subject_countries: countries(annotated.filter(location => location.role === "subject_location").map(location => location.country_code)),
    affected_countries: affected,
    affected_countries_status: affected.length ? "known" : "unknown",
    affected_country_evidence: impacts,
    source_countries: countries(supportingSources.flatMap(document => [...(document.source_countries || []), document.source_scope])),
    official_source_countries: countries(supportingSources.flatMap(document => document.authority_class === "official"
      ? [...(document.source_countries || []), document.source_scope] : [])),
    direct_countries: countries([...locations.map(location => location.country_code), ...affected])
  };
}

// Shared by outward projection and the Store's deterministic SQLite predicate.
// Keep malformed/scalar JSON and Unicode whitespace semantics identical before LIMIT.
export function directImpactEvidenceForRegion(entry) {
  if (!(Number(entry.score) > 0) || !Array.isArray(entry.reason_codes)
      || !entry.reason_codes.includes("explicit_affected_country") || !Array.isArray(entry.evidence)) return [];
  return entry.evidence.filter(item => isDirectImpactEvidence(item) && item.country_code === entry.region_code);
}
