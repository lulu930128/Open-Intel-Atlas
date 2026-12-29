// Personal reader only. Never infer a licence from the host alone.
const terms = "https://news.mit.edu/terms-of-use";
const personal = config => config.mediaUsageContext === "personal_noncommercial" && config.contentUsageContext === "personal_noncommercial" ? "remote_embed" : "candidate";
const reviewed = { rights_class:"licensed", display_authorization:"public_terms", reviewed_at:"2026-12-29T05:22:00Z" };

export const mitMediaPolicy = config => ({
  ...reviewed, version:"mit-rss-credit-v1", default_display_policy:personal(config),
  allowed_hosts:["news.mit.edu"], allowed_origins:["feed"], terms_url:terms,
  reason:"MIT News CC BY-NC-ND. Original feed rendition, preserve the credit line and article link. No external credits."
});

export function mitFeedMedia(source,item) {
  const article=URL.parse(item.link);
  if (!source.id.startsWith("mit-") || /<(?:media:|dc:|cc:)?(?:rights|copyright|license|restriction)\b/i.test(item.raw || "") || article?.origin!=="https://news.mit.edu" ||
      article.username || article.password || article.search || article.hash ||
      !/^\/\d{4}\/[a-z0-9-]+$/i.test(article.pathname) ||
      /(?:©|all rights reserved|no reproduction|courtesy of|licensed from)/i.test(item.raw?.match(/<media:content\b[\s\S]*?<\/media:content>/gi)?.join(" "))) return [];
  const accepted=[];
  for (const entry of item.media || []) {
    const url=URL.parse(entry.url);
    const credit=entry.credit || entry.attribution;
    if (url?.origin!==article.origin || url.username || url.password || url.hash ||
        !/^\/sites\/default\/files\/styles\/news_article__cover_image__original\/public\/images\/\d{6}\/[\w.-]+\.(?:jpe?g|png)$/i.test(url.pathname) ||
        !/^\?itok=[\w-]{6,20}$/.test(url.search) || entry.role!=="main" ||
        !/^(?:image\/jpeg|image\/png)$/.test(entry.mimeType || entry.mime_type) ||
        typeof credit!=="string" || !/^(?:(?:Photo|Image|Illustration|Graphic|Credit|Image credit):\s*)?(?:MIT(?: News)?|[\p{L} .'-]{2,64}, MIT(?: News)?)(?: · MIT News · CC BY-NC-ND)?$/iu.test(credit) ||
        /Getty|Reuters|Alamy|Shutterstock|Adobe Stock|Associated Press|Courtesy|iStock/i.test(credit)) continue;
    accepted.push({url:url.href,origin:"feed",role:"main",width:entry.width,height:entry.height,
      mimeType:entry.mimeType || entry.mime_type,
      attribution:credit.replace(/ · MIT News · CC BY-NC-ND$/,"")+" · MIT News · CC BY-NC-ND"});
  }
  return accepted;
}

const mol="https://www.mol.gov.tw";
const molTerms=mol+"/2578/2584/3276";
const exclude=/禁止(?:使用|轉載)|不得(?:使用|轉載)|另行授權|須經.{0,10}同意|第三方|翻攝|圖(?:片|像)?(?:來源|提供|[／：:])|Getty Images|Reuters|Associated Press|©|all rights reserved/iu;
export const ministryMedia = {
  mediaPolicy:()=>({...reviewed, version:"mol-same-origin-v2",default_display_policy:"candidate",
    allowed_hosts:["www.mol.gov.tw"], allowed_origins:["official"], terms_url:molTerms,
    reason:"勞動部政府資料開放授權條款第1版。註明出處與原文，排除標誌、第三方及另有聲明素材。圖片限同源，僅保留線索。"}),
  mediaArticleRule:{
    origin:mol, termsUrl:molTerms, requireIdentity:true, exclude, path:/^\/1607\/1632\/1633\/\d{4,9}\/?$/,
    imagePath:/^\/media\/[a-z0-9]{8}\/[^/]+\.(?:jpe?g|png)$/i,
    matchesImage:image=>!image.search && !image.hash && /^(?:附圖|照片)/.test(decodeURIComponent(image.pathname.split("/").at(-1)))
      && !/提供|授權|翻攝|來源|官網|示意|[\/\\]/.test(decodeURIComponent(image.pathname.split("/").at(-1))),
    eligible:doc=>!exclude.test([doc.title,doc.summary].join(" "))
  }
};
