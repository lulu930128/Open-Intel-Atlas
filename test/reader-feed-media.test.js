import test from "node:test";
import assert from "node:assert/strict";
import { parseFeedItems } from "../src/atlasParsers.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { feedMedia } from "../src/sources/news/feedMedia.js";
import { normalizeDocumentMedia } from "../src/documents/media.js";
import { recoverArticleMedia } from "../src/documents/mediaMetadata.js";

const personal = "personal_noncommercial";
const registry = buildSourceRegistry(loadConfig({ATLAS_MEDIA_USAGE_CONTEXT:personal,ATLAS_CONTENT_USAGE_CONTEXT:personal}));
const now = () => "2026-12-29T05:30:00.000Z";
const yh = "https://img.yna.co.kr/photo/yna/YH/2024/01/09/PYH2024010909710001300_P2.jpg";
const article = "https://www.yna.co.kr/view/AKR20261229113700054";
const image = "https://img.yna.co.kr/etc/inner/KR/2026/12/29/AKR20261229113700054_01_i_P2.jpg";
const link = url => '<link>'+url+'</link>';
const photo = url => '<media:content type="image/jpeg" url="'+url+'"></media:content>';
const rss = (url, extras) => '<rss><channel><item><title>News</title>'+link(url)+
  '<pubDate>Tue, 29 Dec 2026 12:05:02 +0900</pubDate>'+extras+'</item></channel></rss>';

async function replay(source, xml) {
  const result = await source.run({source,now,http:{getText:async url => ({status:200,url,data:xml,rawPayload:xml})}});
  const doc = result.documents[0];
  const archive = JSON.parse(result.fetches[0].payload_text);
  assert.equal(archive.media_revision,source.mediaPolicy.version);
  assert.ok(!JSON.stringify(archive).includes("private-body"));
  const media = normalizeDocumentMedia(source,feedMedia(source,archive.items[0]),doc.id,now());
  assert.deepEqual(media,doc.media);
  return media;
}

test("Yonhap permits reviewed RSS JPEGs only for personal subscriptions and retains attribution in replay",async()=>{
  for (const id of ["yonhap-local","yonhap-politics","yonhap-society","yonhap-international"]) {
    const source = registry.get(id);
    const [unverified] = await replay(source,rss(article,photo(image)));
    assert.equal(unverified.display_policy,"candidate");
    const [video] = await replay(source,rss(article,photo(yh)).replace("News","[영상] 뉴스"));
    assert.equal(video.display_policy,"candidate");
    const [img] = await replay(source,rss(article,photo(yh)+"<description>private-body</description>"));
    assert.deepEqual([img.attribution,img.url,img.display_policy],["연합뉴스",yh,"remote_embed"]);
    for (const cfg of [{ATLAS_MEDIA_USAGE_CONTEXT:personal},{ATLAS_CONTENT_USAGE_CONTEXT:personal}])
      assert.equal(buildSourceRegistry(loadConfig(cfg)).get(id).mediaPolicy.default_display_policy,"candidate");
  }
});

test("Reject wire services, foreign credits, explicit restrictions, crossed article IDs and unsigned aliases",()=>{
  const source=registry.get("yonhap-politics");
  for (const entry of [
    photo(image.replace("1137","1138")), photo(image.replace("img.yna.co.kr","img.yna.co.kr.example.org")),
    photo("https://img.yna.co.kr/photo/ap/2026/12/29/PAP2026122900000000000_P2.jpg"),
    photo(image+"?expire=123"), photo(image)+"<media:restriction>deny</media:restriction>",
    photo(image).replace("</media:content>","<media:credit>Other Person</media:credit></media:content>"),
    photo(image)+"<description>Reuters</description>",photo(image).replace("image/jpeg","video/mp4")
  ]) assert.deepEqual(feedMedia(source,parseFeedItems(rss(article,entry))[0]),[]);
});

test("Atom alternate wins over enclosures, resolving relative URLs, dropping duplicates, non-image and inline decoys",()=>{
  const [item]=parseFeedItems('<feed><entry><link rel="self" href="https://feed.example/123"/>'+
    '<link rel="enclosure" type="image/jpeg" href="../cover.jpg"/><link rel="alternate" href="https://publisher.example/news/7"/>'+
    '<enclosure url="/cover.jpg" type="image/jpeg"/><link rel="enclosure" href="movie" type="video/mp4"/>'+
    '<content><![CDATA[<media:content url="https://publisher.example/fake.jpg"/>]]></content>'+
    '<!--<media:thumbnail url="/fake2.jpg"/>--></entry></feed>');
  assert.equal(item.link,"https://publisher.example/news/7");
  assert.deepEqual(item.media.map(i=>i.url),["https://publisher.example/cover.jpg"]);
});

