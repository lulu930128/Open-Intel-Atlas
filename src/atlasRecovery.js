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
  for (const field of ["scan_through", "first_gap_at", "last_refresh_at"]) {
    if (!fields.has(field)) db.exec(`ALTER TABLE source_recovery ADD COLUMN ${field} TEXT`);
  }
}

export function recoveryRows(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_recovery'").get()) return new Map();
  const rows = db.prepare(`SELECT source_id,last_attempt_at,last_response_at,last_parse_at,
    complete_from,complete_through,pending_from,pending_to,next_page,gap_status,reason,anchor_overlap,
    scan_through,first_gap_at,
    (SELECT COUNT(*) FROM source_recovery_gaps g WHERE g.source_id=r.source_id) AS unresolved_windows
    FROM source_recovery r`).all();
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
    last_attempt_at: finishedAt,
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
  if (invalid) {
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
  if (!complete && !saturated) {
    return { ...state, ...base, next_page:plan.page, refresh_due:previous?.pending_to ? 1 : 0,
      reason: !valid ? result.status : result.not_modified ? "unverified_304" : "incomplete_window" };
  }
  const behind = Date.parse(finishedAt) - Date.parse(plan.to) > 60000;
  // The traversal cursor may move past an explicitly recorded hole. The
  // contiguous completeness watermark never does, even after restart.
  if (saturated) {
    state.first_gap_at ||= plan.from;
    state.gap = { from:plan.from, to:plan.to, run:result.run_id ?? null };
  } else if (!state.first_gap_at) {
    state.complete_from ||= plan.from;
    state.complete_through = plan.to;
  }
  return { ...state, scan_through:plan.to,
    pending_from:behind ? plan.to : null, pending_to:null, next_page:null, page_keys_json:"{}",
    gap_status:behind ? "recovering" : state.first_gap_at ? "unknown" : "none",
    reason:state.first_gap_at ? "window_limit_reached" : behind ? "next_window" : null };
}

export function saveRecovery(db, sourceId, { gap, ...state }) {
  if (gap) db.prepare(`INSERT INTO source_recovery_gaps
    (source_id,window_from,window_to,reason,recorded_at,source_run_id)
    VALUES (?,?,?,'window_limit_reached',?,?)
    ON CONFLICT(source_id,window_from,window_to) DO NOTHING`)
    .run(sourceId,gap.from,gap.to,state.last_attempt_at,gap.run);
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
