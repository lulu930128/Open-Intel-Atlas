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
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ct_history_window'").get()) {
    for(const row of rows) if(exchangeIds.includes(row.source_id)) {
      row.issuer_history=db.prepare(`SELECT reason,count(*) windows,sum(json_array_length(days)) requested_days,
        min(next_at) next_at,max(finished_at) last_at FROM ct_history_window WHERE source_id=? GROUP BY reason ORDER BY reason`).all(row.source_id);
    }
  }
  return new Map(rows.map(row => [row.source_id, { ...row,
    anchor_overlap: row.anchor_overlap === null ? null : Boolean(row.anchor_overlap) }]));
}

// The status of a single request and the range a source can prove are
// different contracts. Keep these pure for both read-only API and audit.
export function runIssue(run) {
  const message = String(run.error_message || "");
  let warnings = run.warnings;
  if (!Array.isArray(warnings)) {
    try { warnings = JSON.parse(run.warnings_json || "[]"); } catch { warnings = []; }
  }
  if (!Array.isArray(warnings)) warnings = [];
  if (run.http_status === 429) return "http_429";
  if (run.status === "rate_limited" || message.startsWith("gdelt_rate_limit")) return "provider_throttle";
  if (/^Request failed \(UND_ERR_CONNECT_TIMEOUT\)/.test(message)) return "connect_timeout";
  if (/^Request timed out/.test(message)) return "request_timeout";
  if (/^Request failed \((EAI_AGAIN|ENOTFOUND)\)/.test(message)) return "dns_failure";
  if (/^Request failed/.test(message)) return "connection_failure";
  if (/^Scheduler lease expired/.test(message)) return "lease_expired";
  if (/^Invalid JSON/.test(message)) return "invalid_json";
  if (/^gdelt_short_window/.test(message)) return "gdelt_short_window";
  if (/^Invalid GDELT window structure/.test(message)) return "gdelt_response_structure";
  if (/^Invalid Federal Register window structure/.test(message)) return "federal_page_structure";
  if (/^Invalid Nasdaq trade halt/.test(message)) return "halt_feed_structure";
  if (warnings.includes("MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF")) return "mops_no_match";
  if (warnings.includes("MOPS_ROWS_MATCHED_MARKET_PERIOD_UNKNOWN")) return "mops_market_period";
  if (warnings.includes("MOPS_DETAIL_PENDING")) return "mops_detail_pending";
  if (warnings.includes("MOPS_IDENTITY_OR_RANGE_UNVERIFIED") || message === "MOPS_IDENTITY_OR_RANGE_UNVERIFIED")
    return warnings.includes("MOPS_REPEAT_PERIOD_UNVERIFIED") ? "mops_repeat_period" : "mops_identity_or_range";
  for (const reason of ["invalid_halt_identity","invalid_halt_clock","invalid_resumption_clock",
    "invalid_halt_identity_or_clock","gdelt_invalid_or_outside_window","gdelt_empty_unverified",
    "window_page_inconsistent","window_limit_reached"]) if (warnings.includes(reason)) return reason;
  if (run.failed_count > 0) return "rejected_items";
  if (run.status === "failed") return run.http_status >= 400 ? "http_failure" : "collection_failed";
  // A normal continuation is not an incident, including a page of 40.
  if (run.status === "partial" && !warnings.includes("window_page_pending")) return "partial_result";
  return null;
}

