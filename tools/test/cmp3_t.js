const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, acceptDownloads:true, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push('PE '+e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  await p.click('.tool-tile[data-t=compare]');
  let [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=a]')]); await fc.setFiles(SP+'/ag_old.pdf');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=b]')]); await fc.setFiles(SP+'/ag_new.pdf');
  await p.click('#cmp-go'); await p.waitForSelector('#cmp-save'); console.log((await p.innerText('#cmp-out')).replace(/\n+/g,' | ').slice(0,500)); await p.screenshot({path:SP+'/s_cmp3.png'});
  await p.click('#cmp-save'); await p.waitForSelector('text=is ready',{timeout:120000}); const [dl]=await Promise.all([p.waitForEvent('download'),p.click('text=Save to device')]); await dl.saveAs(SP+'/Comparison-Report.pdf'); console.log('report saved', dl.suggestedFilename());
  await p.evaluate(()=>document.querySelectorAll('.sheet,.scrim').forEach(e=>e.remove()));
  const hl = await p.evaluate(async ()=>{ const m = await import('./js/compare2.js'); const f = async(u)=>new Uint8Array(await (await fetch(u)).arrayBuffer()); return 1; });
  console.log(errs.join('\n')||'no errors'); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
