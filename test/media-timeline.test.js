import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { createAtlasRuntime } from "../src/atlasServer.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { openAtlasStore } from "../src/atlasStore.js";
import { loadConfig } from "../src/config.js";
import { createIntelDocument } from "../src/documents/normalize.js";
import { rebuildBatch } from "../src/documents/projection.js";
import { timelineCapabilities } from "../src/documents/timeline.js";

const now = "2026-12-27T09:00:00.000Z";
const sourceId = "bbc-world-rss";
const config = loadConfig({ ATLAS_AUTO_COLLECT: "false", ATLAS_MEDIA_USAGE_CONTEXT: "personal_noncommercial" });
const bbc = buildSourceRegistry(config).get(sourceId);
const thumbnail = {
  url: "https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/982c/live/dispatch.jpg",
  role: "thumbnail", origin: "feed", width: 240, height: 135
};

function seed(store) {
  store.registerSources([bbc], now);
  const run = store.beginSourceRun(bbc, now);
  function add(n, title, media) {
    const document = createIntelDocument(bbc, {
      externalId: String(n), url: "https://www.bbc.com/news/articles/dispatch" + n, title, media,
      publishedAt: new Date(Date.parse(now) - 60000 * n).toISOString()
    }, now);
    store.upsertDocument(document, run, null, now);
    return document.id;
  }
  const first = add(1, "Museum reopens sculpture garden", []);
  const second = add(2, "Government announces emergency evacuation after power outage", [thumbnail]);
  add(3, "Local club signs new goalkeeper", [{...thumbnail, url: "https://other.example.org/photo.jpg"}]);
  rebuildBatch(store.db);
  return { first, second };
}

function checkImage(item, id) {
  assert.equal(item.documentId, id);
  const media = item.representative_media;
  assert.ok(media.id);
  assert.match(media.url_hash,/^[0-9a-f]{64}$/);
  assert.equal(media.document_id, id);
  assert.equal(media.source_id, sourceId);
  assert.equal(media.url, thumbnail.url);
  assert.equal(media.width, 240);
  assert.equal(media.height, 135);
  assert.equal(media.attribution, bbc.attribution);
  assert.equal(media.rights_class, "licensed");
  assert.equal(media.display_policy, "remote_embed");
  assert.equal(media.normalized_url, undefined);
}

test("Timeline batches only visible document images and respects persisted and current restrictions", t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const { second } = seed(store);
  const { db } = store;
  let batches = 0;
  const counted = { prepare(sql) {
    if (/\bdocument_media\b/i.test(sql)) batches++;
    return db.prepare(sql);
  } };
  const api = timelineCapabilities({ store: { db: counted }, config }, () => now);
  const page = api.timeline({ reader: true });
  assert.equal(batches, 1);
  assert.equal(page.total, 3);
  checkImage(page.items[1], second);
  assert.ok(!page.items[0].representative_media && !page.items[2].representative_media);
  assert.doesNotMatch(JSON.stringify(page), /other\.example/);
  api.timeline({ reader: true, watchId: "all", countsOnly: true });
  assert.equal(batches, 1);
  const image = () => api.timelineDetail({ documentId: second }).item.representative_media;
  db.prepare("UPDATE document_media SET display_policy='candidate' WHERE document_id=?").run(second);
  assert.ok(!image());
  db.prepare("UPDATE document_media SET display_policy='remote_embed' WHERE document_id=?").run(second);
  assert.ok(image());
  const restricted = buildSourceRegistry(loadConfig({ ATLAS_AUTO_COLLECT: "false" })).get(sourceId);
  store.registerSources([restricted], now);
  assert.ok(!image());
  assert.ok(!api.timeline({ reader: true }).focus.representative_media);
});

test("A published event's supporting image stays with the matching report", t => {
  const store = openAtlasStore(":memory:");
  t.after(() => store.close());
  const { first, second } = seed(store);
  const { db } = store;
  db.prepare(`INSERT INTO events(id,event_type,title,primary_domain,lifecycle,verification_status,event_severity,confidence,
    first_seen_at,last_updated_at,geo_scope,derivation_method,derivation_version,created_at,updated_at,publication_status)
    VALUES('e','sample','event','politics','ongoing','single_source','low',1,?,?,'global','test','1',?,?,'published')`)
    .run(now, now, now, now);
  for (const id of [first, second]) db.prepare("INSERT INTO event_evidence VALUES('e',?,'reporting',1,1)").run(id);
  const api = timelineCapabilities({ store, config }, () => now);
  assert.equal(store.representativeMediaForEvents(["e"]).get("e").document_id, second);
  for (const reader of [false, true]) {
    const page = api.timeline({ reader, mode: "events" });
    assert.equal(page.total, 1);
    assert.equal(page.items[0].documentId, first);
    assert.ok(!page.items[0].representative_media);
    checkImage(api.timeline({ reader, mode: "events", q: "evacuation" }).items[0], second);
  }
  assert.ok(!api.timelineDetail({ documentId: first }).item.representative_media);
});

async function call(base, name, args) {
  const response = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name, arguments: args, _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "media-test", version: "1" }
      }
    } })
  });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.ok(!result.isError);
  return result.structuredContent;
}

test("REST and MCP agree on off-page focus, highlights, pagination, legacy search and timeline detail", async t => {
  const dbPath = join(createVerificationDirectory("atlas-search"), "atlas.sqlite");
  const runtime = createAtlasRuntime({
    config: { ...config, dbPath, host: "127.0.0.1", port: 0 },
    clock: () => new Date(now), endpointStatePath: null
  });
  t.after(() => runtime.close());
  const { first, second } = seed(runtime.store);
  const base = "http://127.0.0.1:" + (await runtime.listen()).port;
  async function both(args) {
    const detail = args.documentId;
    const path = detail ? "/" + encodeURIComponent(detail) : "?" + new URLSearchParams(args);
    const response = await fetch(base + "/api/v1/timeline" + path);
    assert.equal(response.status, 200);
    const rest = await response.json();
    const mcp = await call(base, detail ? "atlas_timeline_detail" : "atlas_timeline", args);
    assert.deepEqual(mcp, rest);
    return rest;
  }
  const home = await both({ reader: true, limit: 1 });
  assert.equal(home.items[0].documentId, first);
  assert.ok(!home.items[0].representative_media);
  checkImage(home.focus, second);
  assert.deepEqual(home.highlights[0], home.focus);
  const next = await both({ reader: true, limit: 1, cursor: home.nextCursor });
  assert.equal(next.remaining, 1);
  checkImage(next.items[0], second);
  checkImage((await both({ q: "evacuation" })).items[0], second);
  checkImage((await both({ reader: true, q: "evacuation" })).items[0], second);
  checkImage((await both({ documentId: second })).item, second);
});
