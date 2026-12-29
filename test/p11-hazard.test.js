import test from "node:test";
import assert from "node:assert/strict";
import { hazardTerms,hazardRelation } from "../src/documents/readerHazard.js";

function bulletin(id,summary,start="2026-12-31T08:04:00.000Z",end="2026-12-31T09:04:00.000Z",extra={}) {
  const m={event_eligible:true,source_scope:"TW",originating_agency:"中央氣象署",provider_record_id:id,
    event_key:"ncdr-cap:"+id,cap_status:"Actual",cap_message_type:"Alert",cap_effective:start,
    cap_expires:end,event_type_candidate:"hazards.earthquake",...extra};
  return {document_id:id,external_id:id,source_id:"tw-ncdr-active-cap-alerts",summary,
    published_at:start,observed_at:start,document_type:"hazard_observation",event_key:m.event_key,
    raw_metadata_json:JSON.stringify(m)};
}

test("Reader uses official quake identity, epicentre, time and magnitude, not issue order",()=>{
  const id="CWA-EQ115122-2026-1231-160031";
  const text="12/31 16:00宜蘭縣近海發生規模5.1有感地震，最大震度花蓮縣4級。";
  const cap=bulletin(id,text);
  const report={document_id:"press",source_id:"example",document_type:"news",published_at:"2026-12-31T08:08:00.000Z",
    title:"宜蘭近海16:00規模5.1地震 花蓮最大震度4級"};
  assert.deepEqual(hazardTerms(cap),["h:eq:2026-12-31T16:00:5.1:宜蘭近海"]);
  assert.equal(hazardRelation(cap,report),"event");
  assert.equal(hazardRelation({...report,title:"宜蘭近海地震規模5.1",summary:"今天下午4時00分發生地震"},cap),"event");
  for (const [from,to] of [["宜蘭","花蓮"],["16:00","15:59"],["5.1","5.2"],["4級","3級"],["宜蘭","昨日宜蘭"]])
    assert.equal(hazardRelation(cap,{...report,title:report.title.replace(from,to)}),null);
  for (const item of [bulletin(id,text.replace("16:00","15:59")),bulletin(id,text,undefined,undefined,{cap_message_type:"Cancel"}),
    {...cap,event_key:null},{...cap,raw_metadata_json:"{}"},{...cap,document_id:"another"}])
    assert.equal(hazardRelation(item,item.document_id==="another"?cap:report),null);
  assert.equal(hazardRelation({...report,document_id:"other"},report),null);
});

test("Reader connects only overlapping weather updates with a shared cause and locations",()=>{
  const alert=bulletin("CWA-Weather_cold-surge_202612311604001","寒流影響，台中、苗栗、南投地區低溫");
  const update=(text,at="2026-12-31T08:45:00.000Z")=>bulletin("CWA-Weather_cold-surge_202612311645001",
    text,at,"2026-12-31T10:00:00.000Z",{cap_message_type:"Update",event_type_candidate:"hazards.coldwave"});
  const text="寒流影響，南投、嘉義及苗栗地區低溫";
  assert.equal(hazardRelation(update(text),alert),"progression");
  for(const other of [update(text,"2026-12-31T09:04:00.000Z"),update(text.replace("寒流","冷氣團")),
    update(text.replace("苗栗","雲林")),update(text+"解除")])
    assert.equal(hazardRelation(alert,other),null);
});
