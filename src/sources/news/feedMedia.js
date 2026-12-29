import { mitFeedMedia } from "./academicMedia.js";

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

// Private feed reading only. These paths are intentionally narrower than
// the CDN: Yonhap, for instance, also carries AP, AFP, Reuters and EPA images.
const yonhap = {
  terms: "https://www.yna.co.kr/rss/index", host: "img.yna.co.kr",
  article: /^https:\/\/www\.yna\.co\.kr\/view\/AKR\d{17}$/,
  image(url, entry, article) {
    if (entry.role !== "main" || (entry.mimeType || entry.mime_type) !== "image/jpeg") return false;
    const path = url.pathname;
    if (/^\/photo\/cms\/\d{4}\/\d\d\/\d\d\/\d\d\/PCM\d{17}_P2\.jpg$/.test(path)
      || /^\/photo\/yna\/YH\/\d{4}\/\d\d\/\d\d\/PYH\d{19}_P2\.jpg$/.test(path)) return true;
    const id = /^\/etc\/inner\/KR\/\d{4}\/\d\d\/\d\d\/(AKR\d{17})_\d\d_i_P2\.jpg$/.exec(path)?.[1];
    return Boolean(id && article.pathname === "/view/" + id);
  },
  reason: "Personal Yonhap RSS only. Credit 연합뉴스 with original headline and link. Display YH photo desk JPEGs only. No third-party, composite or video covers, redistribution or AI reuse."
};
const feedRules = {
  "samsung-semiconductors": {
    terms: "https://news.samsung.com/global/terms", host: "img.global.news.samsung.com",
    article: /^https:\/\/news\.samsung\.com\/global\/[a-z0-9-]+\/?$/,
    image: (url,entry) => entry.role === "main" &&
      /^\/global\/wp-content\/uploads\/\d{4}\/\d\d\/\d{8}\/Samsung[-_][\w.-]+\.(?:jpe?g|png)$/i.test(url.pathname),
    reason: "Personal, informational, non-commercial reading of Samsung Newsroom media. Retain notices, credit and article link."
  },
  "nvidia-developer": {
    terms: "https://www.nvidia.com/en-us/about-nvidia/rss/", host: "developer-blogs.nvidia.com",
    article: /^https:\/\/developer\.nvidia\.com\/blog\/[a-z0-9-]+\/?$/,
    image: (url, entry) => entry.role === "main" &&
      /^\/wp-content\/uploads\/\d{4}\/\d\d\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname),
    reason: "Personal, non-commercial RSS reading only. Use the unchanged featured image in NVIDIA's Atom summary with credit and link."
  },
  "google-research": {
    terms: "https://policies.google.com/terms", host: "storage.googleapis.com", candidate: true,
    article: /^https:\/\/research\.google\/blog\/[a-z0-9-]+\/?$/,
    image: (url, entry) => entry.role === "thumbnail" &&
      /^\/gweb-research2023-media\/original_images\/[\w.%-]+\.(?:gif|jpe?g|png|webp)$/i.test(url.pathname),
    reason: "Google Research RSS thumbnail metadata. No verified right to embed individual works."
  },
  "google-deepmind": {
    terms: "https://policies.google.com/terms", host: "lh3.googleusercontent.com", candidate: true,
    article: /^https:\/\/deepmind\.google\/blog\/[a-z0-9-]+\/?$/,
    image: (url, entry) => entry.role === "thumbnail" && /^\/[\w-]{32,}=[\w-]+$/.test(url.pathname),
    reason: "DeepMind RSS thumbnail metadata. Third-party rights not established."
  }
};

