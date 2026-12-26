import test from "node:test";
import assert from "node:assert/strict";
import { classifyTopics } from "../src/atlasClassification.js";

function check(input, expected, excluded = []) {
  const result = classifyTopics(typeof input === "string" ? { title: input } : input);
  const ids = result.topics.map(t => t.id);
  for (const id of expected) assert.ok(ids.includes(id), JSON.stringify({input,id,ids}));
  for (const id of excluded) assert.ok(!ids.includes(id), JSON.stringify({input,id,ids}));
  return result;
}
const disclosure = title => ({ sourceId: "yahoo-tw-stock-news", title: "【公告】" + title });
const yonhap = title => ({ sourceId: "yonhap-local", publishedAt: "2026-12-25T10:00:09.000Z", title });

test("issuer disclosures distinguish related parties, equipment, leases and generic corrections", () => {
  check(disclosure("代子公司向關係人取得使用權資產"),["company.governance"],["company.capital"]);
  check(disclosure("本公司取得營業用機器設備"),["company.capital"]);
  check(disclosure("本公司租賃取得廠房使用權資產"),[],["company.capital"]);
  check(disclosure("法人董事之代表人辭世"),["company.people"],["world.election"]);
  check(disclosure("公告董事當選人名單"),[],["world.election"]);
  check(disclosure("買回公司股份期間屆滿"),["company.finance"]);
  check(disclosure("本公司配合檢調單位執行搜索調查"),["company.legal"]);
  for (const title of ["澄清媒體報導", "代子公司公告取得使用權資產", "取得有價證券"]) {
    const result = check({...disclosure(title),summary:"詳見原文"},[]);
    assert.equal(result.unknownReason, "no_rule_match");
  }
});

test("investor presentations require issuer evidence and preserve invitation status", () => {
  for (const title of ["受邀參加證券公司投資論壇", "受邀參加櫃買市場業績發表會", "受邀參加香港 Corporate Day"]) {
    const result = check(disclosure(title),["company.briefing"]);
    assert.equal(result.topics.find(t=>t.id==="company.briefing").context,"announced");
    assert.deepEqual(result.claims, []);
  }
  check("學校受邀參加投資論壇",[],["company.briefing"]);
  check(disclosure("受邀參加永續發展研討會"),[],["company.briefing"]);
});

test("consolidated income is not an acquisition but a separate merger survives", () => {
  check("公告十一月份自結損益",["company.earnings"]);
  check("前三季合併獲利近十億元",["company.earnings"],["company.deal"]);
  check("公告合併營運報告，另與子公司進行簡易合併",["company.earnings","company.deal"]);
  check("簽署技術合作協議",["company.deal"]);
});

test("fire inspections are safety notices, not a factory fire", () => {
  const result = check({ sourceId:"tw-ncdr-active-cap-alerts", title:"消防安全檢查重大不合格場所｜居民宿舍" },
    ["society.safety"],["hazard.industry","hazard.fire"]);
  assert.deepEqual(result.claims, []);
  check("AMBER Alert",["society.safety"]);
  check("新增登革熱病例",["society.public_health"]);
});

test("English shares and bonds require their financial sense", () => {
  check("Nasa shares image of a star cluster",[],["markets.equity"]);
  check("Ukraine shares video of strikes",[],["markets.equity"]);
  check("A company shares new photos while Nvidia shares tumble",["markets.equity"]);
  check("Robert Pattinson as Bond in cinemas",[],["markets.bond"]);
  check("Double Bond Chemical announces a corporate bond",["markets.bond"]);
  check("James Bond film due for release",[],["markets.bond"]);
});

test("specific multilingual evidence, not publisher labels or an ambiguous attack", () => {
  check("China heads to the polls",["world.election"]);
  check("Minister speaks to the UN General Assembly",["world.international_organization"]);
  check("Kim Jong Un visits a school",[],["world.international_organization"]);
  check("oil refinery hit by a drone strike",["supply.oil_gas","world.conflict"]);
  check("Shark attack in Australia",["society.safety"],["world.conflict"]);
  check("战争与制裁",["world.conflict","policy.sanction"]);
  check("Европейские санкции",["policy.sanction"]);
  check("Трамп призупинив санкції",["policy.sanction"]);
  check({sourceId:"bbc-world-rss",title:"The latest from London",summary:"Read more"},[],["world.diplomacy"]);
});

