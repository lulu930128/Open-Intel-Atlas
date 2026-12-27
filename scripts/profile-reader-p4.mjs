// Run from the project root against an offline, fixed fixture in temp/.
// Each request gets the same transaction and SQLite cache budget as atlasSearchWorker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { timelineCapabilities } from "../src/documents/timeline.js";
import { createVerificationDirectory } from "./lib/verification-output.mjs";

const path=realpathSync.native(process.argv[2]);
assert.ok(path.startsWith(resolve("temp")+sep));
const output=join(createVerificationDirectory("reader-p4"),"profile.json");
const now="2026-12-27T05:10:00.000Z";
const results=[];
for (const [label,input] of Object.entries({
  home:{}, counts:{watchId:"all",countsOnly:true}, union:{watchId:"all"}, search:{q:"AI"}
})) {
  const db=new DatabaseSync(path,{readOnly:true});
  db.exec("PRAGMA cache_size=-32768");
  const prepare=db.prepare.bind(db);
  let steps;
  db.prepare=sql=>{
    if (process.argv.includes("--text-candidate")) {
      sql=sql.replaceAll("documents d NOT INDEXED","documents d INDEXED BY reader_text");
    }
    const stmt=prepare(sql);
    if (!sql.includes("reader_rows p")) return stmt;
    const iterate=stmt.iterate.bind(stmt);
    stmt.iterate=function* (...args) {
      const start=performance.now();
      try { yield* iterate(...args); }
      finally { steps.push({ms:performance.now()-start,sql,args}); }
    };
    for (const method of ["get","all"]) {
      const run=stmt[method].bind(stmt);
      stmt[method]=(...args)=>{
        const start=performance.now();
        const result=run(...args);
        steps.push({ms:performance.now()-start,sql,args});
        return result;
      };
    }
    return stmt;
  };
  const api=timelineCapabilities({store:{db},config:{contentUsageContext:"personal_noncommercial"}},()=>now);
  function measure(stage,cursor) {
    steps=[];
    const start=performance.now();
    db.exec("BEGIN");
    let page;
    try { page=api.timeline({reader:true,limit:30,...input,cursor}); }
    finally { db.exec("ROLLBACK"); }
    const ms=performance.now()-start;
    const summary={label,stage,ms:Math.round(ms),total:page.total??page.watchCounts.map(w=>w.total),
      digest:createHash("sha256").update(JSON.stringify(page)).digest("hex")};
    console.log(label,stage,summary.ms,summary.total,summary.digest.slice(0,12));
    results.push({...summary,steps:steps.map(({ms,sql,args})=>({ms,
      plan:prepare("EXPLAIN QUERY PLAN "+sql).all(...args).map(row=>row.detail)}))});
    return page;
  }
  const first=measure("open");
  for(let i=0;i<3;i++) assert.deepEqual(measure("repeat"),first);
  if(first.nextCursor) {
    const next=measure("seek",first.nextCursor);
    // Simulate an epoch change without touching even the fixture's reader_state.
    const token=JSON.parse(Buffer.from(first.nextCursor,"base64url"));
    token.epoch="recheck";
    assert.deepEqual(measure("recheck",Buffer.from(JSON.stringify(token)).toString("base64url")),next);
  }
  db.close();
}
writeFileSync(output,JSON.stringify({now,results},null,2),{flag:"wx"});
console.log(output);
