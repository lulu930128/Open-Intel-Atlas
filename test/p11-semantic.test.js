import test from "node:test";
import assert from "node:assert/strict";
import { reportTerms, semanticRelation, followTerms, relatedProgress } from "../src/documents/readerStories.js";

const row=(id,title,extra={})=>({
  document_id:id,source_id:id,publisher_key:id,representative_url:"https://"+id+".example/news",
  title,published_at:"2026-12-31T15:59:00.000Z",document_type:"news",...extra
});
function compare(title,other,left={},right={},terms) {
  const a=row("first",title,left),b=row("second",other,right);
  const unique=new Set(reportTerms(a));
  const shared=terms??reportTerms(b).filter(t=>unique.has(t));
  const result=semanticRelation(a,b,shared);
  assert.equal(result,semanticRelation(b,a,shared.slice().reverse()));
  return result;
}

test("bounded multilingual retrieval keys never establish a relationship by themselves",()=>{
  const terms=reportTerms(row("first","臺灣海洋研究中心 ＡＴＬＡＳ annual conference 5,200名"));
  assert.ok(["x:台灣海","x:atlas","x:annual","n:5200","b:海洋"].every(t=>terms.includes(t)));
  const many=reportTerms(row("second","海洋研究學術交流國際研討會 "+Array.from({length:100},(_,i)=>"project"+i).join(" ")));
  assert.ok(many.length<=48);
  assert.equal(new Set(many).size,many.length);
  assert.ok(many.includes("x:project99"));
  assert.equal(compare("山林步道護溪工程今日動工 河岸整建","河岸整建 山林步道護溪工程完工",{}, {},["x:工程完","a:16"]),null);
});

test("independent anchors connect a specific project or exhibition and respect the time window",()=>{
  const a="山林步道護溪工程今日動工 河岸整建兼顧水質";
  const b="河岸整建保護水質 山林步道護溪工程完工";
  assert.equal(compare(a,b,{}, {published_at:"2026-12-31T16:08:00.000Z"}),"progression");
  assert.equal(compare(a,b,{}, {published_at:"2027-01-01T15:59:00.001Z"}),null);
  assert.equal(compare("Harbor museum hosts winter photography exhibition","Winter photography exhibition at Harbor museum draws visitors"),"event");
  assert.equal(compare("강릉 문화센터 국제사진전 개막","국제사진전 강릉 문화센터 개막 행사"),"event");
});

test("lead evidence links paraphrases but a shared publisher, boilerplate or a repeated name cannot",()=>{
  const a="河川生態研究 聚焦黑面琵鷺越冬棲地", b="黑面琵鷺追蹤調查 河川生態研究成果";
  const lead="研究團隊公布追蹤成果，聚焦黑面琵鷺越冬棲地，沿岸志工協助記錄季節遷徙活動。";
  assert.equal(compare(a,b,{}, {summary:lead}),"event");
  assert.equal(compare(a,b,{publisher_key:"one"},{publisher_key:"one",summary:lead}),null);
  assert.equal(compare(a,b,{source_id:"yonhap-local"},{source_id:"yonhap-politics",summary:lead}),null);
  assert.equal(compare(a,a,{summary:lead},{summary:lead}),"dispatch");
  assert.equal(compare("國際太空研究中心宣布衛星升空","國際太空研究中心公布預算"),null);
  assert.equal(compare("台股收盤科技類股漲20元","台股收盤科技類股漲80元"),null);
});

test("different subject, incident, place, product or direction veto common terms",()=>{
  const original="Harbor launches Orbit 2 navigation platform during maritime conference";
  for (const other of [
    "Delta launches Orbit 2 navigation platform during maritime conference",
    "Harbor denies launching Orbit 2 navigation platform during maritime conference",
    "Harbor launches Orbit 3 navigation platform during maritime conference"
  ]) assert.equal(compare(original,other),null,other);
  assert.equal(compare("台中北屯區松竹路民宅火警 消防隊救出一家人","台中北屯區旅順路民宅火警 消防隊救出一家人"),null);
  assert.equal(compare("高雄海洋中心發布沿岸水質報告 污染物增加","基隆海洋中心發布沿岸水質報告 污染物增加"),null);
  assert.equal(compare("海洋中心發布沿岸水質報告 污染物增加","海洋中心發布沿岸水質報告 污染物下降"),null);
  assert.equal(compare("海洋中心發布「海鳥遷徙」研究 海洋保育成果","海洋中心發布「珊瑚白化」研究 海洋保育成果"),null);
});

test("multilingual facts, terminal numbers and independent URL evidence",()=>{
  const a="OrbitLabs reports cyberattack response calls up 440%";
  const b="OrbitLabs揭露資安網攻增加440%";
  assert.equal(compare(a,b),"event");
  assert.equal(compare(a,b.replace("440","660")),null);
  assert.equal(compare("Nova launches electric Atlas cargo aircraft 3","Nova launches electric Atlas cargo aircraft 4"),null);
  const title="Orbit Labs launches small autonomous research vessel off coast";
  const parts={published_at:"2026-12-31T15:12:43.000Z"};
  const wire={...parts,representative_url:"https://wire.example/orbit-labs-launches-small-autonomous-research-vessel"};
  const mirror={...parts,representative_url:"https://mirror.example/orbit-labs-launches-small-autonomous-143.html"};
  assert.equal(compare(title,title,wire,mirror),"dispatch");
  assert.equal(compare(title,title,wire,parts),null);
});

test("a visiting delegation does not equate different ceremonies",()=>{
  assert.equal(compare("國際海洋保育委員會主席率團出席頒授典禮","外交部宴請國際海洋保育委員會主席訪團",
    {summary:"國際海洋保育委員會主席率團訪問台灣，與專家商談未來發展合作協議。"},
    {summary:"國際海洋保育委員會主席率團訪問台灣，與專家商談未來發展合作協議。"}),null);
});

test("a future plan, a separate prosecution, or two reactions cannot establish new facts",()=>{
  const later=(x,y)=>{
    const a=row("a",x),b=row("b",y,{published_at:"2026-12-31T16:05:00Z"});
    return relatedProgress(a,b,followTerms(a).filter(w=>followTerms(b).includes(w)));
  };
  assert.equal(later("溪畔自然公園停車場整建開工","溪畔自然公園停車場整建 明年完工"),false);
  assert.equal(later("鄉民代表候選人涉嫌賄選地檢署起訴","議員當選人涉嫌賄選地檢署起訴"),false);
  assert.equal(later("出口信用基金運用遭質疑 央行駁：與事實不符","出口信用基金運用央行駁斥與事實不符"),false);
  assert.equal(later("OrionLab launches rocket and retrieves booster","OrionLab火箭順利回收著陸"),true);
});
