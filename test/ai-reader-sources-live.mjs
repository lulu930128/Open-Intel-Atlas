import { canonicalizeUrl, cleanText } from "../src/core/utils.js";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { verificationRoot } from "../scripts/lib/verification-output.mjs";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { aiReaderFeeds } from "../src/sources/news/publisherFeeds.js";
import { createCollector } from "../src/atlasCollector.js";
import { createHttpClient } from "../src/atlasHttp.js";
import { parseFeedItems } from "../src/atlasParsers.js";

if (process.argv[2] !== "--live" || !process.env.PROJECT_TEST_TEMP) throw new Error("Requires --live and ProjectTestTemp");
const dir = verificationRoot();
const dbPath = join(dir,"subscriber.sqlite");
const config = loadConfig({ ATLAS_DB_PATH:dbPath, ATLAS_AUTO_COLLECT:"false", ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial" });
const registry = buildSourceRegistry(config);
const store = openAtlasStore(dbPath);
store.registerSources(registry.all, new Date().toISOString());
const client = createHttpClient(config.http);
const ids = [...aiReaderFeeds.map(s=>s.id),"nvidia-newsroom","nvidia-developer"];
const receipts = [];
const rows = [];
for (const id of ids) {
  if (process.argv[3] && !process.argv.slice(3).includes(id)) continue;
  let response;
  const http = { async getText(url,options) {
    if (!response) response = await client.getText(url,options);
    assert.equal(response.url,url);
    return response;
  }};
  const collector = createCollector({store,registry,http,config});
  const first = await collector.runSource(id);
  const receipt = {id,status:first.status,http:first.http_status,upstream:first.upstream_item_count,inserted:first.inserted_count,
    error:first.error_message,warnings:first.warnings};
  if (first.inserted_count) {
    const query = store.db.prepare("SELECT * FROM documents WHERE source_id=? ORDER BY id");
    const docs = query.all(id);
    const returned = parseFeedItems(response.data);
    for (const doc of docs) {
      assert.ok(returned.some(item=>cleanText(item.title,1000)===doc.title && canonicalizeUrl(item.link) === doc.canonical_url));
    }
    receipt.read = docs.length;
    receipt.latest = docs.map(d=>d.published_at).sort().at(-1);
    receipt.oldest = docs.map(d=>d.published_at).sort()[0];
    const again = await collector.runSource(id);
    receipt.replayed = {status:again.status, inserted:again.inserted_count, updated:again.updated_count};
    assert.equal(again.inserted_count,0);
    assert.deepEqual(query.all(id).map(d=>d.id),docs.map(d=>d.id));
    rows.push(...docs);
    if (id.startsWith("nvidia-")) receipt.originalUrls = returned.map(item=>item.link);
    if (registry.get(id).readerHistory) {
      if (id === "huggingface-blog") response = null;
      const next = await collector.runSource(id,{catchup:{readerPage:1}});
      receipt.page1 = {status:next.status, inserted:next.inserted_count, warnings:next.warnings};
    }
  }
  console.log(JSON.stringify({...receipt,originalUrls:undefined}));
  receipts.push(receipt);
}
console.log(dir);
writeFileSync(join(dir,"sources.json"),JSON.stringify(rows));
writeFileSync(join(dir,"receipts.json"),JSON.stringify(receipts,null,2));
store.close();
const reopened = openAtlasStore(dbPath,{readOnly:true});
try {
  const stored = reopened.db.prepare("SELECT title,canonical_url,published_at FROM documents WHERE id=?");
  for(const {id,title,canonical_url,published_at} of rows)
    assert.deepEqual({...stored.get(id)},{title,canonical_url,published_at});
  assert.equal(reopened.db.prepare("PRAGMA quick_check").get().quick_check,"ok");
  console.log("Persisted and re-read",rows.length);
} finally { reopened.close(); }
assert.ok(receipts.length && receipts.every(r=>r.read && r.replayed.status==="success" && (!r.page1 || r.page1.status==="success")));
