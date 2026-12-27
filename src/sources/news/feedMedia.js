// These terms cover the publisher's own RSS presentation, not article-page
// harvesting. A new host or a changed format needs separate review.
const reviews = {
  cna: {
    terms: "https://www.cna.com.tw/about/rss.aspx",
    host: /^(?:[a-z0-9-]+\.)*cna\.com\.tw$/,
    reason: "Private RSS permits a lead image link with 中央通訊社 credit and the original dateline. No verified item image host in reviewed feeds."
  },
  ltn: {
    terms: "https://service.ltn.com.tw/RSS",
    host: /^(?:[a-z0-9-]+\.)*ltn\.com\.tw$/,
    reason: "Private non-commercial RSS with original credit. No verified item image host. No article-page permission."
  },
  yahoo: {
    terms: "https://tw.stock.yahoo.com/rss-help",
    host: /^(?:[a-z0-9-]+\.)*(?:yahoo\.com|yimg\.com)$/,
    reason: "Private RSS requires Yahoo股市 credit and original partner titles. A channel logo is not article evidence. Partner image rights unverified."
  },
  ttv: {
    terms: "https://ttv.com.tw/group/15/rss/default.asp",
    host: /^(?:[a-z0-9-]+\.)*ttv\.com\.tw$/,
    reason: "Private RSS headlines and links only. Third-party image display unverified."
  }
};

function reviewFor(id) {
  if (id.startsWith("cna-")) return reviews.cna;
  if (id.startsWith("ltn-")) return reviews.ltn;
  if (id.startsWith("yahoo-tw-")) return reviews.yahoo;
  if (id === "ttv-latest") return reviews.ttv;
  return null;
}

const reviewedAt = "2026-12-27T12:26:00.000Z";
export function publisherMediaPolicy(id) {
  if (id === "bbc-business" || id === "bbc-world-rss") return bbcNewsMediaPolicy;
  const review = reviewFor(id);
  if (!review) return undefined;
  return {
    version: "publisher-rss-candidate-v1", default_display_policy: "candidate",
    allowed_origins: ["feed"], terms_url: review.terms, reviewed_at: reviewedAt,
    reason: review.reason
  };
}

export function bbcNewsMediaPolicy(config) {
  const enabled = config.mediaUsageContext === "personal_noncommercial";
  return {
    version: "bbc-news-rss-personal-v1",
    rights_class: "licensed",
    display_authorization: "public_terms",
    allowed_hosts: ["ichef.bbci.co.uk"],
    allowed_origins: ["feed"],
    terms_url: "https://downloads.bbc.co.uk/usingthebbc/bbc_terms_of_use_31March2022english.pdf",
    reviewed_at: "2026-08-30T07:30:00.000Z",
    default_display_policy: enabled ? "remote_embed" : "candidate",
    reason: enabled
      ? "BBC News RSS thumbnail displayed unchanged from the feed on this local personal, non-commercial runtime, with BBC News attribution and an original-article link."
      : "BBC News RSS thumbnails require an explicit personal, non-commercial runtime context; commercial or unreviewed use remains candidate-only."
  };
}

function httpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x20\\]/.test(value)) return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.port && !url.username && !url.password ? url : null;
}

// The same path handles parsed items and metadata-only archive entries. Never
// inherit a channel logo, a site's OG tag, or policy/credit from the raw item.
export function feedMedia(source, item) {
  if (!Array.isArray(item?.media) || !item.media.length) return [];
  const bbc = source.id === "bbc-business" || source.id === "bbc-world-rss";
  const review = reviewFor(source.id);
  if (!bbc && !review) return [];
  const article = httpsUrl(item.link);
  if (!article || article.pathname === "/") return [];
  if (bbc && !/^(?:www\.)?bbc\.(?:com|co\.uk)$/.test(article.hostname)) return [];
  if (review && !review.host.test(article.hostname)) return [];
  if (/<(?:media:|dc:)?(?:rights|copyright|license)\b/i.test(item.raw || "")) return [];
  const result = [];
  for (const entry of item.media.slice(0, 24)) {
    const url = httpsUrl(entry?.url);
    if (!url || (entry.origin && entry.origin !== "feed")) continue;
    if (bbc) {
      if (entry.role !== "thumbnail" || url.hostname !== "ichef.bbci.co.uk") continue;
    } else if (!review.host.test(url.hostname) || url.search) continue;
    result.push({
      url: url.href, role: entry.role === "thumbnail" ? "thumbnail" : "main", origin: "feed",
      attribution: source.attribution, mimeType: entry.mimeType || entry.mime_type || null,
      width: entry.width, height: entry.height
    });
    if (review === reviews.cna || result.length === 8) break;
  }
  return result;
}

// Retain only the accepted media metadata, not markup, binary assets or a
// past display decision. A later replay must re-evaluate the current policy.
export function archivedFeedMedia(document) {
  if (!document?.media?.length) return {};
  return { media: document.media.map(({ url, role, width, height, mime_type }) =>
    ({ url, role, width, height, mime_type })) };
}

const presidentOrigin = "https://www.president.gov.tw";
const presidentPath = /^\/news\/\d+$/i;
const imagePath = /^\/img\/Image\/.+\.(?:jpg|jpeg|png|webp)$/i;
const exclude = /(?:未經.{0,12}(?:同意|授權)|(?:須|需|應).{0,8}(?:取得|徵得|經).{0,8}(?:同意|授權)|禁止(?:使用|轉載)|不得(?:使用|轉載)|版權所有|另行授權|第三方|商標|標誌|翻攝|(?:圖|照片|影像)(?:片)?(?:來源|提供|[／：:])|Getty Images|Reuters|Associated Press|©|all rights reserved)/iu;

export function presidentExcluded(item) {
  return exclude.test([item.Title, item.Description, item.Copyright, item.Rights, item.License].join(" "));
}

export const presidentArticleRule = {
  origin: presidentOrigin, path: presidentPath, imagePath, exclude,
  termsUrl: presidentOrigin + "/Page/18",
  eligible(document) {
    return document.raw_metadata?.image_count === 0 && !document.raw_metadata.media_excluded
      && !exclude.test([document.title, document.summary].join(" "));
  }
};

export function presidentMediaPolicy() {
  return {
    version: "president-open-data-v2", rights_class: "licensed", display_authorization: "public_terms",
    default_display_policy: "candidate",
    allowed_hosts: ["www.president.gov.tw"], allowed_origins: ["official"],
    terms_url: presidentArticleRule.termsUrl, reviewed_at: "2026-12-27T13:01:20.864Z",
    reason: "中華民國總統府 Page/20 news images, Government Open Data License 1.0. Attribute the office. Exclude logos, third-party and separately restricted material. No endorsement. NEWS/40558 and 40556 image and OG links redirected to HTML outside the site. Keep metadata only until external display is verified."
  };
}

export function presidentMedia(item) {
  const article = httpsUrl(item?.URL);
  if (!article || article.origin !== presidentOrigin || !presidentPath.test(article.pathname)
      || !Array.isArray(item.Images) || presidentExcluded(item)) return [];
  const accepted = [];
  for (const image of item.Images) {
    const url = httpsUrl(image?.FileUrl);
    if (!url || url.origin !== presidentOrigin || !imagePath.test(url.pathname) || url.search
        || /提供/.test(image.FileTitle) || exclude.test([image.FileTitle, image.Copyright, image.Rights, image.License, image.Credit].join(" "))) continue;
    accepted.push({
      url: url.href, origin: "official", role: "supporting",
      altText: image.FileTitle, attribution: "中華民國總統府"
    });
    if (accepted.length === 8) break;
  }
  return accepted;
}
