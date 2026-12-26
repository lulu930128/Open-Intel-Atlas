import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {classifyTopics,topicCatalog} from "../src/atlasClassification.js";

function check(input, yes=[], no=[]) {
  const result=classifyTopics(typeof input==="string"?{title:input}:input);
  const ids=result.topics.map(t=>t.id);
  for(const id of yes) assert.ok(ids.includes(id),JSON.stringify({input,id,ids}));
  for(const id of no) assert.ok(!ids.includes(id),JSON.stringify({input,id,ids}));
  return result;
}
const context=(result,id)=>result.topics.find(t=>t.id===id)?.context;

test("1.1.0 preserves all v1 IDs and labels",()=>{
  const rows=readFileSync(new URL("../docs/agent-runs/OLA-Topic-Catalog-v1.csv",import.meta.url),"utf8").trim().split(/\r?\n/).slice(1);
  assert.equal(rows.length,114);
  for(const row of rows){
    const [,groupId,groupName,id,name]=row.split(",");
    assert.deepEqual(topicCatalog.find(t=>t.id===id),{groupId,groupName,id,name});
  }
});

test("structured hazard identifiers need corroboration, invalid labels never become text",()=>{
  const h={sourceId:"gdacs-events",documentType:"hazard_observation",eventTypeCandidate:"hazards.wildfire"};
  const match=check({...h,tags:["gdacs","WF","[object Object]",{}]},["hazard.fire"]);
  assert.equal(match.topics[0].reason,"hazards.wildfire:WF");
  assert.equal(match.claims.length,0);
  check({...h,hazardCode:"EQ"},[],["hazard.fire","hazard.earthquake"]);
  check({...h,sourceId:"nws-alerts",tags:["WF"]},[],["hazard.fire"]);
  assert.equal(classifyTopics({tags:["[object Object]",{},null]}).unknownReason,"no_content");
  check("Forest fires in Ghana",["hazard.fire"]);
  check("火山名 桜島 噴火に関する火山観測報",["hazard.volcano"]);
  check("土石流及大規模崩塌",["hazard.landslide"]);
  check("서울 공장서 불…2명 대피",["hazard.industry","hazard.fire"]);
  check("공장서 불법 작업 적발",[],["hazard.fire"]);
});

test("CAP historical weather warnings do not establish radiation or a corporate penalty",()=>{
  const cap={sourceId:"tw-ncdr-active-cap-alerts",documentType:"hazard_observation",eventTypeCandidate:"hazards.radiological"};
  for(const title of ["新竹低溫警報，輻射冷卻影響","低溫｜大陸冷氣團及輻射冷卻影響"]) {
    check({...cap,title},["hazard.snow"],["hazard.radiation"]);
  }
  check({...cap,title:"核子事故緊急通報"},["hazard.radiation"]);
  check({...cap,title:"雷雨｜發布大雷雨即時訊息，違者將依災害防救法舉發裁罰"},["hazard.storm"],["company.legal","hazard.radiation"]);
  check({...cap,title:"疏散避難｜違者將依災害防救法舉發裁罰"},[],["company.legal"]);
  check("公司遭主管機關裁罰",["company.legal"]);
  check({sourceId:"bls-employment-release",title:"BLS Employment Situation release"},["macro.jobs"]);
  check({sourceId:"osv-dev",documentType:"security_advisory",title:"buffer overflow"},["security.advisory"],["security.breach"]);
});

test("investor briefing titles and near matches",()=>{
  for(const title of ["金萬林-創12/22參加創新板公司法說會","信義 (9940)：公告本公司法說會資訊","受邀參加統一證券舉辦之法說明會","本公司法說會預告","線上法人說會","法人說明會","邀請參加投資人說明會","台積電法說前夕"]) {
    const result=check(title,["company.briefing"],["company.earnings"]);
    assert.deepEqual(result.claims,[]);
  }
  for(const summary of ["已經無法說出電影","無法說明細節","無法說服","司法說明會","這種說法說不通"]) {
    check({sourceId:"cna-stars",title:"布魯斯威利",summary},[],["company.briefing"]);
  }
});