test("Yonhap student calls and plans are previews, not completed marches", () => {
  for (const title of ["탄핵 규탄 학생 총회 28일 개최","탄핵 규탄 학생총회 28∼29일 예고","대학 6곳 탄핵 규탄 학생총회…도심 행진도 계획"]) {
    const result = check(yonhap(title),["society.student","society.protest"]);
    assert.deepEqual(result.claims.map(c=>[c.type,c.status,c.startAt]),[["protest","announced",null]]);
  }
  assert.deepEqual(classifyTopics(yonhap("학생 총회 28일 개최")).claims,[]);
  assert.deepEqual(classifyTopics(yonhap("학생 집회 취소")).claims.map(c=>c.status),["withdrawn"]);
  assert.deepEqual(classifyTopics(yonhap("집회가 열렸다")).claims.map(c=>c.status),["reported"]);
  assert.deepEqual(classifyTopics(yonhap("탄핵 규탄 학생총회 지난 28일 개최")).claims,[]);
  assert.deepEqual(classifyTopics({...yonhap("탄핵 규탄 학생 총회 28일 개최"),publishedAt:null}).claims,[]);
});

test("Korean aviation possessive and winning streaks do not create protests", () => {
  for (const title of ["공항의 새 터미널","팀의 연승 행진"]) {
    assert.deepEqual(check(yonhap(title),[],["society.protest"]).claims,[]);
  }
  check(yonhap("공항의 시위"),["supply.aviation","society.protest"]);
});

test("technical demonstrations and administrative deadlines are not street protests", () => {
  for (const input of [
    {sourceId:"arxiv-ai",summary:"Models trained on human demonstrations"},
    {sourceId:"arxiv-ai",title:"In our demonstration, the robot learns online"},
    {sourceId:"federal-register",title:"Nutrition assistance demonstration project"},
    {sourceId:"federal-register",title:"Intervention and Protest Deadline"}
  ]) assert.deepEqual(check(input,[],["society.protest"]).claims,[]);
  const protest = check({sourceId:"arxiv-ai",title:"Street demonstration reported"},["society.protest"]);
  assert.equal(protest.claims[0].type,"protest");
  check({sourceId:"federal-register",title:"Protest deadline extended after mass protests"},["society.protest"]);
});

test("figurative growth is neither an industrial incident nor a public safety alert", () => {
  const growth = check("晶圓廠記憶體需求爆炸式成長",[],["society.safety","hazard.industry"]);
  assert.deepEqual(growth.claims,[]);
  const real = check("晶圓廠發生爆炸，需求仍爆炸式成長",["society.safety","hazard.industry"]);
  assert.equal(real.claims[0].type,"incident");
});

test("qualify acquisition and board terminology locally", () => {
  for(const title of ["BHAV Acquisition Corp II","Data acquisition","Evidence acquisition gaps","IFRS合併核閱數 查核(合併)","IFRSs後>合併/個別報表>綜合損益表"]) {
    check(title,[],["company.deal"]);
  }
  check({sourceId:"arxiv-ai",summary:"Active evidence acquisition changes the incumbent acquisition."},[],["company.deal"]);
  check("Acquisition Corp announced an acquisition",["company.deal"]);
  check("公告10月份合併自結盈餘",["company.earnings"],["company.deal"]);
  const absent = "董事會或股東會決議通過(請輸入〝董事會〞或〝股東會〞):不適用";
  check(absent,[],["company.governance"]);
  check(absent+"，另董事會決議通過",["company.governance"]);
});


test("SEC business combination filings and changes to controlled companies need independent evidence",()=>{
  for(const form of ["425","DEFM14A","PREM14A"]){
    const r=check({sourceId:"sec-current-filings",form,title:form+" - Example Acquisition Corp."},["company.deal"]);
    assert.equal(r.topics.find(t=>t.id==="company.deal").context,"filing");
    assert.equal(r.claims.length,0);
  }
  check({sourceId:"sec-current-filings",form:"8-K",title:"8-K - Example Acquisition Corp."},[],["company.deal"]);
  check(disclosure("合勤控減少持有被控股公司家數"),["company.governance"],["company.deal"]);
  check("本月被控股公司家數如何計算",[],["company.governance"]);
});
