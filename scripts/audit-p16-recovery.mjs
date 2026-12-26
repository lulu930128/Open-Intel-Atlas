// Read-only comparison against a recorded OLA cutover. No raw feed bodies or personal rows.
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
import {readFileSync,writeFileSync} from "node:fs";
import {verificationRoot} from "./lib/verification-output.mjs";
import {loadConfig} from "../src/config.js";
import {recoveryRows} from "../src/atlasRecovery.js";

const start=JSON.parse(readFileSync(join(process.argv[2],"post.json"),"utf8").replace(/^\uFEFF/,"")).started_at;
const db=new DatabaseSync(loadConfig().dbPath,{readOnly:true});
db.exec("pragma temp_store=memory; pragma query_only=on; begin");
const all=(sql,...args)=>db.prepare(sql).all(...args);
const sources=["gdelt-doc","bea-gdp-calendar","bea-gdp-release","tw-dgbas-calendar","yahoo-tw-international"];
const report={start,at:new Date().toISOString(),
  recovery:[...recoveryRows(db).values()].filter(r=>sources.includes(r.source_id)),
  runs:sources.flatMap(source=>all(`SELECT id,source_id,status,started_at,finished_at,trigger_kind,scheduled_for_at,
    duration_ms,http_status,catchup_from,catchup_to,upstream_item_count,processed_item_count,document_count,
    inserted_count,updated_count,intentionally_skipped_count,failed_count,error_type
    FROM source_runs WHERE source_id=? AND started_at>=? ORDER BY started_at`,source,start)),
  legacyDoc:all(`SELECT r.started_at,r.finished_at,r.scheduled_for_at,r.duration_ms,f.fetched_at,r.upstream_item_count,
    r.catchup_from,r.catchup_to,r.gap_status,f.request_url FROM source_runs r JOIN raw_fetch_records f ON f.source_run_id=r.id
    WHERE r.source_id='gdelt-doc' AND r.started_at>='2026-12-01' AND r.started_at<? AND r.status='success'`,start),
  docFailures:all(`SELECT status,http_status,count(*) n,min(started_at) first,max(finished_at) last FROM source_runs
    WHERE source_id='gdelt-doc' AND started_at>='2026-12-17T02:28:45.376Z' GROUP BY status,http_status`),
  docSchedule:all("SELECT next_due_at,last_success_at,backoff_until,last_attempt_at,last_outcome FROM source_schedule_state WHERE source_id='gdelt-doc'"),
  docCount:all("SELECT count(*) n,sum(first_seen_at<?) pre FROM documents WHERE source_id='gdelt-doc'",start),
  identityFailures:all(`SELECT source_id,count(*) n,min(started_at) first,max(started_at) last FROM source_runs
    WHERE source_id IN ('bea-gdp-release','bea-gdp-calendar') AND error_message='GDP URL identity mismatch' GROUP BY source_id`),
  due:all(`SELECT r.id,r.scheduled_at,r.source_published_at,count(distinct o.indicator_id) indicators,count(o.id) observations,
    sum(o.source_url=f.request_url AND o.source_run_id=f.source_run_id AND f.source_id='bea-gdp-release'
    AND o.source_published_at=r.source_published_at AND o.reference_period=r.reference_period) linked
    FROM macro_releases r LEFT JOIN macro_observations o ON o.release_id=r.id LEFT JOIN raw_fetch_records f ON f.id=o.raw_fetch_id
    WHERE r.release_group='gdp' AND r.scheduled_at<=? GROUP BY r.id ORDER BY r.scheduled_at`,start),
  deadlineReconciliation:all(`WITH errors AS (SELECT r.id run,j.value warning FROM source_runs r,json_each(r.warnings_json) j
    WHERE r.source_id='tw-dgbas-calendar' AND r.status='partial' AND r.started_at<? AND j.value LIKE 'official_calendar_imprecise:%')
    SELECT e.warning,count(distinct e.run) runs,d.release_id,d.deadline_date,d.deadline_notice,
    count(distinct d.sequence) versions,count(distinct w.release_id) watches,count(distinct f.id) linked
    FROM errors e LEFT JOIN macro_calendar_deadlines d ON e.warning='official_calendar_imprecise:158:'||d.period_notice||':'||d.deadline_notice
    LEFT JOIN raw_fetch_records f ON f.id=d.raw_fetch_id AND f.source_run_id=d.source_run_id AND f.source_id='tw-dgbas-calendar'
    LEFT JOIN macro_watch_windows w ON w.release_id=d.release_id GROUP BY e.warning,d.release_id,d.deadline_date,d.deadline_notice`,start),
  yahooHistory:all(`SELECT count(*) runs,sum(failed_count) rejected,min(started_at) first,max(started_at) last FROM source_runs
    WHERE source_id='yahoo-tw-international' AND status='partial' AND started_at>='2026-12-21' AND started_at<?
    AND warnings_json LIKE '%invalid_newsroom_title_url_or_time%'`,start),
  yahooVerified:all(`SELECT d.id,d.first_seen_at,d.published_at,d.event_eligible,json_extract(d.raw_metadata_json,'$.title_evidence') evidence,
    count(distinct o.source_run_id) runs,count(distinct f.id) linked FROM documents d LEFT JOIN document_observations o ON o.document_id=d.id
    LEFT JOIN raw_fetch_records f ON f.id=o.raw_fetch_id AND f.source_run_id=o.source_run_id AND f.source_id=d.source_id
    WHERE d.source_id='yahoo-tw-international' AND d.first_seen_at>=?
    AND json_extract(d.raw_metadata_json,'$.title_evidence.kind')='yahoo_video_sitemap' GROUP BY d.id`,start)};
db.close();
writeFileSync(join(verificationRoot(),"reconciliation.json"),JSON.stringify(report,null,2));
console.log(report.docSchedule,report.docCount,report.yahooHistory,report.deadlineReconciliation);