test("different subjects retain independent qualifiers without manufacturing events",()=>{
  const result=check("不分派股利並決議召開股東會",["company.dividend","company.governance"]);
  assert.equal(context(result,"company.dividend"),"no_distribution");
  assert.equal(context(result,"company.governance"),"announced");
  assert.deepEqual(result.claims,[]);
  assert.equal(context(check("董事會決議不分配股利"),"company.dividend"),"no_distribution");
  assert.equal(context(check("董事會決議通過配息案"),"company.dividend"),"resolution");
  assert.equal(context(check("本公司法說會預告"),"company.briefing"),"announced");
  assert.equal(context(check("取消法說會，董事會決議分派股利"),"company.dividend"),"resolution");
  check("股票達公布注意交易資訊及處置有價證券",["markets.market_rules"]);
  check("董事會通過資金貸與子公司及背書保證",["company.governance","company.guarantees"]);
  check("董事會通過日期: 不適用",[],["company.governance"]);
  check("設新廠及營運長異動",["company.expansion","company.people"]);
});

test("SEC item headings, form kinds and notice subjects do not imply outcomes",()=>{
  const sec={sourceId:"sec-current-filings",documentType:"financial_release",filingForm:"8-K"};
  const report=check({...sec,summary:"Item 5.02: Election of Directors; Item 5.03: Change in Fiscal Year"},["company.people","company.governance"],["world.election","macro.fiscal","company.earnings"]);
  assert.deepEqual(report.claims,[]);
  assert.equal(context(report,"company.people"),"filing");
  check({...sec,summary:"Item 2.02: Results of Operations and Financial Condition"},["company.earnings"]);
  for(const form of ["6-K","8-K"])assert.equal(check({...sec,filingForm:form,title:"Report",summary:"Item 9.01: Financial Statements and Exhibits"},[],["company.earnings"]).unknownReason,"filing_without_subject");
  for(const form of ["424B2","D/A","D"])check({...sec,filingForm:form},["company.offering"],["company.earnings","markets.bond"]);
  check({...sec,filingForm:"NPORT-P"},["markets.fund"],["company.earnings"]);
  const notice={sourceId:"federal-register",documentType:"government_notice",noticeType:"Proposed Rule"};
  assert.equal(context(check({...notice,title:"Airworthiness Directives; Airbus SAS Airplanes"}),"supply.aviation"),"proposal");
  assert.equal(check({...notice,title:"Agency Information Collection Activities"}).unknownReason,"notice_without_subject");
  assert.equal(check({sourceId:"example",title:"test"}).unknownReason,"insufficient_detail");
});

test("local semantic exclusions preserve independent political and fiscal coverage",()=>{
  check("董事改選完成，法國國會大選明日投票",["company.people","company.governance","world.election"]);
  check("股東常會全面改 選董事，臺北市政府財政局",["company.governance"],["world.election"]);
  check("Election of Directors followed by the presidential election",["world.election"]);
  check("Change in Fiscal Year and fiscal policy on the budget deficit",["macro.fiscal"]);
  check("總統大選與預算赤字",["world.election","macro.fiscal"]);
  check("公告合併財務報告",["company.earnings"],["company.deal"]);
  check("合併財務報告指出公司擬合併子公司",["company.deal"]);
});

test("stock, runtime usage, cloud and credit contrasts",()=>{
  for (const title of ["stock up on inventory","out of stock","stock inventory","company stock up on inventory"]) {
    check({sourceId:"yahoo-us-stock-news",title},[],["markets.equity"]);
  }
  check("Broadcom stock wavers",["markets.equity"]);
  check("New data centres",["industrial.data_center"]);
  for (const title of ["Bun 降低記憶體用量","Bun 1.5 Claude Code 記憶體用量","Claude Code memory usage"]) {
    check(title,[],["semiconductor.memory","ai.usage"]);
    check(title+"，HBM 與 DRAM",["semiconductor.memory"],["ai.usage"]);
  }
  check("OpenAI 債券額度調整",["markets.bond"],["ai.usage"]);
  check("Gemini quota reset",["ai.usage"]);
});

