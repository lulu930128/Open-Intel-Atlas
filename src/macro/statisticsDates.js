import { dateOnly } from "./period.js";

// DC.Date changes when an old bulletin is edited. The visible posting date
// identifies the initial publication, even if the page metadata has moved.
export function statisticsDates(html) {
  const metadata = html.match(/name="DC\.Date"\s+content="([\d-]+)"/i)?.[1];
  const posted = html.match(/張貼日期\s*[：:]\s*(\d{2,3})-(\d{1,2})-(\d{1,2})\s*</);
  if (!posted && html.includes("張貼日期")) throw new TypeError("Invalid DGBAS posting date");
  const date = posted
    ? [Number(posted[1]) + 1911, posted[2].padStart(2, "0"), posted[3].padStart(2, "0")].join("-")
    : metadata;
  return { date: dateOnly(date), metadata, hasPostingDate: Boolean(posted) };
}
