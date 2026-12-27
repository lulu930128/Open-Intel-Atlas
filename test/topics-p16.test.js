import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyTopics, topicCatalog, TOPIC_VERSION, classifyDocument } from "../src/atlasClassification.js";

const ids = input => classifyTopics(input).topics.map(t => t.id);
const objects = title => classifyTopics({title}).objects.map(o => o.id);
test("stable catalogue and independent legacy domains", () => {
  assert.equal(TOPIC_VERSION, "1.2.0");
  assert.equal(new Set(topicCatalog.map(t => t.id)).size, 122);
  assert.equal(new Set(topicCatalog.map(t => t.groupId)).size, 14);
  assert.equal(classifyTopics({}).unknownReason, "no_content");
  assert.equal(classifyTopics({ title:"阿貓阿狗" }).unknownReason, "no_rule_match");
  assert.equal(classifyDocument({ title:"台灣地震" }).primary_domain, "hazards");
  assert.deepEqual(ids({title:"Taiwan Capital Credit"}), []);
});

test("multiple topics across all groups, field evidence retained", () => {
  const input = { title:"AI代理 API 先進封裝 工具機 財報 債券", summary:"通膨 出口管制 外交 示威 供水",
    excerpt:"資料外洩 地震", tags:["量子"] };
  const {topics} = classifyTopics(input);
  assert.equal(new Set(topics.map(t => t.id.split(".")[0])).size, 14);
  assert.deepEqual(topics.find(t => t.id === "science.quantum"), {id:"science.quantum",field:"tags",reason:"keyword:science.quantum"});
  assert.deepEqual(classifyTopics(input), classifyTopics(input));
});

test("cross-language identity excludes other Gemini surfaces and homonyms", () => {
  for (const title of ["Antigravity", "アンチグラビティ", "안티그래비티"]) assert.deepEqual(objects(title), ["google.antigravity"]);
  const title = "Google Antigravity 的 Gemini 額度已重置，週期未改";
  assert.deepEqual(objects(title), ["google","google.antigravity","google.gemini"]);
  assert.deepEqual(ids({title}).filter(id => id !== "ai.model"), ["ai.coding","ai.usage"]);
  assert.deepEqual(classifyTopics({title}).claims.map(c=>c.type), ["quota_reset"]);
  assert.deepEqual(objects("湖口鄉"), []);
  assert.deepEqual(objects("이스타항공"), objects("易斯達航空"));
  assert.deepEqual(objects("易斯達航空"), ["kr.eastarjet"]);
  assert.ok(objects("Gemini API").includes("google.gemini.api"));
  assert.deepEqual(objects("Claude 解說 iPhone Pro"), ["anthropic.claude"]);
});

test("credit and bond limits are unrelated to subscriptions", () => {
  for (const title of ["銀行授信額度重置","發行債券額度調整","AI公司提高授信額度","OpenAI credit limit reset"]) {
    assert.ok(!ids({title}).includes("ai.usage"));
    assert.deepEqual(classifyTopics({title}).claims, []);
  }
});

test("Korean student meeting announcement is not proof of a march", () => {
  assert.deepEqual(ids({title:"서울대학교 총학생회 학생 총회 예정"}), ["society.student"]);
  assert.deepEqual(classifyTopics({title:"학생 총회 예정"}).claims, []);
  assert.ok(objects("서울대학교 총학생회").includes("kr.snu.student.council"));
  assert.deepEqual(ids({title:"학생 집회 규탄 시위 노조 파업"}), ["society.student","society.protest","society.union"]);
  assert.equal(classifyTopics({title:"학생 집회 예정"}).claims[0].status,"announced");
});

test("separate fire, shutdown and protest, never infer restart", () => {
  const title = "湖口廠火災後停工，工會抗議。工會要求復工";
  assert.ok(objects(title).includes("tw.hukou.plant"));
  for (const id of ["hazard.industry","industrial.operations","society.union","society.employment"]) assert.ok(ids({title}).includes(id));
  assert.deepEqual(classifyTopics({title}).claims.map(c=>c.type).sort(), ["incident","protest","shutdown"]);
  assert.deepEqual(classifyTopics({title:"尚未復工"}).claims, []);
});

test("separate action terms, exact offset and date precision", () => {
  const title = "Claude Pro 假期方案自2026-12-22T09:20:00+08:00至2027-01-01T09:20:00+08:00；手動重置額度自2026年12月23日至2026年12月26日";
  const [promo,reset] = classifyTopics({title}).claims;
  assert.equal(promo.type,"promotion");
  assert.equal(promo.precision,"instant");
  assert.equal(promo.timeZone,"+08:00");
  assert.equal(promo.startAt,"2026-12-22T01:20:00.000Z");
  assert.equal(promo.endAt,"2027-01-01T01:20:00.000Z");
  assert.ok(promo.scope.includes("anthropic.claude.pro"));
  assert.equal(reset.type,"quota_reset");
  assert.equal(reset.manualActionRequired,true);
  assert.equal(reset.effectiveTo,"2026-12-26");
  assert.equal(reset.precision,"date");
  assert.equal(reset.startAt,null);
  assert.equal(reset.endAt,null);
  assert.equal(classifyTopics({title:"Claude 假期活動自2026年2月30日起"}).claims[0].effectiveFrom,null);
});

