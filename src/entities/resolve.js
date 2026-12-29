import { metroAliases, metropolitanUsage } from "./companyNewsRelevance.js";
import { createHash } from "node:crypto";
import { normalizeEntityText, normalizeIdentifierAuthority, normalizeIdentifierValue } from "./normalize.js";

export const ENTITY_RESOLUTION_VERSION = "1.0.3";

// The reader uses the publication instant, never the replay clock. Undefined
// denotes an undated catalogue lookup. Explicit null cannot attest a bounded
// identity. Date-only TW listing bounds follow issuerPeriods' local midnight.
export function validAtPublication(row, publishedAt) {
  if (publishedAt === undefined || (!row.valid_from && !row.valid_to)) return true;
  const at = Date.parse(publishedAt);
  const bound = value => Date.parse(value.length === 10 && row.country_code === "TW"
    ? value + "T00:00:00+08:00" : value);
  return Number.isFinite(at) && (!row.valid_from || bound(row.valid_from) <= at)
    && (!row.valid_to || at < bound(row.valid_to));
}

const contentValidators = new Set(["yahoo-content-identity-v1", "publisher-title-v1", "publisher-title-v2"]);

// For a publisher name hit, the ticker was derived from the alias, not
// observed in the article. Replaying just that ticker can silently switch
// companies after alias revocation or symbol reuse.
function supportingNames(hint) {
  const { validator, matches } = hint.provenance || {};
  if (!contentValidators.has(validator) || !Array.isArray(matches)
    || matches.some(match => match?.kind === "explicit_ticker")) return [];
  return [...new Set(matches.map(match => normalizeEntityText(match?.text)).filter(Boolean))];
}

// A pre-master ticker stub can have the same short name and market as
// the official issuer. It contributes no identity evidence. Disregard it
// only when the active master proves the same alias, ticker and owner.
function legacyTickerStub(db, candidate, owner, security, identifier, name) {
  const exchange = normalizeIdentifierAuthority("ticker", identifier.authority);
  const symbol = normalizeIdentifierValue("ticker", identifier.value);
  if (!security || !["TWSE","TPEX"].includes(exchange) || candidate.entity_type !== "company" ||
    candidate.id !== "company:" + exchange.toLowerCase() + ":" + symbol ||
    candidate.metadata?.exchange !== exchange || candidate.metadata?.ticker !== symbol) return false;
  return !!db.prepare(`SELECT 1 FROM entity_aliases a
    JOIN entity_identifiers i ON i.entity_id=? AND i.namespace='ticker' AND i.status='active'
      AND i.authority=? AND i.scope=? AND i.normalized_value=? AND i.source_id=a.source_id
    JOIN entity_relations r ON r.from_entity_id=a.entity_id AND r.to_entity_id=i.entity_id
      AND r.status='active' AND r.relation_type='listed_as' AND r.source_id=a.source_id
    WHERE a.entity_id=? AND a.normalized_alias=? AND a.status='active'
      AND a.source_id=? AND a.method='official_master'
      AND EXISTS(SELECT 1 FROM entity_aliases l WHERE l.entity_id=? AND l.normalized_alias=a.normalized_alias
        AND l.method='legacy' AND l.status='active' AND l.source_id IS NULL)
      AND NOT EXISTS(SELECT 1 FROM entity_identifiers WHERE entity_id=?)
      AND NOT EXISTS(SELECT 1 FROM entity_relations WHERE from_entity_id=? OR to_entity_id=?)`)
    .get(security, exchange, exchange, symbol, owner, name, exchange.toLowerCase()+"-company-master",
      candidate.id, candidate.id, candidate.id, candidate.id);
}

export function resolveDocumentEntities(store, document, lineage, now = new Date().toISOString()) {
  return store.transaction(() => resolveInTransaction(store, document, lineage, now));
}

