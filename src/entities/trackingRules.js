import { taiwanReport } from "./equityReports.js";
import { disclosureLabels, guidance } from "./companyIntelligence.js";

export const RULE = "company-v3";

// Representation is explicit. A parent's own investment, guarantee or sale
// involving its subsidiary is not by itself a delegated disclosure.
export function delegatedSubject(title) {
  const text = title.normalize("NFKC").replace(/\s+/g, "");
  return /(?<!取|替|交|世|現|時)代(?:表|為)?(?:公告)?(?:本公司之?|本集團之?)?(?:重要|海外|境外|大陸|國內|國外|非重要|轉投資|直接|間接|持股100%之?)*(?:子|孫)公司/u.test(text)
    && !/代(?:子|孫)公司(?:背書保證|提供擔保|清償)/u.test(text);
}
const states = {cancelled:"cancelled",postponed:"delayed",revised:"revised",announced:"open"};
const phase = [["volume_production",/量產|mass production/i],["pilot",/試產|pilot production/i],
  ["qualification",/通過驗證|驗證階段/],["sampling",/送樣/],["construction",/建廠|擴廠|擴產/]];

function day(text) {
  const m=text.match(/(20\d{2})[-年/](\d\d?)[-月/](\d\d?)日?/);
  if(!m) return null;
  const date=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null;
}

export const conditionalDelay=title=>/(?:若|倘|如因|如果|如遇|可能|視.{1,8}情況).{0,50}(?:延期|延後)/u.test(title.normalize("NFKC").replace(/\s+/g,""));

// A move needs both stated dates and an identical field 4, including any webcast ID.
// The structured current meeting supplies the year when the title only names month/day.
export function movedMeeting(title,summary,target) {
  if(!target || conditionalDelay(title)) return null;
  const clean=title.normalize("NFKC").replace(/\s+/g,"");
  const date=String.raw`(?:(\d{3,4})[年/])?(\d\d?)[月/](\d\d?)日?`;
  const original=[...clean.matchAll(new RegExp("原[訂定](?:於)?"+date,"g"))];
  const next=[...clean.matchAll(new RegExp("(?:延期|延後|改)(?:至|到|為)"+date,"g"))];
  if(original.length!==1||next.length!==1||original[0].index>=next[0].index) return null;
  function iso([,y,m,d]) {
    const year=y?Number(y)+(y.length===3?1911:0):Number(target.slice(0,4));
    return year+"-"+m.padStart(2,"0")+"-"+d.padStart(2,"0");
  }
  const from=iso(original[0]),to=iso(next[0]),description=meetingDescription(summary);
  if(!target.startsWith(to+"T")||from>=to||!description) return null;
  return {original:from+target.slice(10),description};
}

export function meetingDescription(summary) {
  const fields=[...(summary||"").normalize("NFKC").replace(/\s+/g,"")
    .matchAll(/4\.法人說明會擇要訊息:(.+?)5\.其他應敘明事項/g)];
  if(fields.length!==1||/^(?:無|不適用|詳附件)$/.test(fields[0][1])) return null;
  return fields[0][1];
}

// Exact place, issuer and local minute. Never match a venue by substring.
export function venue(summary) {
  const match=[...(summary||"").normalize("NFKC").replace(/\s+/g,"")
    .matchAll(/3\.召開法人說明會之地點:(.+?)4\.法人說明會/g)];
  if(match.length!==1 || /詳|未定|線上|另行|^無$/.test(match[0][1])) return null;
  return match[0][1];
}

