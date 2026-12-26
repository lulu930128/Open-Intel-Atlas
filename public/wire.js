import { companyStockUrl } from "./newsroomQueryModel.js";
const byId = id => document.getElementById(id);
const reports = byId("reports"), more = byId("more"), keyword = byId("keyword");
const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "short" });
const seen = new Set();
const headlines = new Map();
const savedKey = "atlas.wire.following.v1";
let section = "all", query = "", cursor, lastDate, current, following = [];
try {
  const value = JSON.parse(localStorage.getItem(savedKey));
  if (Array.isArray(value)) following = value.filter(term => typeof term === "string" && term.length <= 60);
} catch { /* Browser storage is optional. */ }

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function append(item) {
  const url = URL.parse(item.canonical_url);
  if (!url || !["https:", "http:"].includes(url.protocol) || seen.has(item.id)) return;
  const stamp = item.published_at || item.observed_at || item.fetched_at;
  const [date, clock] = formatter.format(new Date(stamp)).split(" ");
  const article = document.createElement("article"), body = document.createElement("div");
  const time = element("time", clock);
  time.dateTime = stamp;
  if (!item.published_at) time.append(element("small", "觀測"));
  const link = element("a", item.title);
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  body.append(link);
  if (item.source_id.startsWith("cna-") && item.summary) body.append(element("p", item.summary));
  for (const company of item.companies || []) {
    const href = companyStockUrl(company);
    if (!href) continue;
    const stock = element("a", company.securities[0].ticker + " " + company.canonical_name);
    stock.className = "wire-stock";
    stock.href = href;
    body.append(stock);
  }
  const credit = element("small", item.source_name);
  if (item.source_class === "news_aggregator") credit.append(element("small", "轉載線索，原始媒體未核實"));
  if (item.author) credit.append(element("small", item.author));
  article.append(time, body, credit);
  // Group only identical same-day headlines for reading. Keep each document,
  // credit, timestamp, original link and company evidence independently usable.
  const key = date + "/" + item.title.normalize("NFKC").replace(/\s+/gu, "");
  const group = headlines.get(key);
  if (group) {
    if (!group.details) {
      group.details = document.createElement("details");
      group.details.append(document.createElement("summary"));
      group.row.after(group.details);
    }
    group.details.append(article);
    group.details.firstElementChild.textContent = "另有 " + (group.details.childElementCount - 1) + " 篇同標題報導";
  } else {
    if (date !== lastDate) {
      reports.append(element("h2", date.replaceAll("-", " / ")));
      lastDate = date;
    }
    reports.append(article);
    headlines.set(key, { row: article });
  }
  seen.add(item.id);
}

async function load(extend = false) {
  current?.abort();
  const request = current = new AbortController();
  const params = new URLSearchParams({ stream: section, limit: "40" });
  if (query) params.set("q", query);
  if (extend && cursor) params.set("cursor", cursor);
  if (!extend) {
    reports.replaceChildren();
    seen.clear();
    headlines.clear();
    cursor = lastDate = null;
    more.hidden = true;
    byId("refresh").textContent = "重新整理";
  }
  more.disabled = true;
  byId("status").textContent = "讀取中…";
  try {
    const response = await fetch("/api/v1/documents?" + params, { signal: request.signal });
    if (!response.ok) throw new Error();
    const page = await response.json();
    if (request !== current) return;
    page.data.forEach(append);
    cursor = page.pagination.next_cursor;
    more.hidden = !cursor;
    const label = query ? "「" + query + "」" : "";
    const count = seen.size === headlines.size ? seen.size + " 篇" : headlines.size + " 則標題，共 " + seen.size + " 篇";
    byId("status").textContent = label + (seen.size ? "已載入 " + count + "，台北時間" : "目前沒有符合的新聞");
  } catch {
    if (request === current) byId("status").textContent = "暫時無法讀取新聞，請再試一次。";
  } finally {
    if (request === current) more.disabled = false;
  }
}

function search(term) {
  keyword.value = query = term.trim();
  load();
}

function drawFollowing(save = false) {
  const list = byId("following");
  list.hidden = !following.length;
  list.replaceChildren("我的追蹤");
  for (const term of following) {
    const entry = document.createElement("span");
    const select = element("button", term), remove = element("button", "×");
    select.onclick = () => search(term);
    remove.setAttribute("aria-label", "取消追蹤" + term);
    remove.onclick = () => {
      following = following.filter(value => value !== term);
      drawFollowing(true);
    };
    entry.append(select, remove);
    list.append(entry);
  }
  if (save) {
    try { localStorage.setItem(savedKey, JSON.stringify(following)); }
    catch { list.append("瀏覽器無法儲存，僅本頁有效。"); }
  }
}

byId("follow").onclick = () => {
  const term = keyword.value.trim();
  if (!term) return keyword.focus();
  following = [term, ...following.filter(value => value !== term)];
  drawFollowing(true);
  search(term);
};
keyword.form.onsubmit = event => { event.preventDefault(); search(keyword.value); };
keyword.oninput = () => { if (!keyword.value && query) search(""); };
const sections = byId("sections").querySelectorAll("button");
for (const button of sections) button.onclick = () => {
  section = button.value;
  for (const other of sections) other.setAttribute("aria-pressed", String(other === button));
  load();
};
more.onclick = () => load(true);
byId("refresh").onclick = () => load();
// Check for newer stored headlines without moving the reader's scroll position.
setInterval(async () => {
  if (document.hidden || more.disabled || !seen.size || query) return;
  const page = current;
  try {
    const response = await fetch("/api/v1/documents?limit=1&stream=" + section, { signal: page.signal });
    if (!response.ok) return;
    const newest = (await response.json()).data[0];
    if (current === page && newest && !seen.has(newest.id)) byId("refresh").textContent = "有新報導，點此更新";
  } catch { /* Keep the current page and its manual refresh control. */ }
}, 60000);
drawFollowing();
load();
