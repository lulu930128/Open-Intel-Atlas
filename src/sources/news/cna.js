import { readTag } from "../../atlasParsers.js";

// CNA permits the RSS lead in a personal, non-commercial reader, including
// its original dateline. Never fall back to a feed body, shorten or translate it.
export function cnaLead(item) {
  const url = URL.parse(item.link);
  if (!url || url.origin !== "https://www.cna.com.tw" || !url.pathname.startsWith("/news/")
      || url.username || url.password) return null;
  const lead = readTag(item.raw, "description");
  return lead === item.description && lead.length <= 420 && /^（中央社[^）]{1,80}）.+$/u.test(lead)
    && !/[<>\u0000-\u001f\u007f]/.test(lead) ? lead : null;
}

export function cnaFinanceLead(item) {
  // Preserve the market feed's title-only document, classification and OMI contract.
  const text = cnaLead(item);
  return text ? { verbatim_lead: true, verbatim_lead_text: text } : {};
}