// A match supplies a candidate. Only an issuer can confirm its own milestone.
// Never pair documents by approximate title, year or reporting period.
export function classify(d,issuer) {
  if (delegatedSubject(d.title)) return null;
  const title=d.title.normalize("NFKC");
  const official=issuer && (d.authority_class==="official" || d.source_class==="issuer_newsroom");
  const report=official && (taiwanReport(d)||d.filing?.report);
  const labels=disclosureLabels(d);
  const amend=report?.revision || ["revised","postponed","cancelled"].includes(report?.status) || labels.change_kind!=="first_observed" || /更正|修訂|延期|取消|撤回|correction|withdraw/i.test(title);
  if(official && conditionalDelay(title) && /法說會|法人說明會/.test(title.replace(/\s+/g,""))) {
    if(report?.kind!=="investor_conference") return null;
    return {kind:"commitment",milestone:report.kind,state:"open",target:report.stated_time,
      precision:report.precision,zone:report.time_zone,amend:true,conditional:true,reason:"CONDITIONAL_NOTICE"};
  }
  if(report?.stated_time) return {kind:"commitment",milestone:report.kind,state:states[report.status]||"open",
    target:report.stated_time,precision:report.precision,zone:report.time_zone,amend,reason:report.status==="postponed"?"ISSUER_POSTPONEMENT":"ANNOUNCED_SCHEDULE"};
  if(report?.kind==="financial_report") return {kind:"fact",milestone:"financial_report",state:"reported",
    reason:"ISSUER_REPORT",amend,values:{start:report.start,end:report.end,revenue:report.revenue,
      revenue_unit:report.revenue_unit,eps:report.eps,eps_unit:report.eps_unit,eps_basis:report.eps_basis,period_basis:report.period_basis}};
  const forecast=official && guidance({...d,...labels});
  if(forecast) return {kind:"outlook",milestone:"guidance",state:forecast.action==="withdrawn"?"withdrawn":"open",
    amend:amend||forecast.action!=="statement",reason:"ISSUER_OUTLOOK",values:{period:forecast.period,action:forecast.action,
      revenue:forecast.revenue,eps:forecast.eps,gross_margin:forecast.gross_margin}};
  const matches=phase.filter(([,pattern])=>pattern.test(title));
  if(matches.length) {
    const milestone=matches.length===1?matches[0][0]:"multiple_phases";
    const negated=/尚未|未能|未完成|否認|不實|澄清|無法|傳聞|未確認|並未|未達|未量產|不會|not |denies/i.test(title);
    const plan=/預計|將於|預定|承諾|目標|計畫|計劃|expects|plans/i.test(title);
    const completed=!plan&&!negated&&/已(?:正式|開始|進入|完成)?(?:量產|試產|送樣|擴廠|建廠|通過驗證)/.test(title);
    const action=/取消|終止/.test(title)?"cancelled":/延期|延後/.test(title)?"delayed":completed?"completed":"open";
    if(!official || matches.length!==1 || (!plan && !completed && !amend && !negated))
      return {kind:"lead",milestone,state:"unresolved",reason:"UNCONFIRMED_LEAD"};
    const date=day(title.split(/改至|延至|延後至/).at(-1));
    return {kind:"commitment",milestone,amend,state:negated?"conflict":action,
      target:plan && action!=="cancelled" && (!amend || /改至|延至|延後至|預計/.test(title)) ? date:null,
      actual:completed && /已.{0,6}於20\d\d/.test(title)?date:null,precision:"date",zone:"Asia/Taipei",
      reason:negated?"CONTRARY_EVIDENCE":completed?"ISSUER_CONFIRMED":"ISSUER_PLAN"};
  }
  if(official && d.filing?.accession)
    return {kind:"fact",milestone:"filing",state:"reported",amend,reason:"FILING_RECEIVED",
      values:{form:d.filing.form,accession:d.filing.accession}};
  if(amend && official) return {kind:"lead",milestone:"correction",state:"unresolved",reason:"UNMATCHED_CORRECTION",amend};
  if(/合作|供應協議|partnership|guidance|outlook|展望|財測/i.test(title))
    return {kind:"lead",milestone:"announcement",state:"unresolved",reason:"UNCONFIRMED_LEAD"};
  return null;
}
