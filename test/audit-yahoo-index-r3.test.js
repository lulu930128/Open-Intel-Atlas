import assert from "node:assert/strict";
import test from "node:test";
import { contentHash } from "../src/core/utils.js";
import { aggregate, auditRun, exactVideos, videoRows } from "../scripts/audit-yahoo-index-r3.mjs";

const link="https://tw.news.yahoo.com/private-sample-000000001.html";
const xml=`<urlset><url><loc>${link}</loc><video:video><video:title><![CDATA[Private Test Title]]></video:title>
  <video:publication_date>2026-12-26T11:04:25+08:00</video:publication_date></video:video></url></urlset>`;
const rows=videoRows(xml);
const hit={link,linkHash:contentHash(link),at:"2026-12-26T03:04:25.000Z",hasTitle:false};
const capture={daily:[{rows}],requests:[{sha256:contentHash("sample feed")}],items:[hit]};

test("Yahoo index only accepts exact loc, unambiguous UTC and a nonempty title; no video text in daily evidence",()=>{
  assert.doesNotMatch(JSON.stringify(rows),/Private Test Title|private-sample/);
  assert.equal(exactVideos(capture,[hit])[0].confirmed,true);
  assert.deepEqual(exactVideos(capture,[{...hit,linkHash:contentHash(link+"?tracking=1")}]),[]);
  assert.equal(exactVideos(capture,[{...hit,at:null}])[0].confirmed,false);
  assert.equal(exactVideos(capture,[{...hit,at:"2026-12-26T03:04:26.000Z"}])[0].confirmed,false);
  for(const ambiguous of [[...rows,...rows],[{...rows[0],titleHash:null}]]) {
    assert.equal(exactVideos({daily:[{rows:ambiguous}]},[hit])[0].confirmed,false);
  }
  assert.throws(()=>videoRows("<urlset>"));
});

test("an unrelated capture cannot reconstruct a past rejected identity from matching counts",()=>{
  const row={document_count:0,upstream_item_count:1,failed_count:1,intentionally_skipped_count:0};
  const archive={representation:"publisher_feed_metadata",items:[],decoded_feed_sha256:contentHash("other feed")};
  const stats=aggregate();
  auditRun(stats,capture,row,archive);
  assert.equal(stats.unidentified,1);
  assert.equal(stats.exactFeedRejectedOccurrences,0);
  auditRun(stats,capture,row,{...archive,decoded_feed_sha256:capture.requests[0].sha256});
  assert.equal(stats.exactFeedRejectedOccurrences,1);
  assert.equal(stats.recoveredIdentities.get(hit.linkHash).at,hit.at);
  assert.throws(()=>auditRun(stats,capture,{...row,upstream_item_count:2},archive));
});
