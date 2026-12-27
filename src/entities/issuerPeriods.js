// ct_listing records knowledge time separately from [valid_from, valid_to).
// A missing boundary is not an attestation that a delisted issuer stayed listed.
export const taipeiDay=iso=>new Date(Date.parse(iso)+28800000).toISOString().slice(0,10);
export const midnight=day=>new Date(day+"T00:00:00+08:00").toISOString();
const bound=value=>value?.length===10?midnight(value):new Date(value).toISOString();

export function issuerPeriods(db) {
  const byCode=db.prepare(`SELECT l.* FROM ct_listing l WHERE exchange=? AND symbol=? AND
    seq=(SELECT max(seq) FROM ct_listing WHERE company_id=l.company_id AND security_id=l.security_id)`);
  const cache=new Map();
  return ({source_id,company_id,symbol,start_at,end_at})=>{
    const exchange=source_id==="twse-material-info"?"TWSE":"TPEX";
    const key=exchange+"|"+symbol;
    if(!cache.has(key)) cache.set(key,byCode.all(exchange,symbol));
    if(cache.get(key).some(r=>[r.valid_from,r.valid_to].some(v=>v!=null&&!Number.isFinite(Date.parse(v))))) return null;
    const rows=cache.get(key).filter(r=>(!r.valid_from||bound(r.valid_from)<=end_at) &&
      (!r.valid_to||bound(r.valid_to)>start_at));
    const [r]=rows;
    if(rows.length!==1 || r.company_id!==company_id || (!r.active&&!r.valid_to) ||
        (r.valid_from&&bound(r.valid_from)>start_at) || (r.valid_to&&bound(r.valid_to)<=end_at)) return null;
    return r;
  };
}
