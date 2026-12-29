import { cleanText } from "./core/utils.js";

export function parseFeedItems(xml) {
  const text = String(xml || "");
  const itemBlocks = [...text.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((match) => match[1]);
  const entryBlocks = [...text.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((match) => match[1]);
  const blocks = itemBlocks.length > 0 ? itemBlocks : entryBlocks;

  return blocks.map((block) => {
    // Keep alternate article links separate from Atom enclosures and self links.
    const fields = block.replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/gi, (token,index) =>
      token.startsWith("<![CDATA[") && /<media:credit\b[^>]*>\s*$/i.test(block.slice(Math.max(index-400,0),index))
        ? token.slice(9,-3).replaceAll("<","&lt;") : "")
      .replace(/<(description|summary|content:encoded|content)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
    const atomLink = [...fields.matchAll(/<link\s+([^<>]{1,4096})>/gi)]
      .map(match => parseAttributes(match[1]))
      .find(a => a.href && (!a.rel || /^alternate$/i.test(a.rel)) && (!a.type || /^text\/html\b/i.test(a.type)))?.href;
    const categories = [...block.matchAll(/<category\b[^>]*(?:term=["']([^"']+)["']|>([\s\S]*?)<\/category>)/gi)]
      .map((match) => cleanText(match[1] || match[2], 200))
      .filter(Boolean);
    const authors = [...block.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/gi)]
      .map((match) => cleanText(readTag(match[1], "name") || match[1], 200))
      .filter(Boolean);
    const link = cleanText((!itemBlocks.length && atomLink) || readTag(block, "link") || atomLink, 2000);
    const media = parseFeedMedia(fields, link);

    return {
      id: readTag(block, "guid") || readTag(block, "id") || readTag(block, "dc:identifier") || null,
      title: cleanText(readTag(block, "title"), 1000),
      description: cleanText(readTag(block, "description") || readTag(block, "summary") || readTag(block, "content"), 5000),
      link,
      publishedAt: readTag(block, "pubDate") || readTag(block, "published") || readTag(block, "updated") || readTag(block, "dc:date") || null,
      author: authors.join(", ") || cleanText(readTag(block, "dc:creator") || readTag(block, "author"), 300),
      categories,
      media,
      raw: block
    };
  });
}

function parseFeedMedia(fields, article) {
  const candidates = [];
  // Bound a credit to its enclosing media:content. A self-closing element
  // or a later sibling may never borrow another photographer's name.
  for (const match of fields.matchAll(/<(media:content|media:thumbnail|enclosure|link)\s+([^<>]{1,4096})>/gi)) {
    const tag = match[1].toLowerCase();
    const attributes = parseAttributes(match[2]);
    if (tag === "link") {
      if (!/^enclosure$/i.test(attributes.rel)) continue;
      attributes.url = attributes.href;
    }
    const mimeType = attributes.type || null;
    if (mimeType && !/^image\//i.test(mimeType)) continue;
    if (attributes.medium && !/^image$/i.test(attributes.medium)) continue;
    if (!attributes.url || attributes.url.length > 2048) continue;
    if ((tag === "enclosure" || tag === "link") && !mimeType && !/\.(?:jpe?g|png|webp|avif|gif)(?:[?#]|$)/i.test(attributes.url)) continue;
    let url, credit;
    try {
      const raw = cleanText(attributes.url, 2048);
      if (!raw || /[\x00-\x1f\\]/.test(raw)) continue;
      const image = URL.parse(raw, article || undefined);
      if (!image || image.protocol !== "https:" || image.username || image.password || image.port || image.hash) continue;
      url = image.href;
      if (tag === "media:content" && !/\/\s*$/.test(match[2])) {
        const tail = fields.slice(match.index + match[0].length, match.index + match[0].length + 8192);
        const end = tail.search(/<\/?media:content\b/i);
        if (end >= 0 && tail[end+1] === "/") {
          const group = tail.slice(0,end);
          const value = readTag(group,"media:credit");
          if (value.length > 300 || (group.match(/<media:credit\b/gi) || []).length > 1) continue;
          if (value) credit = cleanText(value, 300);
        }
      }
    }
    catch { continue; } // Invalid character references must not reject the news item.
    candidates.push({
      url,
      origin: "feed",
      role: tag === "media:thumbnail" ? "thumbnail" : "main",
      mimeType,
      ...(credit && {credit}),
      width: attributes.width || null,
      height: attributes.height || null
    });
    if (candidates.length === 24) break;
  }
  return candidates.filter((candidate, index) => candidates.findIndex((item) => item.url === candidate.url) === index);
}

function parseAttributes(value) {
  const attributes = Object.create(null);
  for (const match of String(value || "").matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) {
    if (Object.hasOwn(attributes, match[1].toLowerCase())) return Object.create(null);
    attributes[match[1].toLowerCase()] = match[3];
  }
  return attributes;
}

export function readTag(xml, tag) {
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(xml || "").match(new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i"));
  return match ? match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1").trim() : "";
}

export function parseGdeltTimestamp(value) {
  const text = String(value || "").replace(/\D/g, "");
  if (text.length < 8) {
    return null;
  }

  const year = text.slice(0, 4);
  const month = text.slice(4, 6);
  const day = text.slice(6, 8);
  const hour = text.slice(8, 10) || "00";
  const minute = text.slice(10, 12) || "00";
  const second = text.slice(12, 14) || "00";
  const timestamp = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function walkObjects(value, predicate, results = [], seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) {
    return results;
  }
  seen.add(value);

  if (!Array.isArray(value) && predicate(value)) {
    results.push(value);
  }

  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    walkObjects(child, predicate, results, seen);
  }

  return results;
}
