import { syncListings } from "./entities/tracking.js";
import { rebuildEventForStory } from "./atlasEvents.js";
import { attachDocumentToStory } from "./atlasStories.js";
import { normalizeEntityMaster, normalizeEntityRelation } from "./entities/normalize.js";
import { resolveDocumentEntities } from "./entities/resolve.js";
import { setImmediate } from "node:timers/promises";

export function processSourceResult(store, runId, result, now = new Date().toISOString()) {
  const steps = processSourceResultSteps(store, runId, result, now);
  let step;
  do { step = steps.next(); } while (!step.done);
  return step.value;
}

// Keep the same canonical writes, yielding only after a complete document and
// its transactions. A bounded RSS batch must not monopolize the API event loop.
export async function processSourceResultCooperatively(store, runId, result, now = new Date().toISOString()) {
  const steps = processSourceResultSteps(store, runId, result, now);
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    await setImmediate();
  }
}

// Re-evaluate a bounded recent window on collector startup, including HTTP 304.
// A new match is not a new observation or a reason to republish an event.
export async function refreshPublisherLinks(store, sourceId, matchTitle, now) {
  const revision = matchTitle.revision ?? "unversioned";
  const previous = store.db.prepare("SELECT * FROM ct_publisher_progress WHERE source_id=?").get(sourceId);
  let cursor = previous?.revision === revision ? previous : null;
  if (cursor?.completed_at && matchTitle.revision) return 0;
  if (cursor?.completed_at) cursor = null;
  const since = cursor?.since_at ?? new Date(Date.parse(now) - 7 * 86400000).toISOString();
  const through = cursor?.through_at ?? now;
  const save = store.db.prepare(`INSERT OR REPLACE INTO ct_publisher_progress
    (source_id,revision,since_at,through_at,observed_at,document_id,reviewed,changed,completed_at)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  let reviewed = cursor?.reviewed ?? 0;
  let changed = 0;
  const priorChanges = cursor?.changed ?? 0;
  // Every window has one high-water mark. A batch commits its checkpoint
  // together with the ordinary resolver writes. A crash repeats no commits.
  while (true) {
    const rows = store.recentPublisherDocuments(sourceId, since, through, cursor);
    store.transaction(() => {
      for (const { id } of rows) {
        const update = store.updatePublisherHints(id, matchTitle);
        if (!update) continue;
        resolveDocumentEntities(store, update.document, update.lineage, now);
        for (const story of update.stories) store.refreshStoryEntityLinks(story.story_id, now);
        changed++;
      }
      reviewed += rows.length;
      if (rows.length) cursor = { observed_at: rows.at(-1).observed_at, document_id: rows.at(-1).id };
      save.run(sourceId, revision, since, through, cursor?.observed_at ?? null, cursor?.document_id ?? null,
        reviewed, priorChanges + changed, rows.length ? null : now);
    });
    if (!rows.length) return changed;
    await setImmediate();
  }
}

function* processSourceResultSteps(store, runId, result, now) {
  if (result.macro_batch) {
    return store.transaction(() => {
      const rawFetchIds = store.saveRawFetches(runId, result.source_id, result.fetches, result.finished_at || now);
      let evidenceDocumentId = null;
      const releaseDocuments = new Map();
      for (const document of result.documents || []) {
        const rawIndex = document.raw_metadata?.raw_fetch_index ?? 0;
        const savedDocument = store.upsertDocument(document, runId, rawFetchIds[rawIndex] || null, now);
        evidenceDocumentId = savedDocument.document.id;
        if (document.raw_metadata?.macro_release_id) releaseDocuments.set(document.raw_metadata.macro_release_id, evidenceDocumentId);
      }
      const batches = result.macro_batch.kind === "release_set" ? result.macro_batch.batches : [result.macro_batch];
      const saved = { insertedCount: 0, updatedCount: 0 };
      for (const batch of batches) {
        const counts = store.saveMacroBatch(batch, {
          sourceId: result.source_id, runId, rawFetchIds, fetchedAt: result.finished_at || now, persistedAt: now,
          evidenceDocumentId: batch.release ? releaseDocuments.get(batch.release.id) || (batches.length === 1 ? evidenceDocumentId : null) : null
        });
        saved.insertedCount += counts.insertedCount;
        saved.updatedCount += counts.updatedCount;
      }
      return { ...saved, itemCount: result.counts.processed_item_count, processedItemCount: result.counts.processed_item_count,
        failedItemCount: result.counts.failed_count, status: result.status, completeness: result.completeness,
        warnings: result.warnings, eventCount: 0, entityCount: 0, relationCount: 0, snapshotId: null,
        httpStatus: result.fetches.find((f) => f.http_status)?.http_status ?? null };
    });
  }
  const rawFetchIds = store.saveRawFetches(runId, result.source_id, result.fetches, result.finished_at || now);
  let insertedCount = 0;
  let updatedCount = 0;
  let eventCount = 0;
  let processedItemCount = result.counts?.processed_item_count ?? result.documents?.length ?? 0;
  let failedItemCount = result.counts?.failed_count ?? 0;
  let resultStatus = result.status;
  let completeness = { ...(result.completeness || {}) };
  const warnings = [...(result.warnings || [])];

  let structured = { entityIds: [], relationCount: 0, snapshotId: null };
  if (Array.isArray(result.master_items)) {
    const entityIds = new Set();
    const relationIds = new Set();
    const members = [];
    let persistenceFailures = 0;
    for (const [index, item] of result.master_items.entries()) {
      const entities = item.entities.map((entity) => normalizeEntityMaster(entity, result.source_id));
      const relations = item.relations.map(normalizeEntityRelation);
      try {
        store.ingestEntityMasterItem({
          entities,
          relations,
          sourceId: result.source_id,
          sourceRunId: runId,
          rawFetchIds
        }, result.finished_at || now);
        for (const entity of entities) {
          entityIds.add(entity.id);
          members.push({ entityId: entity.id, identifierId: entity.identifiers?.[0]?.id || null });
        }
        for (const relation of relations) relationIds.add(relation.id);
      } catch (error) {
        persistenceFailures += 1;
        warnings.push(`entity_master_item_persistence_failed:${String(item.key || index).slice(0, 120)}`);
      }
      yield;
    }
    processedItemCount = Math.max(0, processedItemCount - persistenceFailures);
    failedItemCount += persistenceFailures;
    if (persistenceFailures > 0) {
      resultStatus = "partial";
      completeness = { ...completeness, status: "partial", snapshot_complete: false };
    }
    const snapshotId = store.finalizeEntityMasterSnapshot({
      sourceId: result.source_id,
      sourceRunId: runId,
      members,
      completeness: {
        ...completeness,
        upstream_item_count: result.counts?.upstream_item_count ?? null
      },
      warnings
    }, result.finished_at || now);
    structured = { entityIds: [...entityIds], relationCount: relationIds.size, snapshotId };
  } else {
    const entities = (result.entities || []).map((entity) => normalizeEntityMaster(entity, result.source_id));
    const relations = (result.relations || []).map(normalizeEntityRelation);
    if (entities.length > 0 || relations.length > 0) {
    structured = store.ingestEntityMaster({
      entities,
      relations,
      sourceId: result.source_id,
      sourceRunId: runId,
      rawFetchIds,
      completeness: {
        ...(result.completeness || {}),
        upstream_item_count: result.counts?.upstream_item_count ?? null
      },
      warnings: result.warnings || []
    }, result.finished_at || now);
    }
  }

  if (structured.entityIds.length || structured.relationCount) {
    if (store.db.prepare("SELECT started_at FROM ct_control").get()?.started_at)
      store.transaction(()=>syncListings(store.db,new Date().toISOString()));
    yield* resumeEvidence(store,now);
  }
  for (const document of result.documents || []) {
    const rawFetchIndex = Number(document.raw_metadata?.raw_fetch_index);
    const rawFetchId = Number.isInteger(rawFetchIndex) && rawFetchIndex >= 0 ? rawFetchIds[rawFetchIndex] : rawFetchIds[0];
    const saved = store.transaction(() => {
      const saved = store.upsertDocument(document, runId, rawFetchId || null, now);
      store.saveDocumentObservation(saved.document.id, {
        sourceId: result.source_id,
        sourceRunId: runId,
        rawFetchId: rawFetchId || null,
        sourceTargetId: document.raw_metadata?.source_target_id || null,
        discoveredUrl: document.raw_metadata?.discovered_url || document.canonical_url || null,
        observedAt: document.observed_at || document.fetched_at || now,
        metadata: {
          discovery_provider: document.raw_metadata?.discovery_provider || null,
          provider_query_scope: document.raw_metadata?.provider_query_scope || null
        }
      }, now);
      return saved;
    });
    if (saved.inserted) insertedCount += 1;
    else updatedCount += 1;

    if (saved.observationOnly) { yield; continue; }

    if (!saved.resolutionUnchanged) resolveDocumentEntities(store, saved.document, {
      sourceId: result.source_id,
      sourceRunId: runId,
      rawFetchId: rawFetchId || null
    }, now);
    if (saved.linksOnly) {
      for (const story of store.companyNewsStories([saved.document.id])) store.refreshStoryEntityLinks(story.id, now);
      yield;
      continue;
    }
    const story = attachDocumentToStory(store, saved.document, now);
    store.refreshStoryEntityLinks(story.storyId, now);
    const event = rebuildEventForStory(store, story.storyId, now);
    if (event) eventCount += 1;
    yield;
  }

  return {
    itemCount: processedItemCount,
    processedItemCount,
    failedItemCount,
    status: resultStatus,
    completeness,
    warnings,
    insertedCount,
    updatedCount,
    eventCount,
    httpStatus: result.fetches?.find((fetch) => fetch.http_status)?.http_status ?? null,
    entityCount: structured.entityIds.length,
    relationCount: structured.relationCount,
    snapshotId: structured.snapshotId
  };
}

// Restart and master reconciliation use the normal resolver, never a new fetch.
export function* resumeEvidence(store,now,includeUnresolved = false) {
  const states = includeUnresolved === "all" ? "('pending','resolved','unresolved','baseline')" : includeUnresolved ? "('pending','unresolved')" : "('pending')";
  const rows = store.db.prepare(`SELECT seq,document_id FROM ct_input i WHERE state IN ${states}
    AND NOT EXISTS (SELECT 1 FROM ct_input WHERE document_id=i.document_id AND seq>i.seq)
    ORDER BY seq`).all();
  for (const row of rows) {
    store.transaction(() => {
      const job = store.db.prepare(`SELECT * FROM ct_input WHERE seq=? AND state IN ${states}
        AND NOT EXISTS (SELECT 1 FROM ct_input WHERE document_id=? AND seq>?)`).get(row.seq,row.document_id,row.seq);
      if (!job) return;
      const document = store.getDocument(job.document_id,true);
      resolveDocumentEntities(store,document,{
        sourceId:job.source_id,sourceRunId:job.source_run_id,rawFetchId:job.raw_fetch_id
      },now);
      for (const story of store.companyNewsStories([document.id])) store.refreshStoryEntityLinks(story.id,now);
    });
    yield row.seq;
  }
}
