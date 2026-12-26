// A completed request, a successful parse and a proven interval are distinct.
// Only a scheduled, fully traversed window may advance the last one.
export function initializeRecovery(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS source_recovery (
    source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
    last_attempt_at TEXT NOT NULL, last_response_at TEXT, last_parse_at TEXT,
    complete_from TEXT, complete_through TEXT,
    pending_from TEXT, pending_to TEXT, next_page INTEGER,
    gap_status TEXT NOT NULL CHECK(gap_status IN ('none','recovering','unknown')),
    reason TEXT, anchor_overlap INTEGER, anchors_json TEXT NOT NULL,
    page_keys_json TEXT NOT NULL, refresh_due INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS source_recovery_gaps (
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    window_from TEXT NOT NULL, window_to TEXT NOT NULL,
    reason TEXT NOT NULL, recorded_at TEXT NOT NULL, source_run_id TEXT,
    PRIMARY KEY(source_id,window_from,window_to)
  )`);
  const fields = new Set(db.prepare("PRAGMA table_info(source_recovery)").all().map(c => c.name));
  for (const field of ["scan_through", "first_gap_at", "last_refresh_at", "provider_retry_at", "local_retry_at", "legacy_seed_at", "deferred_from", "deferred_to"]) {
    if (!fields.has(field)) db.exec(`ALTER TABLE source_recovery ADD COLUMN ${field} TEXT`);
  }
}

// Called under the existing scheduler's initialization transaction, once per
// legacy DOC installation. Modern scheduled requests use maxrecords=250.
// First repair the most recent saturated run, the adjacent zero and all time
// since. Then traverse the earlier known range without starving live refresh.
export function seedLegacyDocWindows(db, source, now) {
  const previous = db.prepare("SELECT * FROM source_recovery WHERE source_id=?").get(source.id);
  if (previous?.legacy_seed_at || previous?.complete_through || previous?.scan_through) return;
  const legacy = db.prepare(`SELECT r.catchup_from, r.upstream_item_count FROM source_runs r
    JOIN raw_fetch_records f ON f.source_run_id=r.id AND f.source_id=r.source_id
    WHERE r.source_id=? AND r.status IN ('success','partial') AND r.catchup_from IS NOT NULL
    AND (r.upstream_item_count>=40 OR r.upstream_item_count=0)
    AND (f.request_url LIKE '%&maxrecords=40&%' OR f.request_url LIKE '%&maxrecords=40')
    ORDER BY r.started_at DESC`).all(source.id);
  if (!legacy.length) return;
  const recent = (legacy.find(r=>r.upstream_item_count>=40) || legacy.at(-1)).catchup_from;
  const first = db.prepare("SELECT MIN(catchup_from) at FROM source_runs WHERE source_id=?").get(source.id).at;
  const start = [previous?.pending_from,recent].filter(Boolean).sort()[0];
  if (!Number.isFinite(Date.parse(start)) || start >= now) return;
  const end = iso(Math.min(Date.parse(now), Date.parse(start)+1800000));
  const state = previous ? {...previous} : completionState(null,{mode:"window",from:start,to:end,page:1},
    {status:"failed"},db.prepare("SELECT MAX(finished_at) at FROM source_runs WHERE source_id=?").get(source.id).at);
  Object.assign(state,{legacy_seed_at:now, pending_from:start, pending_to:end,
    deferred_from:first < start ? first : null, deferred_to:first < start ? start : null,
    gap_status:"recovering", reason:"legacy_doc_window", next_page:1,refresh_due:0,page_keys_json:"{}"});
  // The old 15s timeout failed without any HTTP status. Only that local
  // timeout is eligible for one corrected trial after a full polling interval.
  // Do not move a throttle, lease, unknown backoff or provider deadline.
  const last = db.prepare(`SELECT status,http_status,error_message,finished_at FROM source_runs
    WHERE source_id=? ORDER BY started_at DESC LIMIT 1`).get(source.id);
  if (source.timeoutMs > 15000 && previous?.reason === "failed" && !state.provider_retry_at &&
      last.status === "failed" && last.http_status == null && last.finished_at === state.last_attempt_at &&
      last.error_message?.startsWith("Request timed out: https://api.gdeltproject.org/")) {
    const trial = iso(Date.parse(last.finished_at)+source.cadenceMs);
    if (trial < state.local_retry_at && db.prepare(`UPDATE source_schedule_state
      SET next_due_at=?,backoff_until=?,updated_at=? WHERE source_id=? AND lease_owner IS NULL
      AND last_attempt_at=? AND next_due_at=? AND backoff_until=?`)
      .run(trial,trial,now,source.id,last.finished_at,state.local_retry_at,state.local_retry_at).changes)
      state.local_retry_at = trial;
  }
  saveRecovery(db,source.id,state);
}

export function recoveryRows(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_recovery'").get()) return new Map();
  // A read-only consumer may attach to the preceding schema before the
  // collection owner migrates it. Old runs never recorded these fields.
  const fields = new Set(db.prepare("PRAGMA table_info(source_recovery)").all().map(c => c.name));
  const rows = db.prepare(`SELECT source_id,last_attempt_at,last_response_at,last_parse_at,
    complete_from,complete_through,pending_from,pending_to,next_page,gap_status,reason,anchor_overlap,
    scan_through,first_gap_at,
    ${fields.has("legacy_seed_at") ? "legacy_seed_at,deferred_from,deferred_to," : ""}
    ${fields.has("provider_retry_at") ? "provider_retry_at" : "NULL AS provider_retry_at"},
    ${fields.has("local_retry_at") ? "local_retry_at" : "NULL AS local_retry_at"},
    (SELECT COUNT(*) FROM source_recovery_gaps g WHERE g.source_id=r.source_id) AS unresolved_windows
    FROM source_recovery r`).all();
  // A complete snapshot or a reconciled release set proves a narrower
  // claim than a gap-free stream. Expose both instead of resetting the gap.
  const snapshot = db.prepare(`SELECT id AS run_id,finished_at,upstream_item_count,processed_item_count,
      failed_count,inserted_count,updated_count,status,truncated FROM source_runs
      WHERE source_id=? AND finished_at=? AND not_modified=0 ORDER BY started_at DESC LIMIT 1`);
  for (const row of rows) {
    if (!row.last_parse_at || !["bea-gdp-calendar","bea-gdp-release","tw-dgbas-calendar","yahoo-tw-international"].includes(row.source_id)) continue;
    const run = snapshot.get(row.source_id,row.last_parse_at);
    if (!run) continue;
    const complete = run.status==="success" && !run.truncated && !run.failed_count &&
      run.upstream_item_count>0 && run.upstream_item_count===run.processed_item_count;
    row.snapshot = {...run,complete,scope:"last_parsed_snapshot"};
    if (row.source_id.startsWith("bea-gdp-")) {
      row.due_releases = db.prepare(`SELECT count(*) AS known,
        count(CASE WHEN EXISTS (SELECT 1 FROM macro_observations o JOIN raw_fetch_records f
          ON o.raw_fetch_id=f.id AND o.source_run_id=f.source_run_id AND f.request_url=o.source_url
          WHERE o.release_id=r.id AND o.indicator_id='US_REAL_GDP_QOQ_ANNUALIZED'
          AND o.reference_period=r.reference_period AND f.source_id='bea-gdp-release'
          AND o.source_published_at=r.source_published_at AND o.actual IS NOT NULL) THEN 1 END) AS verified
        FROM macro_releases r WHERE release_group='gdp' AND scheduled_at<=?`).get(row.last_parse_at);
      row.due_releases.scheduled_through = row.last_parse_at;
    }
  }
  return new Map(rows.map(row => [row.source_id, { ...row,
    anchor_overlap: row.anchor_overlap === null ? null : Boolean(row.anchor_overlap) }]));
}

const iso = ms => new Date(ms).toISOString();

export function buildCatchupWindow(source, schedule, now, maxCatchupMs, state = null) {
  const mode = source.catchupMode || "latest_only";
  const end = Date.parse(now);
  const cadence = Math.max(60_000, Number(source.cadenceMs || schedule.cadence_ms || 0));
  const last = Date.parse(schedule.last_success_at || "");
  const overdue = Number.isFinite(last) && end - last > cadence * 2;
  const missedIntervals = Number.isFinite(last) ? Math.max(0, Math.floor((end-last)/cadence)-1) : 0;
  if (mode !== "window") {
    // Provider snapshots do not implement a date traversal contract.
    return { mode, missedIntervals, from: overdue ? iso(last) : null, to: overdue ? now : null,
      gapStatus: overdue ? "bounded" : "none" };
  }
  // DOC returns at most 250 articles. Avoid repeatedly filling a full-day
  // window just to bisect it again at each 15-minute update.
  const gdelt = source.id === "gdelt-doc";
  const span = Math.min(maxCatchupMs || 86400000, gdelt ? 1800000 : Infinity);
  // The lease owner enforces Retry-After / backoff before planning. Its first
  // permitted DOC call must replay the failed range, not a fresh live slice
  // just because the cooldown lasted longer than the refresh cadence.
  if (gdelt && state?.pending_from && state.pending_to &&
      ["rate_limited","failed","legacy_doc_window"].includes(state.reason)) {
    return { mode, missedIntervals, from:state.pending_from, to:state.pending_to,
      page:state.next_page || 1, gapStatus:"recoverable_partial" };
  }
  const refreshLive = gdelt && state?.gap_status === "recovering"
    && end - Date.parse(state.last_refresh_at) >= cadence;
  if (state?.refresh_due || refreshLive) {
    // A persistently malformed historical page must not starve live collection.
    return { mode, missedIntervals, from: iso(end - Math.min(span, cadence * 2)), to: now,
      refresh: true, gapStatus: "recoverable_partial" };
  }
  if (state?.pending_from && state.pending_to) {
    return { mode, missedIntervals, from: state.pending_from, to: state.pending_to,
      page: state.next_page || 1, gapStatus: "recoverable_partial" };
  }
  // A failed pre-upgrade attempt may have requested only the latest day.
  // It cannot supersede the older boundary left by a prior successful poll.
  const legacy = [last, Date.parse(schedule.last_catchup_from)].filter(Number.isFinite);
  const cursor = state?.scan_through || state?.complete_through;
  const previous = cursor ? Date.parse(cursor) : Math.min(...legacy);
  const overlap = Math.min(cadence, span / 8, gdelt ? 15000 : 300000);
  const from = Number.isFinite(previous) ? Math.min(end, previous) - overlap : end - span;
  const to = Math.min(end, from + span);
  return { mode, missedIntervals, from: iso(from), to: iso(to), page: 1,
    gapStatus: to < end ? "recoverable_partial" : overdue ? "bounded" : "none" };
}

export function completionState(previous, plan, result, finishedAt) {
  const page = result.window_page;
  const valid = result.status === "success" || result.status === "partial";
  const responded = result.responded || (result.http_status >= 200 && result.http_status < 300) || result.not_modified;
  const parsed = valid && !result.not_modified && responded && (result.status === "success" || result.processed_item_count > 0);
  const complete = parsed && result.status === "success" && !result.failed_count && !result.truncated
    && result.completeness_status === "complete";
  const state = {
    legacy_seed_at: previous?.legacy_seed_at ?? null,
    deferred_from: previous?.deferred_from ?? null, deferred_to: previous?.deferred_to ?? null,
    last_attempt_at: finishedAt,
    // Never infer an upstream Retry-After from the scheduler's local backoff.
    provider_retry_at: result.status === "success" ? null : result.retry_after_at ?? null,
    local_retry_at: result.status === "success" ? null : result.local_retry_at ?? null,
    scan_through: previous?.scan_through ?? previous?.complete_through ?? null,
    first_gap_at: previous?.first_gap_at ?? null,
    last_refresh_at: plan.refresh ? finishedAt : previous?.last_refresh_at ?? finishedAt,
    last_response_at: responded ? finishedAt : previous?.last_response_at ?? null,
    last_parse_at: parsed ? finishedAt : previous?.last_parse_at ?? null,
    complete_from: previous?.complete_from ?? null, complete_through: previous?.complete_through ?? null,
    pending_from: previous?.pending_from ?? null, pending_to: previous?.pending_to ?? null,
    next_page: previous?.next_page ?? null,
    gap_status: previous?.gap_status ?? "none", reason: previous?.reason ?? null,
    anchor_overlap: previous?.anchor_overlap ?? null, anchors_json: previous?.anchors_json ?? "[]",
    page_keys_json: previous?.page_keys_json ?? "{}", refresh_due: 0
  };
  if (plan.mode !== "window") {
    const prior = JSON.parse(state.anchors_json);
    const keys = result.anchor_keys || [];
    if (parsed && keys.length) {
      state.anchor_overlap = prior.length ? Number(keys.some(key => prior.includes(key))) : null;
      if (complete) state.anchors_json = JSON.stringify(keys.slice(0, 64));
    }
    const gap = plan.gapStatus !== "none" || !valid || result.status === "partial" || result.truncated
      || (prior.length && keys.length && !state.anchor_overlap);
    if (gap && state.gap_status !== "unknown") {
      state.gap_status = "unknown";
      state.pending_from = plan.from || previous?.last_parse_at || finishedAt;
      state.pending_to = plan.to || finishedAt;
      state.reason = !valid ? result.status : !complete ? "incomplete_snapshot"
        : state.anchor_overlap ? "overlap_without_history" : "no_continuity_proof";
    }
    return state;
  }
  if (plan.refresh) return state;

  const progress = JSON.parse(state.page_keys_json);
  const seen = new Set(Array.isArray(progress) ? progress : progress.keys);
  const keys = result.anchor_keys || [];
  const duplicate = keys.some(key => seen.has(key));
  const invalid = duplicate || page?.invalid || (progress.total != null && valid && page?.total !== progress.total);
  const base = { pending_from: plan.from, pending_to: plan.to, gap_status:"recovering" };
  const empty = page?.empty && valid && responded && !result.not_modified;
  const repeated = previous?.pending_from === plan.from && previous?.pending_to === plan.to;
  const hole = (empty && repeated && previous.reason === "gdelt_empty_unverified") ||
    (invalid && repeated && previous.reason === "unstable_page" && previous.legacy_seed_at);
  if (empty && !hole) {
    // An explicitly empty ArtList is evidence that the request completed,
    // not proof of zero coverage. Retry the same range on the next cadence.
    // Do not overwrite the beginning of any previous unresolved interval.
    return { ...state, ...base, scan_through:state.deferred_to && plan.from < state.deferred_to ? state.scan_through : plan.to, next_page:1, page_keys_json:"{}",
      reason:"gdelt_empty_unverified", gap_status:"unknown", refresh_due:previous?.pending_to ? 1 : 0 };
  }
  if (invalid && !hole) {
    return { ...state, ...base, page_keys_json:"{}", next_page:1, reason:"unstable_page", refresh_due:1 };
  }
  if (parsed && page?.next && !result.failed_count) {
    return { ...state, ...base, page_keys_json:JSON.stringify({keys:[...seen,...keys], total:page.total}),
      next_page:page.next, reason:"next_page" };
  }
  const duration = Date.parse(plan.to) - Date.parse(plan.from);
  const saturated = parsed && page?.split && !result.failed_count;
  const floor = 15 * 60000;
  if (saturated && duration > floor) {
    return { ...state, ...base, pending_to:iso(Date.parse(plan.from)+Math.max(floor,Math.floor(duration/2))),
      next_page:1, reason:"split_window" };
  }
  if (!complete && !saturated && !hole) {
    return { ...state, ...base, next_page:plan.page, refresh_due:previous?.pending_to ? 1 : 0,
      reason: !valid ? result.status : result.not_modified ? "unverified_304" : "incomplete_window" };
  }
  const behind = Date.parse(finishedAt) - Date.parse(plan.to) > 60000;
  // The traversal cursor may move past an explicitly recorded hole. The
  // contiguous completeness watermark never does, even after restart.
  const older = state.deferred_to && plan.from < state.deferred_to;
  if (saturated || hole) {
    if (!state.first_gap_at || plan.from < state.first_gap_at) state.first_gap_at = plan.from;
    state.gap = { from:plan.from, to:plan.to, run:result.run_id ?? null,
      reason:saturated ? "window_limit_reached" : empty ? "gdelt_empty_unverified" : "unstable_page" };
  } else if (!state.first_gap_at && !older) {
    state.complete_from ||= plan.from;
    state.complete_through = plan.to;
  }
  // Earlier replay has its own cursor. Never move the current coverage
  // watermark backwards or bridge older holes with a later complete page.
  if (state.deferred_to && (older || !behind)) {
    const cursor = older ? plan.to : state.deferred_from;
    if (cursor < state.deferred_to) return { ...state, scan_through:older ? state.scan_through : plan.to,
      deferred_from:cursor,pending_from:cursor,pending_to:iso(Date.parse(cursor)+1800000),
      next_page:1,page_keys_json:"{}",gap_status:"recovering",reason:"earlier_doc_window" };
    return { ...state,deferred_from:null,deferred_to:null,pending_from:null,pending_to:null,
      next_page:null,page_keys_json:"{}",gap_status:"recovering",reason:"next_window" };
  }
  return { ...state, scan_through:plan.to,
    pending_from:behind ? plan.to : null, pending_to:null, next_page:null, page_keys_json:"{}",
    gap_status:behind ? "recovering" : state.first_gap_at ? "unknown" : "none",
    reason:state.gap?.reason || (state.first_gap_at ? "unresolved_window" : behind ? "next_window" : null) };
}

export function saveRecovery(db, sourceId, { gap, ...state }) {
  if (gap) db.prepare(`INSERT INTO source_recovery_gaps
    (source_id,window_from,window_to,reason,recorded_at,source_run_id)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(source_id,window_from,window_to) DO NOTHING`)
    .run(sourceId,gap.from,gap.to,gap.reason,state.last_attempt_at,gap.run);
  const fields = Object.keys(state);
  db.prepare(`INSERT INTO source_recovery (source_id,${fields.join(",")})
    VALUES (?,${fields.map(()=>"?").join(",")})
    ON CONFLICT(source_id) DO UPDATE SET ${fields.map(key=>key+"=excluded."+key).join(",")}`)
    .run(sourceId,...Object.values(state));
}

// Called after provider-specific cursor validation. A one-page manual sample
// is never used as a scheduled coverage checkpoint.
export function windowResult(result, catchup, { next = null, invalid = false, split = false, total = null }) {
  if (!catchup) return result;
  if (!next && !invalid && !split) return { ...result, window_page:{total} };
  return {
    ...result, status:"partial", window_page:{ next, invalid, split, total },
    completeness:{ ...result.completeness, status:"partial", truncated:true },
    warnings:[...result.warnings, invalid ? "window_page_inconsistent" : next ? "window_page_pending" : "window_limit_reached"]
  };
}
