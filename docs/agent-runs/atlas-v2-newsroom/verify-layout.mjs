// Run from the repository root. Optional argument: file URL of an existing Playwright module.
import { createVerificationDirectory } from "../../../scripts/lib/verification-output.mjs";
const dir = createVerificationDirectory("atlas-v2-layout");
for (const key of ["TMPDIR", "TEMP", "TMP"]) process.env[key] = dir;
console.log("Verification output", dir);
const { chromium } = await import(process.argv.slice(2).find(arg => !arg.startsWith("--")) || "playwright");
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [], responses = [], rows = [];
page.on('pageerror', error => errors.push(error.message));
page.on('response', r => { if (r.url().includes('127.0.0.1:8790') && r.status() >= 400) responses.push({url:r.url(),status:r.status()}); });
const pages = [
  ['home','/','#lead-story[aria-busy="false"]'],
  ['finance','/domain.html?domain=finance','#domain-mast[aria-busy="false"]'],
  ['stocks','/stocks.html','#stock-landing:not([hidden])'],
  ['macro','/macro.html','#current[aria-busy="false"]'],
  ['map','/atlas.html','#full-map svg']
];
try {
for (const width of [1440,1024,768,390]) {
  await page.setViewportSize({width,height:900});
  for (const [name,path,ready] of pages) {
    await page.goto(`http://127.0.0.1:8790${path}`, {waitUntil:'networkidle'});
    await page.waitForSelector(ready);
    const layout = await page.evaluate(() => ({
      viewport: innerWidth, scrollWidth:document.documentElement.scrollWidth,
      background:getComputedStyle(document.body).backgroundColor,
      mainLeft:document.querySelector("main").getBoundingClientRect().left,
      headerOverlap:document.querySelector("main").getBoundingClientRect().top < document.querySelector(".desk-nav").getBoundingClientRect().bottom - 1,
      outside:[...document.querySelectorAll('main *')].filter(el => {
        if (!el.getClientRects().length || el.closest('dialog, .macro-table-scroll, .world-map')) return false;
        const r=el.getBoundingClientRect(); return r.right>innerWidth+1 || r.left < -1;
      }).slice(0,12).map(el => `${el.tagName}.${el.className}`),
      overlapping: [...document.querySelectorAll('.hero-grid,.story-stream,.domain-compass,.domain-workspace__main')].flatMap(parent => {
        const items=[...parent.children].filter(el=>el.getClientRects().length);
        return items.flatMap((a,i)=>items.slice(i+1).filter(b=>{
          const x=a.getBoundingClientRect(), y=b.getBoundingClientRect();
          return Math.min(x.right,y.right)-Math.max(x.left,y.left)>1 && Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1;
        }).map(b=>`${a.className} overlaps ${b.className}`));
      }),
      headings:[...document.querySelectorAll('main h1, main h2')].slice(0,5).map(el=>el.textContent)
    }));
    rows.push({name,width,...layout});
    assert.equal(layout.scrollWidth,width,`${name} page overflow`);
    assert.deepEqual(layout.outside,[]);
    assert.deepEqual(layout.overlapping,[]);
    assert.equal(layout.headerOverlap,false);
    assert.ok(layout.mainLeft > 0, `${name} reading margin lost`);
    await page.screenshot({path:`${dir}/${name}-${width}.png`,fullPage:true});
    console.log(JSON.stringify(rows.at(-1)));
  }
}
  assert.deepEqual(errors,[]);
  assert.deepEqual(responses,[]);
} finally {
  writeFileSync(`${dir}/layout.json`,JSON.stringify({rows,errors,responses},null,2));
  await browser.close();
}