function resolveInTransaction(store, document, lineage, now) {
  const resolutionRunId = store.beginEntityResolutionRun(document.id, now, ENTITY_RESOLUTION_VERSION);
  const mentions = [];
  const unresolved = [];
  const hints = documentEntityHints(document);
  const publishedAt = document.published_at ?? null;
  const input=store.db.prepare("SELECT seq FROM ct_input WHERE document_id=? ORDER BY seq DESC LIMIT 1").get(document.id);
  if(input) {
    store.db.prepare("DELETE FROM ct_resolution_key WHERE input_seq=?").run(input.seq);
    indexInput(store.db,input.seq,hints);
    store.db.prepare("INSERT OR REPLACE INTO ct_resolved VALUES(?,?)").run(input.seq,resolutionSignature(document));
  }

  for (const hint of hints) {
    // Preserve historical publisher observations and their reverse keys.
    // A ticker derived only from a place in the title is not company proof.
    const hits = hint.provenance?.matches;
    if (hint.role === "mentioned" && /^publisher-title-v[12]$/.test(hint.provenance?.validator) &&
        Array.isArray(hits) && hits.length && hits.every(m => m?.field === "title" &&
          m.kind === "canonical_name_or_alias" && metropolitanUsage(document.title, m.text))) continue;
    let entity = null;
    let method = "structured_identifier";
    const hasIdentifier = hint.identifier?.namespace && hint.identifier?.authority && hint.identifier?.value;
    const ticker = String(hint.identifier?.namespace || "").toLowerCase() === "ticker";
    let reason = "no_canonical_match";
    if (ticker && (!hasIdentifier || normalizeIdentifierAuthority("ticker", hint.identifier.authority)
        !== normalizeIdentifierAuthority("ticker", hint.identifier.scope || hint.identifier.authority))) {
      reason = "missing_or_conflicting_exchange";
    } else if (hasIdentifier) {
      entity = store.findEntityByIdentifier({
        namespace: String(hint.identifier.namespace).toLowerCase(),
        authority: normalizeIdentifierAuthority(hint.identifier.namespace, hint.identifier.authority),
        scope: normalizeIdentifierAuthority(hint.identifier.namespace, hint.identifier.scope || hint.identifier.authority),
        normalizedValue: normalizeIdentifierValue(hint.identifier.namespace, hint.identifier.value)
      }, publishedAt);
      const security = entity?.entity_type === "security" ? entity.id : null;
      if (security) {
        entity = store.findCompanyForSecurity(security, publishedAt, hint.company_id);
        if (!entity) reason = hint.company_id ? "company_identifier_conflict" : "no_unique_listing_owner";
      }
      const names = supportingNames(hint);
      if (entity && names.length && !names.some(name => {
        const candidates = store.findEntitiesByExactName(name, publishedAt, true);
        // A transfer between exchanges can leave multiple security aliases
        // for one company. Every other alias must prove that same owner.
        return candidates.length && candidates.every(c => c.id === entity.id || c.id === security ||
          (c.entity_type === "security" && store.findCompanyForSecurity(c.id, publishedAt)?.id === entity.id) ||
          (ticker && hint.company_id === entity.id && candidates.some(other => other.id === entity.id) &&
            legacyTickerStub(store.db, c, entity.id, security, hint.identifier, name)));
      })) {
        entity = null;
        reason = "uncorroborated_alias";
      }
    }
    // A different ticker's unique name is not evidence for this identifier.
    if (!entity && !hint.identifier && hint.name) {
      method = "exact_canonical_or_alias";
      const candidates = store.findEntitiesByExactName(normalizeEntityText(hint.name), publishedAt)
        .filter(candidate => !hint.company_id || candidate.id === hint.company_id);
      if (candidates.length === 1) entity = candidates[0];
      else if (candidates.length > 1) {
        unresolved.push({ mention_text: hint.name, normalized_text: normalizeEntityText(hint.name), reason: "ambiguous_exact_name", candidates: candidates.map(({ id, canonical_name }) => ({ id, canonical_name })) });
        continue;
      }
    }
    if (entity && hint.company_id && entity.id !== hint.company_id) {
      entity = null;
      reason = "company_identifier_conflict";
    }
    if (entity) {
      mentions.push({
        entity_id: entity.id,
        role: hint.role || "mentioned",
        method: contentValidators.has(hint.provenance?.validator) ? "content_identity_match" : method,
        confidence: hint.confidence ?? (method === "structured_identifier" ? 1 : 0.9),
        matched_text: hint.matched_text || hint.name || hint.identifier?.value || null,
        metadata: { resolution_version: ENTITY_RESOLUTION_VERSION, ...(hint.provenance ? { provenance: hint.provenance } : {}) }
      });
    } else {
      const mentionText = hint.matched_text || hint.name || hint.identifier?.value;
      if (mentionText) unresolved.push({ mention_text: mentionText, normalized_text: normalizeEntityText(mentionText), reason, candidates: [] });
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
    const exchange = raw.exchange || (document.source_id === "twse-material-info" ? "TWSE" :
      document.source_id === "tpex-material-info" ? "TPEX" : null);
    hints.push({
      name: raw.company_name || null,
      role: "issuer",
      confidence: 1,
      identifier: raw.company_code
        ? { namespace: "ticker", authority: exchange, scope: exchange, value: raw.company_code }
        : null
    });
  }
  const unique = new Map();
  for (const hint of hints.filter(hint => hint && typeof hint === "object")) {
    const id = hint.identifier;
    const companyId = hint.company_id || (hint.role === "issuer" && raw.company_id) || null;
    const key = JSON.stringify([normalizeEntityText(hint.name), hint.role || "mentioned",
      String(id?.namespace || "").toLowerCase(), normalizeIdentifierAuthority(id?.namespace, id?.authority),
      normalizeIdentifierAuthority(id?.namespace, id?.scope || id?.authority), normalizeIdentifierValue(id?.namespace, id?.value),
      hint.confidence ?? null, hint.provenance || null, companyId]);
    if (!unique.has(key)) unique.set(key, companyId ? { ...hint, company_id: companyId } : hint);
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
      normalizeIdentifierValue(i.namespace,i.value)]), ...supportingNames(h).map(name=>JSON.stringify(["name",name]))];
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
    CREATE TABLE IF NOT EXISTS ct_publisher_progress(
      source_id TEXT PRIMARY KEY REFERENCES sources(id), revision TEXT NOT NULL,
      since_at TEXT NOT NULL, through_at TEXT NOT NULL, observed_at TEXT, document_id TEXT,
      reviewed INTEGER NOT NULL, changed INTEGER NOT NULL, completed_at TEXT
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS ct_input_retire AFTER INSERT ON ct_input BEGIN
      DELETE FROM ct_resolved WHERE input_seq IN (SELECT seq FROM ct_input WHERE document_id=NEW.document_id AND seq<>NEW.seq);
      DELETE FROM ct_resolution_key WHERE input_seq IN (SELECT seq FROM ct_input
        WHERE document_id=NEW.document_id AND seq<>NEW.seq);
    END;`);
  const rule=db.prepare("SELECT version FROM ct_resolution_rule WHERE id=1").get();
  if(!rule || rule.version!==ENTITY_RESOLUTION_VERSION) {
    const code="json_array(i.namespace,i.authority,i.scope,i.normalized_value)";
    const refs=expr=>`SELECT ${code} FROM entity_identifiers i WHERE i.entity_id=${expr} AND i.status='active'`;
    const masters=[
      ["entity_identifiers",["namespace","authority","scope","normalized_value","entity_id","status","valid_from","valid_to"],
        r=>`SELECT json_array(${r}.namespace,${r}.authority,${r}.scope,${r}.normalized_value) WHERE ${r}.status='active'`],
      ["entity_aliases",["normalized_alias","status","entity_id","valid_from","valid_to"],
        r=>`SELECT json_array('name',${r}.normalized_alias) WHERE ${r}.status='active'`],
      ["entity_relations",["to_entity_id","from_entity_id","status","relation_type","valid_from","valid_to"],
        r=>refs(r+".to_entity_id")+` AND ${r}.relation_type='listed_as' AND ${r}.status='active'
          UNION ALL SELECT json_array('name',normalized_alias) FROM entity_aliases
          WHERE entity_id=${r}.to_entity_id AND status='active' AND ${r}.relation_type='listed_as' AND ${r}.status='active'`],
      ["entities",["entity_type","canonical_name"],
        r=>`SELECT json_array('name',lower(trim(${r}.canonical_name))) UNION ALL ${refs(r+".id")}
          UNION ALL SELECT json_array('name',normalized_alias) FROM entity_aliases WHERE entity_id=${r}.id AND status='active'
          UNION ALL SELECT ${code} FROM entity_relations e JOIN entity_identifiers i ON i.entity_id=e.to_entity_id
            WHERE e.from_entity_id=${r}.id AND e.status='active' AND e.relation_type='listed_as' AND i.status='active'`]
    ];
    for(const [table,columns,keys] of masters) for(const op of ["INSERT","DELETE","UPDATE"]) {
      if ((op==="UPDATE" && table!=="entities") || table==="entity_relations")
        db.exec(`DROP TRIGGER IF EXISTS resolve_${table}_${op}`);
      const condition=op==="UPDATE"?" WHEN "+columns.map(k=>"OLD."+k+" IS NOT NEW."+k).join(" OR "):"";
      const query=(op==="UPDATE"?["OLD","NEW"]:[op==="INSERT"?"NEW":"OLD"]).map(keys).join(" UNION ALL ");
      db.exec(`CREATE TRIGGER IF NOT EXISTS resolve_${table}_${op} AFTER ${op} ON ${table}${condition} BEGIN
        UPDATE ct_input SET state='pending' WHERE seq IN (SELECT input_seq FROM ct_resolution_key
          WHERE lookup IN (${query})) AND state IN ('resolved','unresolved','baseline');
      END`);
    }
    // Upgrade only previously indexed keys whose decision may have changed.
    // No scan/rewrite of the entire input queue on a resolver release.
    if (rule?.version === "1.0.1") {
      // Existing alias-only content hints gain a reverse key without replaying
      // their articles. Raw mentions remain the source of truth.
      db.exec(`INSERT OR IGNORE INTO ct_resolution_key(lookup,input_seq)
        SELECT json_array('name',a.normalized_alias),i.seq
        FROM document_entity_mentions m JOIN ct_input i ON i.document_id=m.document_id
        JOIN json_each(m.metadata_json,'$.provenance.matches') hit
        JOIN entity_aliases a ON a.entity_id=m.entity_id AND a.alias=json_extract(hit.value,'$.text')
        WHERE m.method='content_identity_match' AND NOT instr(m.metadata_json,'"explicit_ticker"')
          AND i.seq=(SELECT max(seq) FROM ct_input WHERE document_id=m.document_id)`);
      db.exec(`UPDATE ct_input SET state='pending' WHERE state IN ('resolved','unresolved','baseline')
        AND seq IN (SELECT input_seq FROM ct_resolution_key WHERE lookup IN (
          SELECT json_array('name',normalized_alias) FROM entity_aliases
            WHERE valid_from IS NOT NULL OR valid_to IS NOT NULL
          UNION ALL SELECT ${code} FROM entity_identifiers i WHERE i.valid_from IS NOT NULL OR i.valid_to IS NOT NULL
            OR i.entity_id IN (SELECT to_entity_id FROM entity_relations WHERE relation_type='listed_as' AND status='active'
              GROUP BY to_entity_id HAVING count(*)>1 OR count(valid_from)>0 OR count(valid_to)>0)
            OR (i.namespace='ticker' AND i.authority<>i.scope)))`);
    }
    if (!rule) for(const row of db.prepare(`SELECT i.seq,d.source_id,d.raw_metadata_json FROM ct_input i JOIN documents d ON d.id=i.document_id
      WHERE i.state IN ('resolved','unresolved','baseline') AND NOT EXISTS
        (SELECT 1 FROM ct_input n WHERE n.document_id=i.document_id AND n.seq>i.seq)
      AND (instr(d.raw_metadata_json,'"entity_hints"') OR instr(d.raw_metadata_json,'"company_'))`).iterate())
      indexInput(db,row.seq,documentEntityHints({source_id:row.source_id,raw_metadata:JSON.parse(row.raw_metadata_json)}));
  }
  if (rule && rule.version !== ENTITY_RESOLUTION_VERSION) {
    // Only inputs indexed under an affected name need a second decision.
    // This does not invalidate an entire publisher's completed checkpoint.
    const revisit = db.prepare(`UPDATE ct_input SET state='pending'
      WHERE seq IN (SELECT input_seq FROM ct_resolution_key WHERE lookup=?)
        AND state IN ('resolved','unresolved','baseline')
        AND NOT EXISTS (SELECT 1 FROM ct_input n WHERE n.document_id=ct_input.document_id AND n.seq>ct_input.seq)`);
    for (const alias of metroAliases) revisit.run(JSON.stringify(["name", normalizeEntityText(alias)]));
  }
  if(rule?.version==="1.0.2") {
    db.exec(`UPDATE ct_input SET state='pending' WHERE state='unresolved' AND seq IN (
      SELECT (SELECT max(seq) FROM ct_input WHERE document_id=u.document_id)
      FROM unresolved_entity_mentions u WHERE u.reason='uncorroborated_alias' AND u.resolved_at IS NULL)`);
  } else if(rule && rule.version!=="1.0.1" && rule.version!==ENTITY_RESOLUTION_VERSION)
    db.exec(`UPDATE ct_input SET state='pending' WHERE state IN ('resolved','unresolved','baseline')
      AND NOT EXISTS(SELECT 1 FROM ct_input n WHERE n.document_id=ct_input.document_id AND n.seq>ct_input.seq)`);
  db.prepare("INSERT OR REPLACE INTO ct_resolution_rule VALUES(1,?)").run(ENTITY_RESOLUTION_VERSION);
}
