import { createSourceResult } from "../../atlasContracts.js";

const url = "https://www.sec.gov/files/company_tickers_exchange.json";
const exchanges = new Set(["NASDAQ", "NYSE"]);
export const secCompanyMaster = {
  id:"sec-company-tickers",name:"SEC company tickers and exchanges",providerType:"json_api",sourceClass:"official_api",
  authorityClass:"official",documentType:"market_observation",domains:["finance"],languages:["en"],countries:["US"],
  homepage:"https://www.sec.gov/",docsUrl:url,attribution:"U.S. Securities and Exchange Commission",
  requiredConfig:["secUserAgent"],cadenceMs:86400000,timeoutMs:15000,catchupMode:"provider_history",
  coverage:{capabilities:["company.master"],markets:[...exchanges],guarantee:"best_effort",recoverability:"provider_history"},
  policyNote:"SEC ticker mappings identify registrants and listings. The exchange does not establish issuer domicile.",
  async run({source,http,config,now}) {
    const startedAt=now();
    if (!/@/.test(config.providers.secUserAgent || "")) throw new Error("SEC_USER_AGENT must include a contact email address");
    const response=await http.getJson(url,{userAgent:config.providers.secUserAgent,timeoutMs:source.timeoutMs,retries:0,
      archiveCompleteArtifact:true, conditional:"successful_only"});
    const finishedAt=now();
    if (response.status===304) return createSourceResult({source,startedAt,finishedAt,fetches:response,
      counts:{upstream_item_count:null},completeness:{status:"unknown"},warnings:["not_modified_reuses_prior_master"]});
    const {fields,data}=response.data || {};
    if (!Array.isArray(fields) || !Array.isArray(data) || !data.length ||
        !["cik","name","ticker","exchange"].every(field=>fields.includes(field))) throw new Error("SEC ticker master schema unavailable");
    const items=[];
    const seen = new Map();
    let skipped=0,failed=0;
    for (const row of data) {
      if (!Array.isArray(row) || row.length!==fields.length) { failed++; continue; }
      const {cik,name,ticker,exchange}=Object.fromEntries(fields.map((field,i)=>[field,row[i]]));
      const market=String(exchange || "").toUpperCase();
      if (!exchanges.has(market)) { skipped++; continue; }
      if (!/^\d{1,10}$/.test(String(cik)) || Number(cik) === 0 || typeof name !== "string" || !name.trim()
          || typeof ticker !== "string" || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(ticker)) { failed++; continue; }
      const id=String(cik).padStart(10,"0"), company="company:sec:"+id, security="security:"+market.toLowerCase().replaceAll(" ","-")+":"+ticker;
      if (seen.has(security)) {
        if (seen.get(security) !== id) throw new TypeError("Conflicting SEC issuer for " + market + ":" + ticker);
        skipped++;
        continue;
      }
      seen.set(security, id);
      items.push({key:market+":"+ticker,entities:[
        {id:company,entity_type:"company",canonical_name:name,master_authority:"official",identifiers:[{namespace:"cik",authority:"SEC",scope:"US",value:id}]},
        {id:security,entity_type:"security",canonical_name:name+" "+ticker,master_authority:"official",
          identifiers:[{namespace:"ticker",scope:market,authority:market,value:ticker}],metadata:{exchange:market,ticker,issuer_entity_id:company}}
      ],relations:[{from_entity_id:company,to_entity_id:security,relation_type:"listed_as",confidence:1,method:"official_master"}]});
    }
    if (!items.length) throw new Error("SEC returned no supported listing mappings");
    return createSourceResult({source,startedAt,finishedAt,fetches:response,masterItems:items,
      counts:{upstream_item_count:data.length,processed_item_count:items.length,intentionally_skipped_count:skipped,failed_count:failed},
      completeness:{status:failed?"partial":"complete",snapshot_complete:false},warnings:["sec_published_mapping_not_exhaustive"]});
  }
};
