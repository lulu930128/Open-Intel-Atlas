import test from "node:test";
import assert from "node:assert/strict";
import { buildSourceRegistry } from "../src/atlasSourceRegistry.js";
import { loadConfig } from "../src/config.js";
import { parseFeedItems } from "../src/atlasParsers.js";
import { feedMedia, presidentMedia } from "../src/sources/news/feedMedia.js";
import { normalizeDocumentMedia } from "../src/documents/media.js";

const clock = () => "2026-12-27T12:12:00.000Z";
const personal = "personal_noncommercial";
const registry = buildSourceRegistry(loadConfig({
  ATLAS_CONTENT_USAGE_CONTEXT: personal, ATLAS_MEDIA_USAGE_CONTEXT: personal
}));
const bbc = "https://ichef.bbci.co.uk/ace/standard/240/images/news/123.jpg";
const thumbnail = url => '<media:thumbnail width="240" height="135" url="' + url + '"/>';
function rss(link, media) {
  return '<rss><channel><image><url>https://example.org/channel.jpg</url></image><item>' +
    '<link>' + link + '</link><title>新聞標題</title><pubDate>Sun, 27 Dec 2026 10:10:00 GMT</pubDate>' +
    '<description>（中央社台北27日電）保留訊頭。</description>' + media + '</item></channel></rss>';
}

async function read(id, link, media) {
  const source = registry.get(id);
  const data = rss(link, media);
  return source.run({ source, now: clock, http: {
    async getText(url) { return { status: 200, url, data, rawPayload: data }; }
  } });
}

test("MEDIA BBC Business and World keep the exact item thumbnail with credit, only in the reviewed context", async () => {
  const link = "https://www.bbc.co.uk/news/articles/c123";
  for (const id of ["bbc-world-rss", "bbc-business"]) {
    const result = await read(id, link, thumbnail(bbc));
    const [image] = result.documents[0].media;
    assert.deepEqual([image.url, image.width, image.height, image.attribution, image.display_policy],
      [bbc, 240, 135, "BBC News", "remote_embed"]);
    const source = buildSourceRegistry(loadConfig({})).get(id);
    assert.equal(source.mediaPolicy.default_display_policy, "candidate");
    assert.deepEqual((await read(id, link, thumbnail("https://ichef.bbci.co.uk.example.org/x.jpg"))).documents[0].media, []);
    if (id === "bbc-business") {
      const entry = JSON.parse(result.fetches[0].payload_text).items[0];
      assert.equal(feedMedia(registry.get(id), entry)[0].url, bbc);
      assert.equal(entry.media[0].display_policy, undefined);
    }
  }
});

test("MEDIA extraction ignores channel artwork, article HTML, malformed and non-image attachments", () => {
  const [item] = parseFeedItems(rss("https://www.bbc.co.uk/news/articles/c123",
    '<content:encoded><![CDATA[' + thumbnail(bbc) + ']]></content:encoded><!--' + thumbnail(bbc) + '-->' +
    '<media:content medium="video" url="https://example.org/video"/>' +
    '<enclosure url="https://example.org/audio.mp3"/>' +
    '<media:thumbnail url="https://example.org/&#999999999999;.jpg"/>'));
  assert.deepEqual(item.media, []);
});

test("MEDIA private RSS candidates stay tied to accepted item links and never imply article permission", async () => {
  for (const [id, link, url] of [
    ["cna-world", "https://www.cna.com.tw/news/aopl/202612270001.aspx", "https://imgcdn.cna.com.tw/photos/feed.jpg"],
    ["cna-finance", "https://www.cna.com.tw/news/afe/202612270001.aspx", "https://imgcdn.cna.com.tw/photos/feed.jpg"],
    ["ltn-life", "https://news.ltn.com.tw/news/life/breakingnews/10001", "https://img.ltn.com.tw/feed.jpg"],
    ["ltn-world", "https://news.ltn.com.tw/news/world/breakingnews/10002", "https://img.ltn.com.tw/feed.jpg"],
    ["yahoo-tw-market", "https://tw.stock.yahoo.com/news/story.html", "https://s.yimg.com/news/feed.jpg"]
  ]) {
    const result = await read(id, link, thumbnail(url) + thumbnail("https://example.net/reject.jpg"));
    const [document] = result.documents;
    assert.deepEqual(document.media.map(m => [m.url, m.display_policy]), [[url, "candidate"]]);
    const [entry] = JSON.parse(result.fetches[0].payload_text).items;
    assert.equal(entry.media[0].url, url);
    assert.equal(registry.get(id).mediaArticleRule, undefined);
    assert.doesNotMatch(result.fetches[0].payload_text, /reject.jpg|channel.jpg/);
    if (id === "cna-world") {
      assert.equal(document.summary, "（中央社台北27日電）保留訊頭。");
      assert.equal(document.media[0].attribution, "中央通訊社");
    }
    assert.equal((await read(id, link, "")).documents[0].media.length, 0);
  }
});

test("MEDIA President news only accepts same-office official images, with no article fallback on explicit restrictions", () => {
  const source = registry.get("tw-president-office-news");
  const url = "https://www.president.gov.tw/img/Image/news20261227.jpg";
  const entry = { URL: "https://www.president.gov.tw/NEWS/40558", Images: [
    { FileTitle: "總統出席活動", FileUrl: url },
    { FileTitle: "第三方提供", FileUrl: url.replace("news", "other") },
    { FileTitle: "未經授權不得轉載", FileUrl: url.replace("news", "restricted") },
    { FileTitle: "活動", FileUrl: url.replace("www.", "example.") },
    { FileTitle: "活動", FileUrl: url.replace("/img/Image/", "/img/logo/") }
  ] };
  const media = normalizeDocumentMedia(source, presidentMedia(entry), "doc:example", clock());
  assert.deepEqual(media.map(m => [m.url, m.display_policy, m.attribution]), [[url, "candidate", "中華民國總統府"]]);
  assert.deepEqual(presidentMedia({ ...entry, Description: "本文圖片須另行授權" }), []);
  assert.deepEqual(presidentMedia({ ...entry, URL: "https://www.president.gov.tw/Page/20" }), []);
  const rule = source.mediaArticleRule;
  assert.ok(rule.path.test("/NEWS/40558"));
  assert.equal(rule.eligible({ raw_metadata: { image_count: 0 } }), true);
  assert.equal(rule.eligible({ raw_metadata: { image_count: 1 } }), false);
  assert.equal(rule.eligible({ raw_metadata: { image_count: 0, media_excluded: true } }), false);
  assert.equal(rule.eligible({}), false);
});