test("issuer meeting aliases retain political terms from a different clause",()=>{
  for(const title of ["伸興股臨會順利完成改選，林志誠續任董座","董事任期屆滿全面改選","全面改選佳凌董事","董事當選名單(任期屆滿改選)","董監改選異動","代子公司公告董事、監察人任期屆滿全面改選","改選三洋電董事(含獨立董事)選舉乙案"]){
    check(title,["company.governance","company.people"],["world.election"]);
  }
  check("股臨會完成改選，法國國會大選明日投票",["world.election","company.governance"]);
  check("國會改選後董事長談景氣",["world.election"],["company.governance"]);
});

test("single stock in issuer reporting requires evidence and excludes inventory and imagery",()=>{
  const sourceId="yahoo-us-stock-news";
  for(const title of ["Why Nvidia Stock Dropped on Tuesday","Applied Materials Stock Gets An AI Sales Boost","Nike (NKE) Stock Still Looks Undervalued","Is the Stock Finally a Buy?","Stock Up 6%","Pan American Silver Stock What High Grade Vein Discovery Means At La Colorada","Pfizer Has Walked Off a Patent Cliff Before. Here’s What the Stock Did Last Time.","Qualcomm Stock Hits Its Lowest Since July","Chevron Advances Iraq Oilfield Talks: What's Next for the Stock?"]) {
    check({sourceId,title},["markets.equity"]);
  }
  for(const title of ["stock up on inventory","Stock of goods is running low","In Stock Now","Out of stock","Stock photos for sale","Should I buy stock images?","Get food stock today","Livestock trade","Chicken stock price rises","Stock footage on sale","Warehouse stock is low","Why retailers stock up on food","Take stock of your investment","Stock","No evidence"]){
    check({sourceId,title},[],["markets.equity"]);
  }
  check({sourceId,title:"Stock photos on sale, Nvidia stock dropped after earnings"},["markets.equity"]);
});

test("statements, guidance and empty reference fields do not imply a transaction",()=>{
  check({title:"台塑化合併營業額",summary:"美國期中選舉影響"},["company.earnings","world.election"],["company.deal"]);
  check("中租-KY自結合併損益及合併稅前淨利",["company.earnings"],["company.deal"]);
  check("自結合併損益 合併 母公司 合併 母公司 稅前 合併營業外淨收益",["company.earnings"],["company.deal"]);
  check("合併稅後自結損益與合併稅後盈餘",["company.earnings"],["company.deal"]);
  check("完成合併後公告合併營業收入",["company.deal","company.earnings"]);
  check("更正合併資產負債表及合併財務報表附註揭露內容",["company.earnings"],["company.deal"]);
  check("中工更新115年度簡式合併財務預測資訊",["company.outlook"],["company.deal","company.earnings"]);
  check("占本月合併報表進貨金額百分比",[],["company.earnings","company.deal"]);
  check("Fiscal Q1 Results, Fiscal 2027 Outlook",["company.earnings","company.outlook"],["macro.fiscal"]);
  check("Fiscal 2027 Outlook",["company.outlook"],["macro.fiscal","company.earnings"]);
  check({sourceId:"federal-register",title:"Notice of Fiscal Year 2027 Planning"},[],["company.outlook","macro.fiscal"]);
  const alert=check({sourceId:"tw-ncdr-active-cap-alerts",title:"疏散避難｜萬里溪堰塞湖警戒區違者將依災害防救法舉發裁罰"},["society.safety"],["company.legal"]);
  assert.deepEqual(alert.claims,[]);
});
