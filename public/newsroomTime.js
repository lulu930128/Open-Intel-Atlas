// Presentation only: never substitutes timestamps, changes ordering or grades freshness.
const escape = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function newsTime(value, label, { eventDate = false, now = Date.now() } = {}) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return `<span>${escape(label)}時間未提供</span>`;
  const text = new Intl.DateTimeFormat("zh-TW", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hour12: false, timeZoneName: "short"
  }).format(date);
  const future = date.getTime() > now;
  const note = future ? (eventDate ? "未來事件日期；不代表已發生" : "來源時間在未來，待核對") : "";
  return `<time datetime="${escape(value)}">${escape(label)} ${escape(text)}</time>${note ? `<span class="date-warning">${note}</span>` : ""}`;
}

export function eventTimeMarkup(event, options) {
  return `<div class="news-time">${newsTime(event.last_updated_at, "更新", options)}${event.occurred_at ? newsTime(event.occurred_at, "事件", { ...options, eventDate: true }) : ""}</div>`;
}
