import { parseJson } from "../core/utils.js";
import { isPublicHostname, normalizeDocumentMedia, normalizeSourceMediaPolicy } from "./media.js";

// Only source definitions can opt into article metadata. Feed rights alone never
// authorize requests to article pages. No URL from the head becomes a request.
function reviewedArticle(source, document) {
  const rule = source.mediaArticleRule;
  if (!rule || source.enabled === false || !document.id || document.source_id !== source.id || document.media?.length) return null;
  const policy = normalizeSourceMediaPolicy(source.mediaPolicy);
  const origin = source.authorityClass === "official" ? "official" : "publisher";
  const url = URL.parse(document.canonical_url);
  const imageHost = URL.parse(rule.imageOrigin || rule.origin);
  if (policy.default_display_policy !== "remote_embed" || policy.terms_url !== rule.termsUrl
    || (policy.allowed_origins && !policy.allowed_origins.includes(origin))
    || !url || url.protocol !== "https:" || !isPublicHostname(url.hostname) || /(?:^|\.)ltn\.com\.tw\.?$/i.test(url.hostname)
    || url.port || url.username || url.password || url.hash
    || (rule.search ? rule.search.exec(url.search)?.[0] !== url.search : url.search)
    || url.origin !== rule.origin || url.origin !== URL.parse(source.homepage)?.origin
    || !policy.allowed_hosts.includes(imageHost?.hostname) || imageHost.protocol !== "https:"
    || rule.path.exec(url.pathname)?.[0] !== url.pathname
    || !rule.eligible({ ...document, raw_metadata: document.raw_metadata ?? parseJson(document.raw_metadata_json, {}) })) return null;
  return { url, origin, rule };
}

function sameArticle(value, url) {
  if (/^https%3a/i.test(value)) value = decodeURIComponent(value);
  const canonical = URL.parse(value, url);
  if (canonical?.origin !== url.origin || canonical.username || canonical.password || canonical.hash) return false;
  if (canonical.pathname !== url.pathname && !(url.origin === "https://www.mol.gov.tw"
    && /^\/1607\/1632\/1633\/\d{4,9}\/?$/.test(url.pathname)
    && canonical.pathname.replace(/\/$/, "") === url.pathname.replace(/\/$/, ""))) return false;
  // The ministry's encoded sharing URL adds this flag to the article's exact n + s.
  return canonical.search === url.search || (url.origin === "https://www.mofa.gov.tw"
    && canonical.search === url.search + "&Create=1");
}

function approvedImage(value, {url, origin, rule}) {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x1f\\]/.test(value)) return null;
  const image = URL.parse(value, url);
  return image?.origin === (rule.imageOrigin || url.origin) && !image.username && !image.password && !image.hash
    && rule.imagePath.test(image.pathname) && (rule.matchesImage ? rule.matchesImage(image, url) : !image.search)
    ? { url:image.href, origin, role:"main" } : null;
}

// Treat a JSON-LD graph as separate works. Only a named, matching article can
// provide an image. Never chase references, publisher logos or related links.
function articleImages(json, article) {
  const data = parseJson(json, null);
  const works = Array.isArray(data) ? data : Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
  const images = [];
  for (const work of works.slice(0, 32)) {
    if (!["NewsArticle","Article","BlogPosting"].includes(work?.["@type"])) continue;
    const page = work.mainEntityOfPage;
    const ids = [work.url, typeof page === "string" ? page : page?.["@id"]].filter(Boolean);
    if (!ids.length || !ids.every(id => typeof id === "string" && sameArticle(id, article.url))) continue;
    if (work.license || work.copyrightHolder || work.creditText) continue;
    const entries = Array.isArray(work.image) ? work.image : [work.image];
    for (const item of entries.slice(0, 8)) {
      const plain = typeof item === "string";
      if (!plain && (item?.["@type"] !== "ImageObject" || item.license || item.copyrightHolder ||
        item.creditText || item.creator || item.author || item.acquireLicensePage || item.copyrightNotice)) continue;
      const image = approvedImage(plain ? item : item.contentUrl || item.url, article);
      if (image) images.push(plain ? image : {...image, width:item.width, height:item.height});
    }
  }
  return images;
}