function feedRule(id) {
  return /^yonhap-(?:local|politics|society|international)$/.test(id) ? yonhap : Object.hasOwn(feedRules,id) && feedRules[id];
}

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
  const rule = feedRule(id);
  if (rule) return config => ({
    version: "reviewed-reader-feed-v1",
    default_display_policy: !rule.candidate && config.mediaUsageContext === "personal_noncommercial"
      && config.contentUsageContext === "personal_noncommercial" ? "remote_embed" : "candidate",
    ...(!rule.candidate && { rights_class:"licensed", display_authorization:"public_terms" }),
    allowed_hosts:[rule.host], allowed_origins:["feed"], terms_url:rule.terms,
    reviewed_at:"2026-12-29T05:20:00.000Z", reason:rule.reason
  });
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
const outsideCredit = /(?:\b(?:Reuters|AP|AFP|UPI|EPA|Associated Press|Getty(?: Images)?|Shutterstock|Unsplash|copyright|all rights reserved)\b|©|&copy;|무단|전재|재배포|사진\s*(?:제공|출처)|제공\s*[:：]|외신|신화통신|공동취재단|연합뉴스TV|제공\s*사진|뉴스1|뉴시스|사진\s*=\s*(?!연합뉴스))/iu;

function developerCover(raw) {
  // Only the leading featured visual in the publisher's Atom summary. Never
  // collect inline illustrations, related posts, or images from full content.
  const tag = /<summary\s+type=["']html["']\s*>\s*<!\[CDATA\[\s*<img\s+([^<>]{1,4096})>/i.exec(raw)?.[1];
  if (!tag) return [];
  const attrs = Object.fromEntries([...tag.matchAll(/(?:^|\s)([\w-]+)=["']([^"']*)["']/g)].map(m=>[m[1],m[2]]));
  if (!attrs.class?.split(/\s+/).includes("webfeedsFeaturedVisual") ||
    !attrs.class.split(/\s+/).includes("wp-post-image")) return [];
  return [{ url:attrs.src, width:attrs.width, height:attrs.height, role:"main" }];
}

export function feedMedia(source, item) {
  if (source.id.startsWith("mit-")) return mitFeedMedia(source,item);
  const entries = source.id === "nvidia-developer" && item?.raw ? developerCover(item.raw) : item?.media;
  if (!Array.isArray(entries) || !entries.length) return [];
  const bbc = source.id === "bbc-business" || source.id === "bbc-world-rss";
  const review = reviewFor(source.id);
  const rule = feedRule(source.id);
  if (!bbc && !review && !rule) return [];
  const article = httpsUrl(item.link);
  if (!article || article.pathname === "/") return [];
  if (rule && (!rule.article.test(article.href) || outsideCredit.test(item.raw || "") || !source.attribution)) return [];
  if (bbc && !/^(?:www\.)?bbc\.(?:com|co\.uk)$/.test(article.hostname)) return [];
  if (review && !review.host.test(article.hostname)) return [];
  if (/<(?:media:|dc:|dcterms:|cc:)?(?:rights|copyright|license|restriction|price)\b/i.test(item.raw || "")) return [];
  const result = [];
  for (const entry of entries.slice(0, 24)) {
    const url = httpsUrl(entry?.url);
    if (!url || url.hash || (entry.origin && entry.origin !== "feed")) continue;
    if (bbc) {
      if (entry.role !== "thumbnail" || url.hostname !== "ichef.bbci.co.uk") continue;
    } else if (rule) {
      if (url.hostname !== rule.host || url.search || !rule.image(url,entry,article)
        || (entry.credit && entry.credit !== source.attribution)) continue;
    } else if (!review.host.test(url.hostname) || url.search) continue;
    result.push({
      // CMS and article-local files may be composites or supplied by third
      // parties. A matching article ID alone is insufficient to display them.
      ...(rule===yonhap && (!url.pathname.startsWith("/photo/yna/YH/") ||
        /(?:\[(?:영상|그래픽|숏폼|카드뉴스|포토툰|연합뉴스 이 시각 헤드라인)|제공\s*사진|자료\s*제공)/u.test(item.title || "")) &&
        {displayPolicy:"candidate"}),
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
  return { media: document.media.map(({ url, role, width, height, mime_type, attribution }) =>
    ({ url, role, width, height, mime_type, ...(document.source_id?.startsWith("mit-") && { attribution, credit:attribution }) })) };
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
