import { jaccardSimilarity, parseJson } from "./core/utils.js";
import { primaryDomain as choosePrimaryDomain } from "./atlasClassification.js";
import { documentNewsTime } from "./documents/time.js";

export const CLUSTER_METHOD = "deterministic-title-event-key";
export const CLUSTER_VERSION = "1.0.0";

// These feeds also emit notices without an official key. An unidentified
// notice belongs only to its own document, never to a similar headline.
const officialSources = new Set([
  "tw-ncdr-active-cap-alerts", "jp-jma-eqvol", "jp-fdma-disaster-info",
  "usgs-earthquake", "nasa-eonet", "gdacs-events", "reliefweb-disasters",
  "cwa-weather-warnings", "nws-alerts"
]);

export function requiresEventKey(sourceId) {
  return officialSources.has(sourceId);
}

export function documentEventKey(document) {
  // MOPS can distinguish same-second reports with a serial suffix on the
  // document. Keep the original metadata key for non-hazard Story grouping.
  if (!requiresEventKey(document.source_id)) return document.raw_metadata?.event_key || null;
  const column = document.event_key?.trim(), metadata = document.raw_metadata?.event_key?.trim();
  if (column && metadata && column !== metadata) throw new Error("Document event key conflict: "+document.id);
  return column || metadata || null;
}

export function storyIdentity(document) {
  return requiresEventKey(document.source_id) ? documentEventKey(document) || document.id : null;
}

export function attachDocumentToStory(store, document, now = new Date().toISOString()) {
  const eventKey = document.raw_metadata?.event_key || null;
  const exact = store.findStoryForEventKey(eventKey) || store.findStoryForDedupeKey(document.dedupe_key);
  if (exact) {
    store.linkDocumentToStory(exact.id, document.id, 1, false, now);
    return { storyId: exact.id, method: eventKey ? "event-key" : "dedupe-key", similarity: 1 };
  }

  const primaryDomain = choosePrimaryDomain(document.domains);
  const observed = Date.parse(documentNewsTime(document) || now);
  const windowMs = document.document_type === "hazard_observation" ? 14 * 24 * 60 * 60 * 1000 : 72 * 60 * 60 * 1000;
  const since = new Date((Number.isFinite(observed) ? observed : Date.now()) - windowMs).toISOString();
  // Multiple halts of the same symbol have nearly identical titles.
  const candidates = primaryDomain && document.source_id !== "nasdaq-trade-halts" && document.source_id !== "us-trade-public-inspection"
    ? store.listStoryCandidates(primaryDomain, since, 120) : [];
  let best = null;

  for (const candidate of candidates) {
    const tokens = parseJson(candidate.title_tokens_json, []);
    const similarity = jaccardSimilarity(document.title_tokens, tokens);
    if (!best || similarity > best.similarity) {
      best = { candidate, similarity };
    }
  }

  const threshold = document.title_tokens.length <= 4 ? 0.75 : 0.58;
  if (best && best.similarity >= threshold) {
    store.linkDocumentToStory(best.candidate.id, document.id, best.similarity, false, now);
    return { storyId: best.candidate.id, method: "title-jaccard", similarity: best.similarity };
  }

  const storyId = store.createStory(document, CLUSTER_METHOD, CLUSTER_VERSION, now);
  store.linkDocumentToStory(storyId, document.id, 1, true, now);
  return { storyId, method: "new-story", similarity: 1 };
}