test("structured conditions and inclusive local date boundaries across DST", () => {
  const base = { type:"promotion", status:"announced", field:"article", scope:["Pro","Max"], conditions:["usage_multiplier=2"],
    effectiveFrom:"2026-03-08", effectiveTo:"2026-03-08", originalTimeZone:"America/Los_Angeles" };
  const input = { title:"Holiday usage promotion", product:"Claude", claims:[base, {...base,type:"quota_reset",manualActionRequired:true}] };
  const { claims, objects } = classifyTopics(input);
  assert.equal(claims.length,2);
  assert.ok(objects.some(o=>o.id === "anthropic.claude.max"));
  assert.equal(claims[0].startAt,"2026-03-08T08:00:00.000Z");
  assert.equal(claims[0].endAt,"2026-03-09T07:00:00.000Z");
  assert.deepEqual(claims[0].conditions,base.conditions);
  assert.deepEqual(claims[0].scope,base.scope);
  assert.equal(claims[1].manualActionRequired,true);
  assert.ok(classifyTopics({...input, withdrawn:1}).claims.every(c=>c.status==="withdrawn" && !c.startAt));
});

test("withdrawals and corrections override reports, preserve distinct resets", () => {
  const title = "Claude 額度重置自2026-12-24起。Claude 額度重置自2026-12-27起";
  assert.equal(classifyTopics({title}).claims.length,2);
  assert.ok(classifyTopics({title, providerStatus:"cancelled"}).claims.every(c=>c.status==="withdrawn"));
  assert.ok(classifyTopics({title:"更正公告 " + title}).claims.every(c=>c.status==="corrected"));
  assert.ok(classifyTopics({title:"Claude 活動已取消", summary:title}).claims.every(c=>c.status==="withdrawn"));
});

test("same evidence token supports multiple groups without losing the earlier rule", () => {
  assert.deepEqual(ids({title:"停工"}), ["industrial.operations","society.employment"]);
  assert.deepEqual(ids({title:"失業"}), ["macro.jobs","society.employment"]);
  assert.deepEqual(ids({title:"factory fire"}), ["hazard.fire","hazard.industry"]);
});

test("runtime memory consumption is not a quota change", () => {
  for (const title of ["Bun 1.5 讓 Claude Code 記憶體用量減少4成", "Claude Code reduces memory usage",
    "降低 Claude Code 記憶體使用量", "Claude Code 메모리 사용량"]) {
    assert.ok(ids({title}).includes("ai.coding"));
    assert.ok(!ids({title}).includes("ai.usage"));
    assert.deepEqual(classifyTopics({title}).claims, []);
  }
  assert.ok(ids({title:"Claude Code memory usage and quota reset"}).includes("ai.usage"));
});

test("a service incident requires evidence, not a feed name", () => {
  const claims = [{type:"incident",status:"reported",conditions:["service_state=Resolved"]}];
  for (const sourceId of ["openai-status","claude-status","google-cloud-gemini-status"]) {
    const input = { sourceId,title:"Issue creating new support requests" };
    assert.deepEqual(ids(input),[]);
    assert.deepEqual(ids({...input,claims}),["security.outage"]);
    assert.equal(classifyTopics({...input,claims}).claims[0].status,"reported");
  }
  assert.ok(!ids({title:"地震",claims}).includes("security.outage"));
});

test("issuer filings need SEC provenance and a qualified form", () => {
  for (const sourceId of ["sec-current-filings","sec-issuer-submissions"]) {
    const form = code => ids({sourceId, tags:["sec","edgar",code]});
    assert.deepEqual(form("4"),["company.finance","markets.equity"]);
    assert.deepEqual(form("SCHEDULE 13G/A"),["company.finance","markets.equity"]);
    assert.deepEqual(form("10-Q/A"),["company.earnings"]);
    assert.deepEqual(form("8-K"),[]);
    assert.deepEqual(form("6-K"),[]);
    assert.deepEqual(ids({sourceId,title:"4"}),[]);
  }
  assert.deepEqual(ids({title:"Race 4",tags:["sec","edgar","4"]}),[]);
});

test("Korean alerts and campus protest plans remain distinct", () => {
  assert.deepEqual(ids({title:"경기 전역에 한파특보"}),["hazard.snow"]);
  assert.deepEqual(ids({title:"풍랑주의보와 대설경보"}),["hazard.storm","hazard.snow"]);
  assert.deepEqual(ids({title:"선박 충돌로 해상 누출"}),["supply.shipping","society.safety","hazard.pollution"]);
  assert.deepEqual(ids({title:"온라인사기 용의자 체포"}),["security.fraud"]);
  const march = classifyTopics({title:"학생 행진 계획"});
  assert.equal(march.claims[0].status,"announced");
  assert.deepEqual(classifyTopics({title:"학생 총회 예정"}).claims,[]);
  assert.deepEqual(ids({sourceId:"yonhap-society",title:"새 프로그램 소식"}),[]);
});

test("specific infrastructure tags and nanomaterials, no inference from the supply channel", () => {
  const article = {sourceId:"mit-supply-chains",title:"Why infrastructure is entering a defining era"};
  assert.deepEqual(ids({...article,tags:["Internet","Supply chains","Electric grid"]}),["software.network","supply.electricity"]);
  assert.deepEqual(ids({...article,tags:["Supply chains"]}),[]);
  assert.ok(ids({title:"Hydrogen: clean fuel of the future"}).includes("science.energy"));
  assert.deepEqual(ids({title:"Programming nanoparticles to build new materials"}),["science.material"]);
});