export function historyAssessment(source, now, recent = []) {
  const r = source.recovery, h = source.health || {};
  if (!r) return { state:"unknown", reason:"no_checkpoint" };
  const windowed = source.catchup_mode === "window";
  const pages = r.next_page > 0;
  const issuer = r.issuer_history || [];
  const job = issuer.find(row => row.next_at);
  const due = Date.parse(h.expected_next_at);
  const overdue = !h.running && Date.parse(now) > due + Math.max(60_000, Number(source.cadence_ms || 0)) * 2;
  // Successful requests can still repeat one unfinished interval. Use only
  // exact scheduled attempts, not manual reads, live refreshes, or normal
  // continuation pages sharing a date range. A late poll alone is a warning.
  // Scheduled live refreshes alternate with DOC backlog work. Look back
  // only in the bounded run sample and compare like checkpoint attempts.
  const attempts = recent.filter(run=>
    (!run.trigger_kind || ["scheduler","catchup"].includes(run.trigger_kind)) &&
    run.catchup_from === r.pending_from && run.catchup_to === r.pending_to).slice(0,3);
  if (windowed && r.pending_from && r.pending_to && r.reason !== "next_page" &&
      attempts.length === 3 && attempts.every(run =>
        (!run.source_id || run.source_id === source.id) &&
        ["success","partial","failed","rate_limited"].includes(run.status) &&
        !String(run.warnings_json || run.warnings || "").includes("window_page_pending")))
    return { state:"stalled", reason:"checkpoint_not_advancing" };
  if ((pages || (windowed && r.pending_from)) && (overdue || h.consecutive_failures >= 3))
    return { state:"recoverable", reason:overdue ? "checkpoint_overdue" : "repeated_failures" };
  if (job) return { state:"recoverable", reason:"issuer_window_pending" };
  if (issuer.some(row => !["verified","covered_elsewhere"].includes(row.reason)))
    return { state:"unknown", reason:"issuer_windows_unproven" };
  if (windowed) {
    if (r.pending_from || r.deferred_from || r.gap_status === "recovering")
      return { state:"recoverable", reason:pages && r.next_page > 1 ? "page_pending" : "window_pending" };
    if (r.first_gap_at || r.unresolved_windows || r.gap_status !== "none")
      return { state:"unknown", reason:"unresolved_window" };
    if (Date.parse(r.complete_from) < Date.parse(r.complete_through) && Date.parse(r.complete_through) <= Date.parse(now))
      return { state:"verified_window", reason:"contiguous_checkpoint" };
    return { state:"unknown", reason:"no_verified_interval" };
  }
  if (pages) return { state:"recoverable", reason:"publisher_page_pending" };
  if (r.gap_status === "unknown") return { state:"unknown", reason:source.catchup_mode === "latest_only"
    ? "snapshot_continuity_unknown" : "provider_coverage_unknown" };
  if (source.catchup_mode === "latest_only") return { state:"unknown", reason:"adapter_latest_only" };
  return { state:"unknown", reason:"provider_snapshot_only" };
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
    // The previous adapter discarded the tail of a rolling feed. Pin a
    // fresh page zero before resuming, so that shifted offsets cannot skip
    // a row. Legacy linked feeds can keep their exact next-page pointer.
    const progress = source.readerHistory && JSON.parse(state?.page_keys_json || "{}");
    const pending = state?.next_page > 0;
    const bootstrap = source.readerHistory && (pending ? source.readerSnapshot && !progress.snapshot
      : !state?.anchors_json || state.anchors_json === "[]");
    const live = Date.parse(state?.last_refresh_at);
    const liveDue = state?.refresh_due || !Number.isFinite(live) || end >= live+cadence;
    const page = pending && !bootstrap && !liveDue ? state.next_page : 0;
    // Provider snapshots do not implement a date traversal contract.
    return { mode, missedIntervals,
      ...(source.readerHistory && {readerPage:page,readerBootstrap:!!bootstrap,
        ...(page && source.readerSnapshot && {readerSnapshot:progress.snapshot}),
        ...(page && !source.readerSnapshot && {readerSeen:progress.linked || []})}),
      from: overdue ? iso(last) : null, to: overdue ? now : null,
      gapStatus: overdue ? "bounded" : "none" };
  }
  // DOC returns at most 250 articles. Avoid repeatedly filling a full-day
  // window just to bisect it again at each 15-minute update.
  const gdelt = source.id === "gdelt-doc";
  const span = Math.min(maxCatchupMs || 86400000, gdelt ? 1800000 : Infinity);
  // The lease owner enforces Retry-After / backoff before planning. Its first
  // permitted DOC call must replay the failed range, not a fresh live slice
  // just because the cooldown lasted longer than the refresh cadence.
  const pendingDoc = gdelt && state?.pending_from && state.pending_to;
  const docPad = pendingDoc && JSON.parse(state.page_keys_json || "{}").docPad === true;
  const replay = pendingDoc && ["rate_limited","failed"].includes(state.reason);
  // A pre-upgrade first failure on a split page may already have due=1.
  if (pendingDoc && (state.reason === "legacy_doc_window" ||
      (replay && (!state.refresh_due || schedule.consecutive_failures === 1)))) {
    return { mode, missedIntervals, from:state.pending_from, to:state.pending_to,
      page:state.next_page || 1, gapStatus:"recoverable_partial", docHistory:true, ...(docPad && {docPad:true}) };
  }
  const refreshLive = gdelt && state?.gap_status === "recovering"
    && state.last_refresh_at !== state.last_attempt_at
    && end - Date.parse(state.last_refresh_at) >= cadence;
  if (state?.refresh_due || refreshLive) {
    // A persistently malformed historical page must not starve live collection.
    return { mode, missedIntervals, from: iso(end - (gdelt ? span : Math.min(span, cadence * 2))), to: now,
      refresh: true, gapStatus: "recoverable_partial" };
  }
  if (state?.pending_from && state.pending_to) {
    const cursor = source.id === "federal-register" && state.next_page > 1
      ? JSON.parse(state.page_keys_json || "{}").cursor : null;
    return { mode, missedIntervals, from: state.pending_from, to: state.pending_to,
      ...(cursor && { cursor }),
      page: state.next_page || 1, gapStatus: "recoverable_partial",
      ...(gdelt && { docHistory: true }), ...(docPad && {docPad:true}) };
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
  const parsed = valid && !result.not_modified && (responded || page?.offline) && (result.status === "success" || result.processed_item_count > 0);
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
    if (plan.readerPage !== undefined) {
      // A retry cannot advance the cursor. A long retry/backoff yields
      // to a live refresh before draining more history.
      const history = plan.readerPage > 0;
      if (!history && !page?.offline && (parsed || result.not_modified)) state.last_refresh_at=finishedAt;
      // A frozen rejection has a durable disposition and cannot improve on
      // another replay. Preserve the gap while processing subsequent rows.
      // Never advance past a failed write, truncation or partial HTTP page.
      const disposed = valid && !result.truncated && page?.rejected>0 && result.failed_count===page.rejected;
      if ((complete || disposed) && page && (history || plan.readerBootstrap)) {
        state.next_page = page.next;
        if (page.snapshot) state.page_keys_json=JSON.stringify({snapshot:{run:result.run_id,...page.snapshot}});
        if (page.digest) state.page_keys_json=JSON.stringify({linked:[...(plan.readerSeen || []),page.digest]});
        if (!page.next && state.reason==="publisher_page_incomplete") state.reason="provider_coverage_unknown";
      }
      if (history) {
        if (!complete) { state.reason = "publisher_page_incomplete"; state.gap_status = "unknown"; }
        return state;
      }
    }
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
  // A missing article set is never an empty window. After a structural
  // rejection, retry this exact logical range with one extra 15-minute DOC
  // interval of wire overlap. Keep throttling and refresh turns unchanged.
  if (plan.docHistory && !valid && runIssue(result) === "gdelt_response_structure")
    state.page_keys_json = JSON.stringify({docPad:!progress.docPad});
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
  if (!hole && parsed && page?.next && !result.failed_count) {
    return { ...state, ...base, page_keys_json:JSON.stringify({keys:[...seen,...keys], total:page.total, cursor:page.cursor}),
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
    // A first transport failure on an already pending split/empty page also
    // earns one replay. Only a failed replay hands the next lease to live.
    // A refresh consumes that turn without changing historical progress.
    const failedReplay = repeated && ["failed","rate_limited"].includes(previous.reason);
    const due = plan.docHistory && !valid ? failedReplay : previous?.pending_to;
    return { ...state, ...base, next_page:plan.page, refresh_due:due ? 1 : 0,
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
export function windowResult(result, catchup, { next = null, invalid = false, split = false, total = null, cursor = null }) {
  if (!catchup) return result;
  if (!next && !invalid && !split) return { ...result, window_page:{total} };
  return {
    ...result, status:"partial", window_page:{ next, invalid, split, total, ...(cursor && {cursor}) },
    completeness:{ ...result.completeness, status:"partial", truncated:true },
    warnings:[...result.warnings, invalid ? "window_page_inconsistent" : next ? "window_page_pending" : "window_limit_reached"]
  };
}

// A history lease belongs to the same collector as a live poll. A month is
// requested once per issuer, not once per monitored event or retrying check.
const exchangeIds=["twse-material-info","tpex-material-info"];
import {issuerPeriods,taipeiDay as civilDay,midnight as dayStart} from "./entities/issuerPeriods.js";

export function initializeIssuerRecovery(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS issuer_day ON documents(source_id,json_extract(raw_metadata_json,'$.company_code'),published_at)
      WHERE json_extract(raw_metadata_json,'$.company_code') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ct_history_window(
    source_id TEXT NOT NULL,company_id TEXT NOT NULL,symbol TEXT NOT NULL,start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,days TEXT NOT NULL,next_at TEXT,lease_until TEXT,attempt INTEGER NOT NULL DEFAULT 0,
    run_id TEXT REFERENCES source_runs(id),reason TEXT NOT NULL,finished_at TEXT,
    PRIMARY KEY(source_id,company_id,start_at,end_at));
    CREATE TRIGGER IF NOT EXISTS history_is_not_exchange_batch BEFORE INSERT ON ct_window
      WHEN (SELECT trigger_kind FROM source_runs WHERE id=NEW.run_id)='issuer_history'
      BEGIN SELECT RAISE(IGNORE); END;
    CREATE INDEX IF NOT EXISTS recovery_due ON ct_history_window(next_at);
    CREATE INDEX IF NOT EXISTS recovery_scope ON ct_history_window(source_id,company_id,end_at);
    CREATE TABLE IF NOT EXISTS ct_history_clock(id INTEGER PRIMARY KEY CHECK(id=1),next_at TEXT,plan_at TEXT);
    INSERT OR IGNORE INTO ct_history_clock(id) VALUES(1);
    CREATE TRIGGER IF NOT EXISTS history_due_changed AFTER UPDATE OF requested_from,requested_to ON ct_due
      WHEN NEW.requested_from IS NOT NULL AND NEW.source_id IN ('twse-material-info','tpex-material-info')
        AND (NEW.requested_from IS NOT OLD.requested_from OR NEW.requested_to IS NOT OLD.requested_to)
      BEGIN UPDATE ct_history_clock SET plan_at=NULL; END;
    CREATE TRIGGER IF NOT EXISTS wake_checked_window AFTER UPDATE OF reason ON ct_window
      WHEN NEW.reason='DATED_DISCLOSURE_BATCH' AND OLD.reason IS NULL BEGIN
      UPDATE ct_due SET next_at=min(next_at,NEW.finished_at)
      WHERE owner IS NULL AND source_id=NEW.source_id AND requested_to>=NEW.start_at AND requested_from<=NEW.end_at;
    END;
    CREATE TRIGGER IF NOT EXISTS wake_assessed_company AFTER UPDATE OF disposition ON ct_work
      WHEN NEW.disposition IS NOT OLD.disposition AND NEW.disposition IS NOT NULL BEGIN
      UPDATE ct_due SET next_at=min(next_at,NEW.recorded_at)
        WHERE NEW.recorded_at IS NOT NULL AND owner IS NULL AND requested_from IS NOT NULL
          AND source_id=(SELECT source_id FROM ct_association WHERE seq=NEW.association)
          AND item_id IN (SELECT id FROM ct_item WHERE company_id IN
            (SELECT json_extract(j.value,'$.entity_id') FROM ct_association a,json_each(a.links_json) j WHERE a.seq=NEW.association));
    END;
    CREATE TRIGGER IF NOT EXISTS wake_checked_company AFTER INSERT ON ct_association
    WHEN NEW.links_json<>'[]' BEGIN
      UPDATE ct_due SET next_at=min(next_at,NEW.recorded_at)
      WHERE owner IS NULL AND requested_from IS NOT NULL AND source_id=NEW.source_id AND item_id IN
        (SELECT id FROM ct_item WHERE company_id IN (SELECT json_extract(value,'$.entity_id') FROM json_each(NEW.links_json)));
    END;`);
  if(!db.prepare("PRAGMA table_info(ct_history_clock)").all().some(c=>c.name==="filing_rule"))
    db.exec("ALTER TABLE ct_history_clock ADD COLUMN filing_rule INTEGER NOT NULL DEFAULT 1");
  if(db.prepare("SELECT filing_rule FROM ct_history_clock").get().filing_rule<4)
    db.exec(`UPDATE ct_history_window SET reason='recheck_filing_proof',next_at=start_at
      WHERE reason='unverified_response' AND next_at IS NULL AND lease_until IS NULL;
      UPDATE ct_history_clock SET filing_rule=4,plan_at=NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS ct_due_source_item ON ct_due(source_id,item_id) WHERE requested_from IS NOT NULL;
    CREATE INDEX IF NOT EXISTS recovery_listing ON ct_history_window(source_id,symbol) WHERE next_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS wake_proof_capability AFTER UPDATE OF enabled,coverage_json,catchup_mode ON sources
    WHEN NEW.enabled IS NOT OLD.enabled OR NEW.coverage_json IS NOT OLD.coverage_json OR NEW.catchup_mode IS NOT OLD.catchup_mode BEGIN
      UPDATE ct_due SET next_at=min(next_at,NEW.updated_at)
        WHERE source_id=NEW.id AND owner IS NULL AND requested_from IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS wake_history_listing AFTER INSERT ON ct_listing
      WHEN NEW.exchange IN ('TWSE','TPEX')
      AND NOT EXISTS(SELECT 1 FROM ct_listing l WHERE seq=(SELECT max(seq) FROM ct_listing
        WHERE company_id=NEW.company_id AND security_id=NEW.security_id AND seq<NEW.seq)
        AND l.active=NEW.active AND l.symbol=NEW.symbol AND l.exchange=NEW.exchange
        AND l.valid_from IS NEW.valid_from AND l.valid_to IS NEW.valid_to) BEGIN
      UPDATE ct_history_clock SET plan_at=NULL WHERE plan_at IS NOT NULL;
      UPDATE ct_history_window SET next_at=NEW.recorded_at,reason='recheck_filing_proof'
        WHERE source_id=CASE WHEN NEW.exchange='TWSE' THEN 'twse-material-info' ELSE 'tpex-material-info' END
        AND symbol=NEW.symbol AND lease_until IS NULL AND next_at IS NULL
        AND (reason='listing_conflict' OR (reason='market_period_unknown' AND company_id=NEW.company_id
          AND NEW.valid_from IS NOT NULL AND NEW.valid_to IS NOT NULL));
      UPDATE ct_due SET next_at=min(next_at,NEW.recorded_at) WHERE owner IS NULL AND requested_from IS NOT NULL
        AND source_id=CASE WHEN NEW.exchange='TWSE' THEN 'twse-material-info' ELSE 'tpex-material-info' END
        AND item_id IN (SELECT id FROM ct_item WHERE company_id IN
          (SELECT company_id FROM ct_listing WHERE exchange=NEW.exchange AND symbol=NEW.symbol));
    END;
    CREATE TRIGGER IF NOT EXISTS wake_history_filing AFTER INSERT ON ct_association
      WHEN NEW.source_id IN ('twse-material-info','tpex-material-info') AND NEW.links_json<>'[]' BEGIN
      UPDATE ct_history_window SET next_at=NEW.recorded_at,reason='recheck_filing_proof'
        WHERE source_id=NEW.source_id AND company_id IN (SELECT json_extract(value,'$.entity_id')
          FROM json_each(NEW.links_json) WHERE json_extract(value,'$.role')='issuer'
          AND json_extract(value,'$.method')='structured_identifier')
        AND reason IN ('no_identity_proof','unverified_response') AND lease_until IS NULL AND finished_at<NEW.recorded_at
        AND EXISTS(SELECT 1 FROM documents d WHERE d.id=NEW.document_id AND d.source_id=NEW.source_id
          AND json_extract(d.raw_metadata_json,'$.company_code')=ct_history_window.symbol
          AND d.published_at BETWEEN start_at AND end_at AND d.first_seen_at>ct_history_window.finished_at);
    END;`);
}

export function planIssuerDays(db,at) {
  const today=civilDay(at),days=new Map(),period=issuerPeriods(db);
  for(const w of db.prepare("SELECT source_id,start_at FROM ct_window WHERE reason='DATED_DISCLOSURE_BATCH'").all())
    days.set(w.source_id+"|"+civilDay(w.start_at),true);
  const backlog=db.prepare(`SELECT DISTINCT d.source_id,i.company_id,l.symbol,d.requested_from,d.requested_to
    FROM ct_due d CROSS JOIN ct_item i ON i.id=d.item_id CROSS JOIN ct_listing l INDEXED BY ct_listing_owner ON l.company_id=i.company_id
    WHERE d.requested_from IS NOT NULL AND d.source_id IN ('twse-material-info','tpex-material-info')
    AND l.exchange=CASE WHEN d.source_id='twse-material-info' THEN 'TWSE' ELSE 'TPEX' END
    AND (l.active=1 OR l.valid_to IS NOT NULL) AND l.seq=(SELECT max(seq) FROM ct_listing WHERE company_id=l.company_id AND security_id=l.security_id)
    ORDER BY d.requested_from`).all();
  const months=new Map(),segments=new Map(),calendar=new Map();
  for(const item of backlog) {
    const last=civilDay(item.requested_to);
    for(let date=civilDay(item.requested_from);date<=last&&date<today;date=calendar.get(date)){
      if(!calendar.has(date)) calendar.set(date,iso(Date.parse(date)+86400000).slice(0,10));
      if(days.has(item.source_id+"|"+date)) continue;
      const month=date.slice(0,7),key=JSON.stringify([item.source_id,item.company_id,month]);
      const scope=key+"|"+item.symbol;
      if(!segments.has(scope)) {
        const start_at=dayStart(month+"-01"),end_at=iso(Math.min(Date.parse(dayStart(today)),
          Date.parse(dayStart(iso(Date.UTC(+month.slice(0,4),+month.slice(-2),1)).slice(0,10))))-1);
        if(period({...item,start_at,end_at})) {
          segments.set(scope,{...item,start_at,end_at,days:new Set()});
        } else {
          const lookup=new Map();
          let segment;
          for(let d=month+"-01";d<today&&d.startsWith(month);d=iso(Date.parse(d)+86400000).slice(0,10)) {
            const start_at=dayStart(d),end_at=iso(Date.parse(start_at)+86399999);
            const listing=period({...item,start_at,end_at});
            if(!listing) {segment=null;continue;}
            if(segment?.seq!==listing.seq) segment={...item,seq:listing.seq,start_at,days:new Set()};
            segment.end_at=end_at;
            lookup.set(d,segment);
          }
          segments.set(scope,lookup);
        }
      }
      const range=segments.get(scope);
      const m=range instanceof Map?range.get(date):range;
      if(m) {months.set(scope+m.start_at,m);m.days.add(date);}
    }
  }
  const insert=db.prepare(`INSERT OR IGNORE INTO ct_history_window
    (source_id,company_id,symbol,start_at,end_at,days,next_at,reason) VALUES(?,?,?,?,?,?,?,'planned')`);
  const previous=db.prepare(`SELECT rowid,* FROM ct_history_window WHERE source_id=? AND company_id=? AND symbol=?
    AND end_at>=? AND start_at<=? ORDER BY end_at DESC`);
  const extend=db.prepare("UPDATE ct_history_window SET days=? WHERE rowid=? AND lease_until IS NULL");
  const resume=db.prepare("UPDATE ct_history_window SET reason='recheck_filing_proof',next_at=? WHERE rowid=? AND next_at IS NULL AND lease_until IS NULL");
  let added=0;
  for(const m of months.values()) {
    const {start_at:start,end_at:end}=m;
    const prior=previous.all(m.source_id,m.company_id,m.symbol,start,end).filter(period);
    const uncovered=new Set(m.days);
    for(const w of prior) {
      const requested=new Set(JSON.parse(w.days)),before=requested.size;
      for(const d of uncovered) {
        const t=dayStart(d);
        if(w.start_at<=t&&t<=w.end_at) {requested.add(d);uncovered.delete(d);}
      }
      const retry=w.reason==="listing_conflict" || (w.reason==="covered_elsewhere" && requested.size>before) ||
          (w.reason==="market_period_unknown" && period(w).valid_from && period(w).valid_to);
      if(requested.size>before && (retry||w.next_at)) extend.run(JSON.stringify([...requested].sort()),w.rowid);
      if(retry) resume.run(at,w.rowid);
      if(!uncovered.size) break;
    }
    if(!uncovered.size) continue;
    added+=insert.run(m.source_id,m.company_id,m.symbol,start,end,JSON.stringify([...m.days].sort()),at).changes;
  }
  db.prepare("UPDATE ct_history_clock SET plan_at=?").run(iso(Date.parse(dayStart(today))+86400000));
  return added;
}

export function claimIssuerHistory(store,at,busy) {
  const db=store.db;
  const clock=db.prepare("SELECT * FROM ct_history_clock WHERE (SELECT enabled FROM ct_control)=1").get();
  if(!clock || clock.next_at>at) return;
  return store.transaction(()=>{
    if(!clock.plan_at||clock.plan_at<=at) planIssuerDays(db,at);
    const job=db.prepare(`SELECT w.rowid,w.*,a.next_due_at AS deadline FROM ct_history_window w JOIN sources s ON s.id=w.source_id
      JOIN source_schedule_state a ON a.source_id=w.source_id
      WHERE s.enabled=1 AND w.next_at<=? AND (w.lease_until IS NULL OR w.lease_until<=?)
        AND a.next_due_at>? AND a.lease_owner IS NULL AND (a.backoff_until IS NULL OR a.backoff_until<=?)
        AND w.source_id NOT IN (?,?)
      ORDER BY w.next_at,w.rowid LIMIT 1`).get(at,at,iso(Date.parse(at)+15000),at,
        ...exchangeIds.map(id=>busy.has(id)?id:""));
    if(!job) return;
    const lease=iso(Date.parse(at)+120000);
    if(job.deadline>lease) job.deadline=lease;
    if(job.lease_until) db.prepare(`UPDATE source_runs SET status='failed',finished_at=?,error_type='ProcessInterrupted',
        error_message='Issuer history lease expired' WHERE status='running' AND trigger_kind='issuer_history'
        AND source_id=? AND started_at<=?`).run(at,job.source_id,job.lease_until);
    const period=issuerPeriods(db);
    const valid=period(job);
    const other=db.prepare(`SELECT * FROM ct_history_window WHERE source_id=? AND company_id=? AND reason='verified'
      AND end_at>=? AND start_at<=?`).all(job.source_id,job.company_id,job.start_at,job.end_at).filter(period);
    const batch=db.prepare(`SELECT 1 FROM ct_window WHERE source_id=? AND reason='DATED_DISCLOSURE_BATCH'
      AND start_at<=? AND end_at>=?`);
    if(!valid || JSON.parse(job.days).every(d=>{
      const start=dayStart(d),end=iso(Date.parse(start)+86399999);
      return batch.get(job.source_id,start,end)||other.some(w=>w.start_at<=start&&w.end_at>=end);
    })) {
      db.prepare("UPDATE ct_history_window SET next_at=NULL,lease_until=NULL,reason=? WHERE rowid=?")
        .run(valid?"covered_elsewhere":"listing_conflict",job.rowid);
      return;
    }
    db.prepare("UPDATE ct_history_window SET attempt=attempt+1,lease_until=? WHERE rowid=?").run(iso(Date.parse(at)+120000),job.rowid);
    // Only one public MOPS query chain in flight across both exchanges.
    db.prepare("UPDATE ct_history_clock SET next_at=?").run(iso(Date.parse(at)+120000));
    return job;
  });
}

export function finishIssuerHistory(store,job,result,at) {
  store.transaction(()=>{
    const db=store.db;
    const success=result.status==="success" && !result.failed_count && !result.truncated && result.upstream_item_count>0 &&
      db.prepare(`SELECT 1 FROM source_runs r WHERE id=? AND source_id=? AND trigger_kind='issuer_history'
        AND catchup_from=? AND catchup_to=? AND status='success' AND failed_count=0 AND truncated=0
        AND upstream_item_count=? AND EXISTS(SELECT 1 FROM raw_fetch_records f WHERE f.source_run_id=r.id
          AND f.source_id=r.source_id AND f.http_status=200 AND f.payload_truncated=0 AND f.payload_digest IS NOT NULL)`)
        .get(result.run_id??null,job.source_id,job.start_at,job.end_at,result.upstream_item_count);
    const ok=success && issuerPeriods(db)(job);
    const limited=result.http_status===429;
    const retry=iso(Date.parse(at)+(result.status==="partial"?60000:Math.min(86400000,3600000*2**Math.min(job.attempt,5))));
    const next=result.retry_after_at>retry?result.retry_after_at:retry;
    const reason=ok?"verified":success?"listing_conflict":result.status==="success"?"unverified_response":
      limited?"rate_limited":result.warnings?.includes("MOPS_DETAIL_PENDING")?"detail_pending":
      result.warnings?.includes("MOPS_ROWS_MATCHED_MARKET_PERIOD_UNKNOWN")?"market_period_unknown":
      result.warnings?.includes("MOPS_NO_MATCH_WITHOUT_ISSUER_PROOF")?"no_identity_proof":
      (result.warnings?.includes("MOPS_IDENTITY_OR_RANGE_UNVERIFIED")||result.error_message==="MOPS_IDENTITY_OR_RANGE_UNVERIFIED")?"unverified_response":"temporary_failure";
    const terminal=["verified","no_identity_proof","unverified_response","market_period_unknown","listing_conflict"].includes(reason);
    if(!db.prepare(`UPDATE ct_history_window SET run_id=?,reason=?,finished_at=?,next_at=?,lease_until=NULL
      WHERE rowid=? AND attempt=? AND source_id=? AND company_id=? AND symbol=? AND start_at=? AND end_at=?
        AND (lease_until IS NOT NULL OR reason='planned')`).run(result.run_id??null,reason,at,terminal?null:next,
          job.rowid,job.attempt+1,job.source_id,job.company_id,job.symbol,job.start_at,job.end_at).changes)return;
    db.prepare("UPDATE ct_history_clock SET next_at=?").run(limited || result.retry_after_at?next:
      reason==="temporary_failure"?iso(Date.parse(at)+60000):at);

    if(terminal) db.prepare(`UPDATE ct_due SET next_at=min(next_at,?) WHERE source_id=? AND owner IS NULL
        AND item_id IN (SELECT id FROM ct_item WHERE company_id=?) AND requested_from<=? AND requested_to>=?`)
      .run(at,job.source_id,job.company_id,job.end_at,job.start_at);
  });
}
