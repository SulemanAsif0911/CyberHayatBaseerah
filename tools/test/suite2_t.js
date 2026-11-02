const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, acceptDownloads:true, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push('PE '+e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  const step=(s)=>console.log('ok', s);
  await p.addInitScript(() => { window.__spoken=[]; const ss = { speak(u){ window.__spoken.push(u.text.slice(0,40)); setTimeout(()=>u.onend&&u.onend(),30); }, cancel(){}, pause(){}, resume(){}, getVoices(){ return []; } }; Object.defineProperty(window,'speechSynthesis',{value:ss}); window.SpeechSynthesisUtterance = function(t){ this.text=t; }; });
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#hm-open')]); await fc.setFiles(SP+'/sample.pdf');
  await p.waitForSelector('.page canvas'); await p.waitForTimeout(700);
  const menu = async (label) => { await p.click('#rd-more'); await p.click(`.menu button:has-text("${label}")`); await p.waitForTimeout(300); };
  // read aloud
  await menu('Read aloud'); await p.waitForTimeout(1500); console.log('spoken', await p.evaluate(()=>window.__spoken.slice(0,3))); await p.click('.ra-bar [data-a=stop]'); step('read aloud');
  // trim margins
  await menu('Trim margins'); await p.waitForTimeout(500); console.log('scale', await p.evaluate(()=>window.__pdfViewer.scale)); step('trim');
  // favourites
  await menu('Add to favourites'); step('fav');
  // add a highlight note via edit mode then list
  await p.click('#rd-edit'); await p.waitForTimeout(300);
  const bx = await p.locator('.page[data-page-number="1"]').boundingBox();
  await p.click('.tool[data-tool=more]'); await p.click('.menu button:has-text("Sticky note")');
  await p.mouse.click(bx.x+bx.width*0.5, bx.y+bx.height*0.3); await p.waitForTimeout(300);
  const ta = await p.$('.sheet textarea, .dialog textarea, textarea'); if (ta) { await ta.fill('Check this clause'); await p.click('.sheet .foot .btn.primary, .dialog .btn.primary'); }
  await p.waitForTimeout(300);
  await p.click('#ed-done'); await p.waitForTimeout(400);
  await menu('Highlights & notes'); await p.waitForTimeout(800); console.log((await p.innerText('.sheet .body')).replace(/\n+/g,' | ').slice(0,200)); await p.screenshot({path:SP+'/s_notes.png'}); await p.evaluate(()=>document.querySelector('.sheet [data-close]').click()); step('notes list');
  // header/footer from doc
  await menu('Headers, footers & Bates'); await p.waitForSelector('.hf-row'); await p.click('.sheet .foot .btn.primary'); await p.waitForTimeout(2500); console.log('toast', await p.evaluate(()=>document.querySelector('.toast')&&document.querySelector('.toast').textContent)); step('hf in doc');
  await menu('Flatten'); await p.click('.sheet .foot .btn.primary'); await p.waitForTimeout(2500); step('flatten in doc');
  await menu('Remove hidden data'); await p.waitForSelector('.sheet .foot .btn.primary'); await p.click('.sheet .foot .btn.primary'); await p.waitForTimeout(2000); step('clean in doc');
  // back home: favourites + folders + search
  await p.evaluate(()=>window.__native && 0); 
  console.log(errs.join('\n')||'no errors');
  await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