test("MIT credits stay inside each media element and survive metadata replay",async()=>{
  const source=registry.get("mit-quantum-computing");
  const path="https://news.mit.edu/sites/default/files/styles/news_article__cover_image__original/public/images/202612/";
  const xml=rss("https://news.mit.edu/2026/sample-1229",
    '<media:content url="'+path+'A.jpg?itok=abc123" type="image/jpeg"/>'+
    '<media:content url="'+path+'B.jpg?itok=abc123" type="image/jpeg"><media:credit><![CDATA[Credit: MIT News]]></media:credit></media:content>'+
    '<media:content url="'+path+'C.jpg?itok=abc123" type="image/jpeg"><media:credit>Getty</media:credit></media:content>');
  assert.deepEqual(parseFeedItems(xml)[0].media.map(i=>i.credit),[undefined,"Credit: MIT News","Getty"]);
  const accepted=await replay(source,xml);
  assert.equal(accepted.length,1);
  assert.equal(accepted[0].url,path+"B.jpg?itok=abc123");
  assert.match(accepted[0].attribution,/Credit: MIT News/);
});

test("NVIDIA uses the Atom publisher's lead featured visual, never unrelated inline content",async()=>{
  const source=registry.get("nvidia-developer");
  const img="https://developer-blogs.nvidia.com/wp-content/uploads/2026/12/dynamo-crop-768x432.png";
  const xml='<feed><entry><link rel="alternate" href="https://developer.nvidia.com/blog/dynamo/"/>'+
    '<title>News</title><published>2026-12-29T00:00:00Z</published><summary type="html"><![CDATA['+
    '<img width="768" height="432" src="'+img+'" class="webfeedsFeaturedVisual wp-post-image" />private-body]]></summary></entry></feed>';
  assert.equal((await replay(source,xml))[0].url,img);
  for (const x of [xml.replace("wp-post-image","unrelated"),xml.replace("<img","<a><img"),
    xml.replace("developer-blogs.","not-developer-blogs."),xml.replace("dynamo-crop","logo")])
    assert.deepEqual(await replay(source,x),[]);
});

test("Google Research keeps reviewed feed metadata without inferring image display rights",async()=>{
  const xml=rss("https://research.google/blog/ai-example/",'<media:thumbnail url="https://storage.googleapis.com/gweb-research2023-media/original_images/cover.gif"/>');
  const [img]=await replay(registry.get("google-research"),xml);
  assert.equal(img.display_policy,"candidate");
});

test("MOL requires matching og:url with optional slash, ignores percentage dimensions and rejects third-party JSON-LD",async()=>{
  const actual=registry.get("tw-mol-press");
  assert.equal(actual.mediaPolicy.default_display_policy,"candidate");
  // Exercise metadata validation under a simulated host that allows embedding.
  const source={...actual,mediaPolicy:{...actual.mediaPolicy,default_display_policy:"remote_embed"}};
  const url="https://www.mol.gov.tw/1607/1632/1633/12345/";
  const photo="/media/abcdefgh/附圖分享.jpg";
  const identity='<meta property="og:url" content="'+url.slice(0,-1)+'">';
  const doc={id:"doc:sample",source_id:source.id,canonical_url:url};
  async function read(head) {
    const result=await recoverArticleMedia({source,document:doc,http:{getText:async()=>({status:200,contentType:"text/html",data:head})},now});
    return result.media.map(i=>i.url);
  }
  const og='<meta property="og:image" content="'+photo+'"><meta property="og:image:width" content="50%">';
  const expected=[new URL(photo,url).href];
  assert.deepEqual(await read(og),[]);
  assert.deepEqual(await read(identity+og),expected);
  assert.deepEqual(await read(identity.replace("12345","12346")+og),[]);
  const ld=(id, img)=>'<script type="application/ld+json">'+JSON.stringify({"@type":"NewsArticle",url:id,image:img})+'</script>';
  assert.deepEqual(await read(identity+ld(url,photo)),expected);
  assert.deepEqual(await read(identity+ld(url+"2",photo)),[]);
  assert.deepEqual(await read(identity+ld(url,{"@type":"ImageObject",url:photo,creditText:"Other"})),[]);
  assert.deepEqual(await read(identity+ld(url,"https://other.example"+photo)),[]);
});