function headImages(html, article) {
  const { url, rule } = article;
  if (rule.exclude?.test(html)) return [];
  const structured = [];
  const head = html.split(/<\/head\b|<body\b/i, 1)[0]
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, block => {
      const json = /^<script\b[^<>]*?\stype\s*=\s*["']application\/ld\+json["'][^<>]*>([\s\S]+)<\/script\s*>$/i.exec(block)?.[1];
      if (json && structured.length < 8) structured.push(json);
      return "";
    });
  const images = [];
  let og, twitter, ogUrl = false;
  for (const [tag, type] of head.matchAll(/<(meta|link)\s+[^<>]{1,4096}>/gi)) {
    const attrs = Object.create(null);
    for (const [, key, a, b, c] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[key.toLowerCase()] = (a ?? b ?? c).replace(/&(?:amp|#38|#x26);/gi, "&").trim();
    }
    const link = type.toLowerCase() === "link";
    const name = (link ? attrs.rel : attrs.property || attrs.name || attrs.itemprop)?.toLowerCase();
    const value = link ? attrs.href : attrs.content;
    if (!value) continue;
    if (name === "canonical" || name === "og:url") {
      if (!sameArticle(value, url)) return [];
      if (name === "og:url") ogUrl = true;
      continue;
    }
    const field = /^(og|twitter):image:(width|height|type|alt)$/.exec(name);
    if (field) {
      const current = field[1] === "og" ? og : twitter;
      if (url.origin === "https://www.mol.gov.tw" && /^(width|height)$/.test(field[2]) && /^\d+%$/.test(value)) continue;
      if (current) current[({ type:"mimeType", alt:"altText" })[field[2]] || field[2]] = value;
      continue;
    }
    if (!/^(?:og:image(?::(?:url|secure_url))?|twitter:image(?::src)?|image_src|image|primaryimageofpage)$/.test(name)) continue;
    const candidate = approvedImage(value, article);
    if (name.startsWith("og:")) og = candidate;
    if (name.startsWith("twitter:")) twitter = candidate;
    if (candidate && images.length < 24) images.push(candidate);
  }
  if (rule.requireIdentity && !ogUrl) return [];
  if (!images.length) for (const json of structured) images.push(...articleImages(json, article));
  return images;
}

function failure(status, retryAfterAt, code) {
  const retryable = !status || status === 408 || status === 429 || status >= 500;
  const deadline=Number.isFinite(Date.parse(retryAfterAt)) ? retryAfterAt : null;
  const timeout=["ETIMEDOUT","ABORT_ERR","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT"].includes(code);
  // Only low-cardinality transport information crosses the persistence boundary.
  // A response-wide deadline is authoritative even for a non-retryable item.
  const reason=Number.isInteger(status) && status>=100 && status<=599
    ? "article_http_"+status : timeout ? "article_timeout" : code ? "article_transport" : "article_transient";
  return {media:[],reason:reason+(deadline?"_retry_after":""),retryable,
    httpStatus:status||null, sourceWide:status===429 || status===503 || !!deadline, retryAfterAt:deadline};
}

export async function recoverArticleMedia({ source, document, http, now }) {
  let article;
  try { article = reviewedArticle(source, document); } catch { /* malformed or unreviewed */ }
  if (!article) return { media:[], reason:"article_not_authorized", retryable:false };

  let result;
  try {
    result = await http.getText(article.url.href, {
      accept:"text/html", articleHead:true, timeoutMs:source.timeoutMs || 3500, retries:0, redirect:"error"
    });
  } catch (error) {
    return failure(error?.status, error?.retryAfterAt, error?.code);
  }
  if (result?.status !== 200) return failure(result?.status, result?.retryAfterAt);
  if (!/^text\/html(?:\s*;|$)/i.test(result.contentType) || typeof result.data !== "string") return failure(200);
  try {
    const candidates = headImages(result.data.slice(0, 65536), article);
    const media = normalizeDocumentMedia(source, candidates.slice(0, 8), document.id, typeof now === "function" ? now() : now)
      .filter(item => item.display_policy === "remote_embed");
    const first=candidates.find(c=>media.some(m=>m.url===c.url));
    if (first) for (const item of media) item.is_representative=item.url===first.url;
    return { media, reason:media.length ? "article_metadata" : "article_no_image", retryable:false };
  } catch {
    return { media:[], reason:"article_invalid_metadata", retryable:false };
  }
}
