import test from "node:test";
import assert from "node:assert/strict";
import {secCompanyMaster as source} from "../src/sources/finance/secCompanyMaster.js";
test("SEC mapping uses the provider field order and records skipped exchanges and malformed identities",async()=>{
  const data={fields:["ticker","exchange","name","cik"],data:[["X","NYSE","Example",123],["Y","Other","Foreign listing",911],["Z","NASDAQ","Invalid","bad"]]};
  const result=await source.run({source,http:{getJson:async()=>({url:source.docsUrl,status:200,data,rawPayload:JSON.stringify(data)})},
    config:{providers:{secUserAgent:"fixture contact@example.test"}},now:()=>new Date().toISOString()});
  assert.equal(result.master_items[0].entities[0].id,"company:sec:0000000123");
  assert.equal(result.master_items[0].entities[0].country_code,undefined);
  assert.equal(result.counts.intentionally_skipped_count,1);
  assert.equal(result.counts.failed_count,1);
  assert.equal(result.completeness.snapshot_complete,false);
});
