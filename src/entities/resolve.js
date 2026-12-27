import { createHash } from "node:crypto";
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
  const input=store.db.prepare("SELECT seq FROM ct_input WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(document.id);
  if(input) {
    store.db.prepare("DELETE FROM ct_resolution_key WHERE input_seq=?").run(input.seq);
    indexInput(store.db,input.seq,hints);
    store.db.prepare("INSERT OR REPLACE INTO ct_resolved VALUES(?,?)").run(input.seq,resolutionSignature(document));
  }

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

export function resolutionSignature(document) {
  return createHash("sha256").update(JSON.stringify([ENTITY_RESOLUTION_VERSION,documentEntityHints(document)])).digest("hex");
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

// Index exactly the inputs consulted by the resolver. Changes invalidate the
// current input in the same transaction as the master update (including a
// direct revocation). The normal pending queue owns restart and retry.
function lookupKeys(hints) {
  return new Set(hints.flatMap(h => {
    const i=h.identifier;
    if (i?.namespace && i.authority && i.value) return [JSON.stringify([String(i.namespace).toLowerCase(),
      normalizeIdentifierAuthority(i.namespace,i.authority),normalizeIdentifierAuthority(i.namespace,i.scope||i.authority),
      normalizeIdentifierValue(i.namespace,i.value)])];
    return h.name ? [JSON.stringify(["name",normalizeEntityText(h.name)])] : [];
  }));
}

function indexInput(db,seq,hints) {
  const put=db.prepare("INSERT OR IGNORE INTO ct_resolution_key(lookup,input_seq) VALUES(?,?)");
  for(const key of lookupKeys(hints)) put.run(key,seq);
}

export function initializeResolution(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ct_resolution_key(
    lookup TEXT NOT NULL,input_seq INTEGER NOT NULL REFERENCES ct_input(seq),PRIMARY KEY(lookup,input_seq)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ct_resolution_seq ON ct_resolution_key(input_seq);
    CREATE TABLE IF NOT EXISTS ct_resolved(input_seq INTEGER PRIMARY KEY REFERENCES ct_input(seq), signature TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ct_resolution_rule(id INTEGER PRIMARY KEY,version TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS ct_input_retire AFTER INSERT ON ct_input BEGIN
      DELETE FROM ct_resolved WHERE input_seq IN (SELECT seq FROM ct_input WHERE document_id=NEW.document_id AND seq<>NEW.seq);
      DELETE FROM ct_resolution_key WHERE input_seq IN (SELECT seq FROM ct_input
        WHERE document_id=NEW.document_id AND seq<>NEW.seq);
    END;`);
  const rule=db.prepare("SELECT version FROM ct_resolution_rule WHERE id=1").get();
  if(!rule) {
    const code="json_array(i.namespace,i.authority,i.scope,i.normalized_value)";
    const refs=expr=>`SELECT ${code} FROM entity_identifiers i WHERE i.entity_id=${expr} AND i.status='active'`;
    const masters=[
      ["entity_identifiers",["namespace","authority","scope","normalized_value","entity_id","status"],
        r=>`SELECT json_array(${r}.namespace,${r}.authority,${r}.scope,${r}.normalized_value) WHERE ${r}.status='active'`],
      ["entity_aliases",["normalized_alias","status","entity_id"],
        r=>`SELECT json_array('name',${r}.normalized_alias) WHERE ${r}.status='active'`],
      ["entity_relations",["to_entity_id","from_entity_id","status","relation_type"],
        r=>refs(r+".to_entity_id")+` AND ${r}.relation_type='listed_as' AND ${r}.status='active'`],
      ["entities",["entity_type","canonical_name"],
        r=>`SELECT json_array('name',lower(trim(${r}.canonical_name))) UNION ALL ${refs(r+".id")}
          UNION ALL SELECT json_array('name',normalized_alias) FROM entity_aliases WHERE entity_id=${r}.id AND status='active'
          UNION ALL SELECT ${code} FROM entity_relations e JOIN entity_identifiers i ON i.entity_id=e.to_entity_id
            WHERE e.from_entity_id=${r}.id AND e.status='active' AND e.relation_type='listed_as' AND i.status='active'`]
    ];
    for(const [table,columns,keys] of masters) for(const op of ["INSERT","DELETE","UPDATE"]) {
      const condition=op==="UPDATE"?" WHEN "+columns.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"";
      const query=(op==="UPDATE"?["OLD","NEW"]:[op==="INSERT"?"NEW":"OLD"]).map(keys).join(" UNION ALL ");
      db.exec(`CREATE TRIGGER IF NOT EXISTS resolve_${table}_${op} AFTER ${op} ON ${table}${condition} BEGIN
        UPDATE ct_input SET state='pending' WHERE seq IN (SELECT input_seq FROM ct_resolution_key
          WHERE lookup IN (${query})) AND state IN ('resolved','unresolved','baseline');
      END`);
    }
    for(const row of db.prepare(`SELECT i.seq,d.raw_metadata_json FROM ct_input i JOIN documents d ON d.id=i.document_id
      WHERE i.state IN ('resolved','unresolved','baseline') AND NOT EXISTS
        (SELECT 1 FROM ct_input n WHERE n.document_id=i.document_id AND n.seq>i.seq)
      AND (instr(d.raw_metadata_json,'"entity_hints"') OR instr(d.raw_metadata_json,'"company_'))`).iterate())
      indexInput(db,row.seq,documentEntityHints({raw_metadata:JSON.parse(row.raw_metadata_json)}));
  }
  if(rule && rule.version!==ENTITY_RESOLUTION_VERSION)
    db.exec(`UPDATE ct_input SET state='pending' WHERE state IN ('resolved','unresolved','baseline')
      AND NOT EXISTS(SELECT 1 FROM ct_input n WHERE n.document_id=ct_input.document_id AND n.seq>ct_input.seq)`);
  db.prepare("INSERT OR REPLACE INTO ct_resolution_rule VALUES(1,?)").run(ENTITY_RESOLUTION_VERSION);
}
