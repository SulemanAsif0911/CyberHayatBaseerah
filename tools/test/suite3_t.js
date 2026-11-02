const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push('PE '+e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  const step=(s)=>console.log('ok', s);
  await ctx.route('**/__docs/**', async (r) => { const id = decodeURIComponent(r.request().url().split('__docs/')[1].replace(/\.pdf$/,'')); const rec = await p.evaluate((id)=>{ const l=JSON.parse(localStorage.getItem('folio.recents')||'[]'); const x=l.find(y=>y.id===id); return x&&x.name; }, id); require('fs').existsSync(SP+'/'+rec) ? r.fulfill({status:200,contentType:'application/pdf',body:require('fs').readFileSync(SP+'/'+rec)}) : r.fulfill({status:404,body:''}); });
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  // annotations list
  let [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#hm-open')]); await fc.setFiles(SP+'/annot.pdf');
  await p.waitForSelector('.page canvas'); await p.waitForTimeout(600);
  await p.click('#rd-more'); await p.click('.menu button:has-text("Highlights & notes")'); await p.waitForSelector('.sheet [data-i]');
  console.log((await p.innerText('.sheet .body')).replace(/\n+/g,' | ').slice(0,260)); step('annotations');
  await p.click('.sheet [data-i="0"]'); await p.waitForTimeout(300);
  // back to home, open more files so recents exist
  await p.click('#rd-back'); await p.waitForTimeout(500);
  await p.waitForSelector('#screen-home:not([hidden])');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#hm-open')]); await fc.setFiles(SP+'/cmp_b.pdf'); await p.waitForSelector('.page canvas'); await p.waitForTimeout(500);
  await p.click('#rd-back'); await p.waitForTimeout(500);
  // favourites + folder
  await p.click('.recent [data-more] >> nth=0'); await p.click('.menu button:has-text("Add to favourites")'); await p.waitForTimeout(200);
  await p.click('.recent [data-more] >> nth=1'); await p.click('.menu button:has-text("Move to folder")'); await p.click('[data-new]'); await p.fill('.dialog input','Contracts'); await p.click('.dialog .btn.primary'); await p.waitForTimeout(300);
  console.log('chips', await p.$$eval('.fl-chips .chip',e=>e.map(x=>x.textContent.trim())));
  await p.click('.fl-chips .chip:has-text("Contracts")'); console.log('in folder', await p.$$eval('.recent .name',e=>e.map(x=>x.textContent.trim()))); step('fav+folders');
  await p.click('.fl-chips .chip:has-text("All")');
  // search all files
  await p.click('.tool-tile[data-t=find]'); await p.fill('#sf-q','late fee'); await p.press('#sf-q','Enter'); await p.waitForSelector('#sf-res [data-i]',{timeout:60000});
  console.log((await p.innerText('#sf-res')).replace(/\n+/g,' | ').slice(0,300)); step('search files');
  await p.click('#sf-res [data-i] >> nth=0'); await p.waitForSelector('.page canvas'); step('open from search');
  // app lock
  await p.click('#rd-back'); await p.waitForTimeout(400); await p.click('#hm-settings'); await p.click('#st-lock');
  await p.click('[data-a=set]');
  for (const d of '1234') await p.click(`.lock-keys [data-k="${d}"]`); await p.waitForTimeout(300);
  for (const d of '1234') await p.click(`.lock-keys [data-k="${d}"]`); await p.waitForTimeout(800);
  console.log('lock hash set', await p.evaluate(()=>!!JSON.parse(localStorage.getItem('folio.settings')).lockHash));
  await p.reload(); await p.waitForSelector('.lock-screen'); await p.screenshot({path:SP+'/s_lock.png'});
  for (const d of '9999') await p.click(`.lock-keys [data-k="${d[0]||d}"]`); await p.waitForTimeout(800); console.log('wrong:', await p.innerText('.lock-sub'));
  for (const d of '1234') await p.click(`.lock-keys [data-k="${d}"]`); await p.waitForTimeout(900);
  console.log('lock gone', await p.$('.lock-screen') === null); step('app lock');
  // Urdu
  await p.evaluate(()=>document.querySelectorAll('.sheet,.scrim').forEach(e=>e.remove()));
  await p.evaluate(async()=>{ const s=JSON.parse(localStorage.getItem('folio.settings')); s.lang='ur'; s.lockHash=''; localStorage.setItem('folio.settings',JSON.stringify(s)); });
  await p.reload(); await p.waitForFunction(()=>window.__ready); await p.waitForTimeout(800);
  console.log('dir', await p.evaluate(()=>document.documentElement.dir), (await p.innerText('.tools-grid')).replace(/\n+/g,' | ')); await p.screenshot({path:SP+'/s_urdu_home.png'});
  await p.click('.tool-tile[data-t=more]'); await p.waitForTimeout(500); await p.screenshot({path:SP+'/s_urdu_more.png'}); step('urdu');
  console.log(errs.join('\n')||'no errors'); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
