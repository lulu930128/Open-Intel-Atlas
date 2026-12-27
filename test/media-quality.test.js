import assert from "node:assert/strict";
import test from "node:test";
import { createHttpClient } from "../src/atlasHttp.js";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { applyEffectiveMediaPolicy, normalizeDocumentMedia, projectMedia } from "../src/documents/media.js";
import { recoverArticleMedia } from "../src/documents/mediaMetadata.js";

const origin = "https://publisher.example";
const policy = {
  version:"test-policy", rights_class:"licensed", display_authorization:"public_terms",
  default_display_policy:"remote_embed", allowed_hosts:["publisher.example"], allowed_origins:["feed"],
  terms_url:origin + "/terms", reviewed_at:"2026-12-27T00:00:00Z"
};
const source = { id:"publisher", attribution:"Publisher", mediaPolicy:policy };
const url = origin + "/photo/42.jpg";
const normalize = candidates => normalizeDocumentMedia(source, candidates, "doc:test");
const project = (row, current = policy) => projectMedia(applyEffectiveMediaPolicy(row, current));

test("metadata quality drops trackers, logos, unsupported files, undersized and sensitive URLs, keeps RSS 240x135", () => {
  const rows = normalize([
    ...["/favicon.ico", "/LOGO.png", "/blank.gif", "/tracking/p.gif", "/ad.jpg", "/news.svg",
      "/photo.jpg?width=1", "/photo.jpg?access_token=private", "/photo.jpg?url=https%3A%2F%2Fother.example",
      ":8443/a.jpg", "/1x1.gif", "/default-image.jpg"].map(path => ({ url:origin + path })),
    {url:"https://name:pass@publisher.example/a.jpg"}, {url:"https://[::1]/a.jpg"},
    {url, width:48, height:48}, {url, width:600, height:100}, {url, mimeType:"image/svg+xml"},
    {url:origin + "/tiny.jpg", width:0}, {url:"https://assets.internal/a.jpg"},
    {url, width:240, height:135, role:"thumbnail"}, {url:url + "?utm_source=reader", role:"thumbnail"}
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].width, 240);
  assert.equal(rows[0].height, 135);
  assert.equal(project(rows[0]).url, url);
  assert.equal(project({...rows[0], url:origin + "/pixel.gif"}), null);
  assert.equal(project({...rows[0], width:1}), null);
});

test("opaque signature survives normalization, rights, origins and attribution fail closed", () => {
  const signed = url + "?z=~%20&a=1&sig=a%2Bb";
  const [row] = normalize([{url:signed, thumbnailUrl:"https://other.example/small.jpg"}]);
  assert.equal(project(row).url, signed);
  assert.equal(normalize([{url:signed + "&utm_source=feed"}])[0].url, signed);
  assert.equal(project(row).thumbnail_url, null);
  assert.notEqual(row.normalized_url, signed);
  for (const override of [
    {display_policy:"candidate"}, {display_policy:"blocked"}, {origin:"publisher"}, {rights_class:"restricted"},
    {url:"https://other.example/a.jpg"}, {attribution:" "}, {source_id:null}
  ]) assert.equal(project({...row, ...override}), null);
  for (const override of [
    {default_display_policy:"candidate"}, {allowed_origins:["official"]}, {allowed_hosts:[]}, {reviewed_at:null}
  ]) assert.equal(project(row, {...policy, ...override}), null);
  assert.equal(normalize([{url, origin:"official"}])[0].display_policy, "candidate");
});

const articleSource = {
  ...source, homepage:origin, authorityClass:"official", mediaPolicy:{...policy, allowed_origins:["official"]},
  mediaArticleRule:{
    origin, path:/^\/News\/\d+$/, termsUrl:policy.terms_url, imagePath:/^\/photo\//, exclude:/third-party/i,
    eligible:doc => doc.raw_metadata.image_count === 0
  }
};
const document = { id:"doc:test", source_id:source.id, canonical_url:origin + "/News/42", raw_metadata_json:'{"image_count":0}' };
const recover = (getText, overrides = {}) => recoverArticleMedia({ source:articleSource, document, http:{getText}, ...overrides });

test("head metadata is opt-in and article-only, rejects redirects, refusal and credential-bearing targets", async () => {
  let calls = 0;
  const count = () => { calls++; };
  for (const canonical_url of [
    "https://publisher.example.other/News/42", origin + "/photo/42", origin + "/News/42?target=http://localhost",
    origin + "/News/42#fragment", "https://other@publisher.example/News/42", "http://publisher.example/News/42"
  ]) assert.equal((await recover(count, {document:{...document, canonical_url}})).reason, "article_not_authorized");
  await recover(count, {source});
  await recover(count, {source:{...articleSource,mediaPolicy:policy}});
  await recover(count, {document:{...document,source_id:"different"}});
  await recover(count, {document:{...document,raw_metadata:{image_count:1}}});
  await recover(count, {document:{...document,media:[{url}]}});
  assert.equal(calls, 0);
  for (const status of [302, 403, 404, 429, 500]) {
    const outcome = await recover(() => { calls++; throw {status,retryAfterAt:"2026-12-28T00:00:00Z"}; });
    assert.equal(outcome.retryable, [429,500].includes(status));
    assert.equal(outcome.retryAfterAt, "2026-12-28T00:00:00Z");
    assert.deepEqual(outcome.media, []);
  }
  assert.equal(calls, 5);
  assert.equal((await recover(() => { throw new Error("timeout"); })).reason, "article_transient");
});

