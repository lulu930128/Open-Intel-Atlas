// Article URLs come only from the existing official RSS/listing adapters.
// Static image hosts are display targets only. They are never fetched here.
const restricted = /(?:禁止(?:使用|轉載)|不得(?:使用|轉載)|未經.{0,10}(?:同意|授權)|另行授權|須經.{0,12}同意|第三方|翻攝|圖(?:片|像)?(?:來源|提供|[／：:])|Getty Images|Reuters|Associated Press|版權所有|©|all rights reserved)/iu;

export function officialMedia(office) {
  const ey = office === "ey";
  const origin = ey ? "https://www.ey.gov.tw" : "https://www.mofa.gov.tw";
  const termsUrl = origin + (ey ? "/Page/2EADDBFEDDB6357E" : "/cp.aspx?n=D185845BD9EAD544");
  return {
    mediaPolicy: config => ({
      version: office + "-official-head-v1", rights_class: "licensed", display_authorization: "public_terms",
      default_display_policy: config.mediaUsageContext === "personal_noncommercial" ? "remote_embed" : "candidate",
      allowed_hosts: ey ? ["www.ey.gov.tw"] : ["www.mofa.gov.tw", "ws.mofa.gov.tw"],
      allowed_origins: ["official"], terms_url: termsUrl, reviewed_at: "2026-12-27T12:32:00.000Z",
      reason: "Government Open Data License 1.0. Credit the issuing office and link the original. Exclude marks, third-party and specially restricted works."
    }),
    mediaArticleRule: {
      origin, termsUrl, exclude: restricted,
      eligible: doc => !restricted.test([doc.title,doc.summary].join(" ")),
      ...(ey ? {
        path: /^\/Page\/9277F759E41CCD91\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
        imagePath: /^\/File\/[0-9A-F]{16}$/,
        matchesImage: image => !image.search && image.pathname !== "/File/11DD3C9FFB964124"
      } : {
        path: /^\/News_Content\.aspx$/, search: /^\?n=96&s=\d{4,10}$/,
        imageOrigin: "https://ws.mofa.gov.tw",
        imagePath: /^\/001\/Upload\/402\/relpic\/74\/\d+\/[0-9a-f-]{36}\.(?:jpe?g|png)$/i,
        matchesImage: (image, article) => image.hostname === "ws.mofa.gov.tw"
          && image.pathname.split("/")[6] === article.searchParams.get("s")
          && (!image.search || /^\?t=\d{1,20}$/.test(image.search))
      })
    }
  };
}
