import {test} from "node:test";
import assert from "node:assert/strict";
import {newsroomFeeds} from "../src/sources/news/publisherFeeds.js";
const source=newsroomFeeds.find(s=>s.id==="yahoo-tw-international");
const at="2026-12-26T04:00:00.000Z", published="2026-12-26T03:04:25Z";
const link="https://tw.news.yahoo.com/test-030425849.html";
const blank='<item><title/><link>'+link+'</link><pubDate>'+published+'</pubDate><description>NO TEASER</description></item>';
const good='<item><title>Valid</title><link>https://tw.news.yahoo.com/other-030425849.html</link><pubDate>'+published+'</pubDate></item>';
const match='<url><loc>'+link+'</loc><video:video><video:title>Original｜#來源</video:title><video:publication_date>'+published+'</video:publication_date><video:description>private</video:description></video:video></url>';
function run(index,rows=good+blank,pendingVideos=[]){
  return source.run({source,now:()=>at,pendingVideos,http:{async getText(url,options){
    if(url.includes("/rss?")) return {url,status:200,data:"<rss>"+rows+"</rss>"};
    assert.equal(url,"https://tw.news.yahoo.com/video-sitemap-2026-12-26.xml");
    assert.equal(options.redirect,"error");assert.equal(options.retries,0);
    if(index instanceof Error) throw index;
    return {url,status:200,data:'<urlset xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">'+index+'</urlset>'};
  }}});
}
test("Yahoo video metadata requires exact link, time and a unique title without expanding RSS membership",async()=>{
  const out=await run(match+match.replace("test-","unrelated-"));
  assert.equal(out.status,"success");assert.equal(out.documents.length,2);
  const d=out.documents[1];
  assert.equal(d.title,"Original｜#來源");assert.equal(d.canonical_url,link);
  assert.equal(d.raw_metadata.event_eligible,false);assert.equal(d.raw_metadata.evidence_support,false);
  assert.equal(d.raw_metadata.title_evidence.sha256.length,64);
  assert.doesNotMatch(JSON.stringify(out),/private|NO TEASER|unrelated/);
  for(const invalid of [match+match,match.replace("03:04","02:04"),match.replace("test-","wrong-"),match.replace("video:title","title"),new Error("timeout")]){
    const failed=await run(invalid);assert.equal(failed.status,"partial");assert.equal(failed.counts.failed_count,1);
    assert.equal(failed.documents.length,1);
  }
});
test("Yahoo pending references survive feed rollover, including rate limiting; no inference from URL",async()=>{
  const err=Object.assign(new Error("429"),{status:429,retryAfterAt:"2026-12-27T00:00:00Z"});
  const blocked=await run(err,blank);
  assert.equal(blocked.status,"partial");assert.equal(blocked.retry_after_at,err.retryAfterAt);
  const saved=JSON.parse(blocked.fetches[0].payload_text).unresolved;
  assert.equal(saved.length,1);
  const retry=await run(match,good,saved);
  assert.equal(retry.documents.length,2);
  assert.equal(retry.documents[1].id,(await run(match)).documents[1].id);
  assert.equal((await run(match,good+blank,saved)).documents.length,2);
  const unsafe=await run(match,good+blank.replace("tw.news.yahoo.com","tw.news.yahoo.com.invalid"));
  assert.equal(unsafe.counts.failed_count,1);
  assert.equal(JSON.parse(unsafe.fetches[0].payload_text).unresolved.length,0);
});
