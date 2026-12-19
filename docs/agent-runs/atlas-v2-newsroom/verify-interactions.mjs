// Run from the repository root. Optional argument: file URL of an existing Playwright module.
import { createVerificationDirectory } from "../../../scripts/lib/verification-output.mjs";
const dir = createVerificationDirectory("atlas-v2-interactions");
for (const key of ["TMPDIR", "TEMP", "TMP"]) process.env[key] = dir;
console.log("Verification output", dir);
const { chromium } = await import(process.argv.slice(2).find(arg => !arg.startsWith("--")) || "playwright");
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
const browser = await chromium.launch({headless:true});
const page = await browser.newPage();
page.setDefaultTimeout(15000);
const results=[], errors=[], failures=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('response',r=>{if(r.url().includes('/api/') && r.status()>=400) failures.push({url:r.url(),status:r.status()});});
const home = async () => {await page.goto('http://127.0.0.1:8790/',{waitUntil:'networkidle'}); await page.waitForSelector('#lead-story[aria-busy="false"]');};
async function dialogCheck(selector) {
 const geometry=await page.locator(selector).evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right}));
 assert.ok(geometry.scroll<=geometry.width+1,`${selector} content overflows`);
 assert.ok(geometry.left>=0 && geometry.right<=await page.evaluate(()=>innerWidth),`${selector} offscreen`);
 for(let i=0;i<8;i++){await page.keyboard.press('Tab'); assert.ok(await page.evaluate(s=>document.activeElement===document.body || document.querySelector(s).contains(document.activeElement),selector),'background received focus');}
 // Chromium may cycle to browser chrome (activeElement=body); the document behind a modal must remain inert.
 assert.equal(await page.evaluate(()=>{const link=document.querySelector('nav a');link.focus();return document.activeElement===link;}),false);
 await page.keyboard.press('Escape'); assert.equal(await page.locator(selector).getAttribute('open'),null);
}
try {
for(const width of [1440,390]) {
 await page.setViewportSize({width,height:900}); await home();
 assert.equal(await page.locator('[data-atlas-ui="v2"]').count(),1);
 assert.equal(await page.locator('main .field-notes,main .signal-ribbon,main .method-strip').count(),0);
 assert.deepEqual(await page.evaluate(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id); return ids.filter((id,i)=>ids.indexOf(id)!==i);}),[]);
 await page.locator('nav [data-open-status]').click(); await page.waitForSelector('#status-dialog[open]');
 assert.ok((await page.locator('#status-content').innerText()).includes('已知來源缺口'));
 await page.screenshot({path:`${dir}/status-${width}.png`}); await dialogCheck('#status-dialog');
 await page.keyboard.press('/'); await page.waitForSelector('#search-dialog[open]');
 await page.waitForFunction(()=>document.querySelector('#newsroom-search-input')===document.activeElement);
 await page.locator('#newsroom-search-input').fill('2330'); await page.locator('#search-form button').click();
 await page.waitForFunction(()=>document.querySelector('#search-results').textContent.includes('2330') && !document.querySelector('#search-results').textContent.includes('搜尋中'));
 assert.ok(await page.locator('#search-results a[href*="stocks.html"]').count());
 await page.screenshot({path:`${dir}/search-${width}.png`}); await dialogCheck('#search-dialog');
 await page.locator('#latest-stories [data-detail-id]').first().click();
 await page.waitForSelector('#detail-dialog .evidence-record a');
 await page.screenshot({path:`${dir}/story-detail-${width}.png`}); await dialogCheck('#detail-dialog');
 for(const region of ['east_asia','taiwan_focus','japan_focus','global']) {
   await page.locator(`label:has(input[value="${region}"])`).click();
   await page.waitForSelector('#lead-story[aria-busy="false"]');
   const checked=await page.locator(`input[value="${region}"]`).isChecked(); assert.equal(checked,true);
   const url=new URL(page.url()); assert.equal(url.searchParams.get('presentation')||'global',region);
   const domainHref=await page.locator('a[data-domain-nav="finance"]').getAttribute('href');
   assert.equal(new URL(domainHref,'http://atlas.test').searchParams.get('presentation')||'global',region);
 }
 console.log(`Home interactions passed at ${width}px`);
 results.push({width,home:'PASS',search:'PASS',evidence:'PASS',status:'PASS',regions:4,keyboardModal:'PASS'});
 for (const [panel,selector] of [['data','#status-dialog'],['search','#search-dialog']]) {
   await page.goto(`http://127.0.0.1:8790/?panel=${panel}`,{waitUntil:'networkidle'});
   await page.waitForSelector(`${selector}[open]`);
   await dialogCheck(selector);
 }
 results.push({width,crossPagePanelLinks:'PASS'});
 if (process.argv.includes('--home-only')) continue;
 await page.goto('http://127.0.0.1:8790/domain.html?domain=finance',{waitUntil:'networkidle'});
 await page.waitForSelector('#domain-mast[aria-busy="false"]');
 assert.equal(await page.locator('#company-news-section').isVisible(),true);
 assert.equal(await page.locator('#company-disclosures-section').isVisible(),true);
 await page.locator('nav [data-open-domain-status]').click(); await page.waitForSelector('#domain-status-dialog[open]');
 await dialogCheck('#domain-status-dialog');
 await page.locator('#domain-lead [data-detail-id]').click(); await page.waitForSelector('#detail-dialog .evidence-record a'); await dialogCheck('#detail-dialog');
 const count=await page.locator('#domain-events .domain-event-row').count();
 if(await page.locator('#domain-load-more').isVisible()) { await page.locator('#domain-load-more').click(); await page.waitForFunction(n=>document.querySelectorAll('#domain-events .domain-event-row').length>n,count); }
 await page.locator('#domain-region-links a').filter({hasText:'日本'}).click(); await page.waitForSelector('#domain-mast[aria-busy="false"]');
 assert.ok((await page.locator('#company-disclosures-list').innerText()).includes('尚未支援日本市場'));
 console.log(`Domain interactions passed at ${width}px`);
 results.push({width,domain:'PASS',companyLanes:'PASS',domainStatus:'PASS',pagination:'PASS',japanMarketBoundary:'PASS'});
 await page.goto('http://127.0.0.1:8790/stocks.html',{waitUntil:'networkidle'});
 await page.locator('[data-stock-view="news"]').click(); await page.waitForSelector('[role="tabpanel"]:not([hidden]) .company-news-card');
 await page.locator('[data-stock-view="directory"]').click();
 await page.waitForSelector('#company-directory .directory-row');
 await page.locator('#company-directory a').first().click();
 await page.waitForSelector('#dossier:not([hidden])');
 await page.locator('#tab-evidence').click(); assert.equal(await page.locator('#panel-evidence').isVisible(),true);
 await page.locator('#tab-company').click(); assert.equal(await page.locator('#panel-company').isVisible(),true);
 await page.locator('#tab-news').click(); assert.equal(await page.locator('#panel-news').isVisible(),true);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log(`Stocks interactions passed at ${width}px`);
 results.push({width,stocksLanding:'PASS',directory:'PASS',stockDetailTabs:'PASS'});
 await page.goto('http://127.0.0.1:8790/macro.html',{waitUntil:'networkidle'});
 await page.locator('#group').selectOption('fomc'); await page.waitForSelector('#current[aria-busy="false"]');
 assert.equal(await page.locator('#group').inputValue(),'fomc');
 await page.goto('http://127.0.0.1:8790/atlas.html',{waitUntil:'networkidle'});
 await page.locator('#domain-filter').selectOption('hazards'); await page.waitForLoadState('networkidle');
 await page.locator('[data-range="24h"]').click(); await page.waitForLoadState('networkidle');
 assert.ok((await page.locator('[data-range="24h"]').getAttribute('class')).includes('active'));
 assert.ok(await page.locator('#full-map svg').count());
 results.push({width,macroSelector:'PASS',mapFilter:'PASS'});
}
assert.deepEqual(errors,[]); assert.deepEqual(failures,[]);
console.log(JSON.stringify({results,errors,failures},null,2));
} finally {writeFileSync(`${dir}/${process.argv.includes('--home-only') ? 'home-interactions' : 'interactions'}.json`,JSON.stringify({results,errors,failures},null,2)); await browser.close();}