test("OG, Twitter and primary image metadata stay scoped to one reviewed article", async () => {
  const head = data => recover((target, opts) => {
    assert.equal(target,document.canonical_url);
    assert.equal(opts.retries,0);
    assert.equal(opts.articleHead,true);
    return {status:200, contentType:"text/html; charset=UTF-8", data};
  });
  const meta = '<meta content="/photo/42.jpg" property="og:image"><meta property="og:image:width" content="640">';
  for (const tag of [meta, '<meta name="twitter:image" content="/photo/42.jpg">','<link rel="image_src" href="/photo/42.jpg">']) {
    const result = await head(tag + '</head><body>body not saved');
    assert.equal(result.media[0].url,url);
    assert.equal(result.media[0].origin,"official");
    assert.equal(result.media[0].document_id,document.id);
    assert.equal(JSON.stringify(result).includes("body not saved"), false);
  }
  assert.equal((await head(meta)).media[0].width, 640);
  for (const item of [
    '<meta property="og:url" content="/News/41">' + meta, "third-party" + meta, "<!--" + meta + "-->",
    '<script>' + meta + '</script>', '<body>' + meta, meta.replace("/photo/", "/different/"),
    meta.replace("/photo/", "https://other.example/photo/"), meta.replace("640","1")
  ]) assert.deepEqual((await head(item)).media, []);
});

test("official media requires exact article identity including query and approved static host", async () => {
  const site = "https://www.mofa.gov.tw";
  const article = site + "/News_Content.aspx?n=96&s=123668";
  const imageOrigin = "https://ws.mofa.gov.tw";
  const asset = imageOrigin + "/001/Upload/402/relpic/74/123668/ddcee772-d673-45b2-952e-f21e75c4c14e.jpg?t=639337873778056201";
  const registry = buildSourceRegistry(loadConfig({
    ATLAS_CONTENT_USAGE_CONTEXT:"personal_noncommercial", ATLAS_MEDIA_USAGE_CONTEXT:"personal_noncommercial"
  }));
  const official = registry.get("tw-mofa-press-releases");
  let calls = 0;
  const read = (canonical, image, canonical_url = article) => recover(target => {
    calls++;
    assert.equal(target,article);
    return {status:200,contentType:"text/html",data:'<meta property="og:url" content="' + encodeURIComponent(canonical)
      + '"><meta property="og:image" content="' + image + '">'};
  }, {source:official, document:{...document,source_id:official.id,canonical_url}});
  assert.equal((await read(article + "&Create=1",asset)).media[0].url,asset);
  assert.deepEqual((await read(article.replace("123668","123669"),asset)).media,[]);
  assert.deepEqual((await read(article,asset.replace("123668","123669"))).media,[]);
  assert.deepEqual((await read(article,asset.replace("ws.","other."))).media,[]);
  assert.deepEqual((await read(article,asset,article + "&Create=1")).media,[]);
  assert.equal(calls,4);
  const ey = registry.get("tw-executive-yuan-news");
  const eyUrl = "https://www.ey.gov.tw/Page/9277F759E41CCD91/00000000-1111-2222-3333-444444444444";
  const eyHead = file => recover(() => ({
    status:200,contentType:"text/html",data:'<meta property="og:image" content="/File/' + file + '">'
  }), {source:ey, document:{...document,source_id:ey.id,canonical_url:eyUrl}});
  assert.equal((await eyHead("681EDD1C1F8CF900")).media[0].url,"https://www.ey.gov.tw/File/681EDD1C1F8CF900");
  assert.deepEqual((await eyHead("11DD3C9FFB964124")).media,[]);
});

test("article transport reads at most 64 KiB and never follows redirects, reads images or archives HTML", async t => {
  const http = createHttpClient({userAgent:"test", timeoutMs:1000, maxResponseBytes:1_000_000});
  const request = () => http.getText(document.canonical_url, {articleHead:true});
  let response, calls = 0;
  t.mock.method(globalThis, "fetch", async (_,opts) => {
    calls++;
    assert.equal(opts.redirect, "manual");
    return response;
  });
  const html = text => new Response(text, {headers:{"Content-Type":"text/html"}});
  response = html("<head></head><body>article</body>");
  const result = await request();
  assert.equal(result.data, "<head>");
  assert.equal(result.rawPayload, "");
  response = html("a".repeat(70000));
  assert.equal((await request()).data.length,65536);
  let cancelled = false;
  response = new Response(new ReadableStream({ cancel() {cancelled = true;} }), {headers:{"Content-Type":"image/jpeg"}});
  await assert.rejects(request());
  assert.equal(cancelled,true);
  response = new Response(null, {status:302,headers:{location:"https://other.example/"}});
  await assert.rejects(request(), err => err.status === 302);
  assert.equal(calls,4);
});
