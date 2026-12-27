// The input is an offline, standalone selection of reader tables without
// archive bindings. Only a fresh verification copy and a new store are written.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createVerificationDirectory } from "./lib/verification-output.mjs";
import { backupVerificationDatabase } from "./lib/verification-backup.mjs";
import { installReaderIndex } from "../src/documents/readerIndex.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";

const path=realpathSync.native(process.argv[2]);
assert.ok(path.startsWith(resolve("temp")+sep));
const dir=createVerificationDirectory("reader-index");
const file=join(dir,"reader.db");
const source=new DatabaseSync(path,{readOnly:true});
const input=source.prepare("SELECT title,summary FROM documents NOT INDEXED LIMIT 320").all();
await backupVerificationDatabase(source,file);
source.close();

const db=new DatabaseSync(file);
db.exec("PRAGMA journal_mode=WAL");
// Rejected candidate, kept only for measuring the storage/write tradeoff.
const candidate=`CREATE INDEX reader_text ON documents(
  lower(title||char(10)||coalesce(summary,'')||char(10)||coalesce(body_excerpt,'')||char(10)||coalesce(canonical_url,'')),id)`;
function time(fn) {
  const start=performance.now();
  fn();
  return Math.round(performance.now()-start);
}
function install() {
  db.exec("BEGIN IMMEDIATE");
  installReaderIndex(db);
  db.exec("COMMIT");
}
assert.ok(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='reader_text'").get());
console.log("install ms",time(install),"reopen DDL ms",time(install));
console.log("candidate ms",time(()=>db.exec(candidate)));
for (const name of ["reader_event_visibility","reader_text"]) {
  const {sql}=db.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(name);
  const {bytes}=db.prepare("SELECT sum(pgsize) bytes FROM dbstat WHERE name=?").get(name);
  db.exec("DROP INDEX "+name);
  console.log(name,bytes,"standalone rebuild ms",time(()=>db.exec(sql)));
}
db.close();
console.log(file);

// Replay identical normalized inputs using the actual write and projection paths.
// Alternate the order to expose warm-up effects. No network or raw attachment.
const sourceInfo={...buildSourceRegistry(loadConfig()).get("ustr-press"),enabled:true};
const now="2026-12-27T05:10:00.000Z";
const docs=input.map(({title,summary},i)=>createIntelDocument(sourceInfo,{
  title,summary,externalId:String(i),url:"https://example.org/p4/"+i,publishedAt:now
},now));
for(const [i,indexed] of [false,true,true,false,false,true].entries()) {
  const store=openAtlasStore(join(dir,"writer-"+i+".db"));
  try {
    if(indexed) store.db.exec(candidate);
    store.db.exec("PRAGMA cache_size=-65536");
    store.registerSources([sourceInfo],now);
    const run=store.beginSourceRun(sourceInfo,now);
    function replay(rows) {
      for(let j=0;j<rows.length;j+=16) {
        store.transaction(()=>{
          for (const row of rows.slice(j,j+16)) store.upsertDocument(row,run,null,now);
        });
        assert.equal(rebuildBatch(store.db,160).remaining,0);
      }
    }
    const edited=docs.map(doc=>({...doc,title:doc.title+" revised"}));
    console.log({indexed,rows:docs.length,insert:time(()=>replay(docs)),
      unchanged:time(()=>replay(docs)),edit:time(()=>replay(edited))});
  } finally {store.close();}
}
