import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createVerificationDirectory } from "../scripts/lib/verification-output.mjs";
import { dailyReader, stage } from "../src/newsroom/daily.js";
import { openAtlasStore } from "../src/atlasStore.js";

test("晨報按台北時間出刊，重開保留原版，漏收不當作完整", () => {
  const store = openAtlasStore(join(createVerificationDirectory("daily"), "atlas.sqlite"));
  try {
    const data = { highlights: [], calendar:{ releases:[] } };
    const read = dailyReader(store);
    assert.equal(read({generated_at:"2026-12-23T23:29:59.000Z",data}).archive.length,0);
    const issue = read({generated_at:"2026-12-23T23:30:00.000Z",data});
    assert.equal(issue.topics.length,9);
    assert.equal(issue.archive[0].gaps.length,9);
    assert.deepEqual(dailyReader(store)({generated_at:"2026-12-24T01:00:00.000Z",data}).archive,issue.archive);
    assert.equal(read({generated_at:"2026-12-24T23:30:00.000Z",data}).archive.length,2);
  } finally { store.close(); }
});

test("公報預覽與提案不等同生效", () => {
  assert.equal(stage({source_id:"us-trade-public-inspection"}),"公報預覽");
  assert.equal(stage({source_id:"federal-register",federal_type:"Proposed Rule"}),"擬議規則");
});
