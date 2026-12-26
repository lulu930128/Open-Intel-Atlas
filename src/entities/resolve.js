import { normalizeEntityText, normalizeIdentifierAuthority, normalizeIdentifierValue } from "./normalize.js";

export const ENTITY_RESOLUTION_VERSION = "1.0.1";

export function resolveDocumentEntities(store, document, lineage, now = new Date().toISOString()) {
  return store.transaction(() => resolveInTransaction(store, document, lineage, now));
}

function resolveInTransaction(store, document, lineage, now) {
  const resolutionRunId = store.beginEntityResolutionRun(document.id, now, ENTITY_RESOLUTION_VERSION);
  const mentions = [];
  const unresolved = [];
  const hints = documentEntityHints(document);

  for (const hint of hints) {
    let entity = null;
    let method = "structured_identifier";
    const hasIdentifier = hint.identifier?.namespace && hint.identifier?.authority && hint.identifier?.value;
    if (hasIdentifier) {
      entity = store.findEntityByIdentifier({
        namespace: String(hint.identifier.namespace).toLowerCase(),
        authority: normalizeIdentifierAuthority(hint.identifier.namespace, hint.identifier.authority),
        scope: normalizeIdentifierAuthority(hint.identifier.namespace, hint.identifier.scope || hint.identifier.authority),
        normalizedValue: normalizeIdentifierValue(hint.identifier.namespace, hint.identifier.value)
      });
      if (entity?.entity_type === "security") entity = store.findCompanyForSecurity(entity.id) || entity;
    }
    // A different ticker's unique name is not evidence for this identifier.
    if (!entity && !hasIdentifier && hint.name) {
      method = "exact_canonical_or_alias";
      const candidates = store.findEntitiesByExactName(normalizeEntityText(hint.name));
      if (candidates.length === 1) entity = candidates[0];
      else if (candidates.length > 1) {
        unresolved.push({ mention_text: hint.name, normalized_text: normalizeEntityText(hint.name), reason: "ambiguous_exact_name", candidates: candidates.map(({ id, canonical_name }) => ({ id, canonical_name })) });
        continue;
      }
    }
    if (entity) {
      mentions.push({
        entity_id: entity.id,
        role: hint.role || "mentioned",
        method: ["yahoo-content-identity-v1", "publisher-title-v1", "publisher-title-v2"].includes(hint.provenance?.validator) ? "content_identity_match" : method,
        confidence: hint.confidence ?? (method === "structured_identifier" ? 1 : 0.9),
        matched_text: hint.matched_text || hint.name || hint.identifier?.value || null,
        metadata: { resolution_version: ENTITY_RESOLUTION_VERSION, ...(hint.provenance ? { provenance: hint.provenance } : {}) }
      });
    } else {
      const mentionText = hint.name || hint.identifier?.value;
      if (mentionText) unresolved.push({ mention_text: mentionText, normalized_text: normalizeEntityText(mentionText), reason: "no_canonical_match", candidates: [] });
    }
  }

  const uniqueMentions = mentions.filter((mention, index, values) => values.findIndex((candidate) => candidate.entity_id === mention.entity_id && candidate.role === mention.role) === index);
  // Store identity is document + normalized text + resolution run. Different
  // hints for one text share an unresolved row, retaining all candidate IDs.
  const uniqueUnresolved = new Map();
  for (const item of unresolved) {
    const existing = uniqueUnresolved.get(item.normalized_text);
    if (!existing) uniqueUnresolved.set(item.normalized_text, item);
    else {
      if (item.reason === "ambiguous_exact_name") existing.reason = item.reason;
      existing.candidates = [...new Map([...existing.candidates, ...item.candidates].map(candidate => [candidate.id, candidate])).values()]
        .sort((a, b) => a.id.localeCompare(b.id));
    }
  }
  const unresolvedMentions = [...uniqueUnresolved.values()];
  const ambiguousCount = unresolvedMentions.filter(item => item.reason === "ambiguous_exact_name").length;
  store.replaceDocumentEntityMentions(document.id, uniqueMentions, unresolvedMentions, lineage, resolutionRunId, now);
  store.finishEntityResolutionRun(resolutionRunId, {
    resolvedCount: uniqueMentions.length,
    unresolvedCount: unresolvedMentions.length,
    ambiguousCount,
    errorCount: 0
  }, now);
  return { resolutionRunId, mentions: uniqueMentions, unresolved: unresolvedMentions, ambiguousCount };
}

function documentEntityHints(document) {
  const raw = document.raw_metadata || {};
  const hints = Array.isArray(raw.entity_hints) ? [...raw.entity_hints] : [];
  if (raw.company_code || raw.company_name) {
    hints.push({
      name: raw.company_name || null,
      role: "issuer",
      confidence: 1,
      identifier: raw.company_code
        ? { namespace: "ticker", authority: raw.exchange || "TWSE", scope: raw.exchange || "TWSE", value: raw.company_code }
        : null
    });
  }
  const unique = new Map();
  for (const hint of hints.filter(hint => hint && typeof hint === "object")) {
    const id = hint.identifier;
    const key = JSON.stringify([normalizeEntityText(hint.name), hint.role || "mentioned",
      String(id?.namespace || "").toLowerCase(), normalizeIdentifierAuthority(id?.namespace, id?.authority),
      normalizeIdentifierAuthority(id?.namespace, id?.scope || id?.authority), normalizeIdentifierValue(id?.namespace, id?.value),
      hint.confidence ?? null, hint.provenance || null]);
    if (!unique.has(key)) unique.set(key, hint);
  }
  return [...unique.values()];
}
