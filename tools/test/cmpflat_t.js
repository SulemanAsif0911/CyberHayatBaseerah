const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, acceptDownloads:true, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push('PE '+e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  const save = async (name) => { await p.waitForSelector('text=is ready',{timeout:90000}); const [dl]=await Promise.all([p.waitForEvent('download'),p.click('text=Save to device')]); await dl.saveAs(SP+'/'+name); };
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  await p.click('.tool-tile[data-t=compare]');
  let [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=a]')]); await fc.setFiles(SP+'/cmp_a.pdf');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=b]')]); await fc.setFiles(SP+'/cmp_b.pdf');
  await p.click('#cmp-go'); await p.waitForSelector('#cmp-save'); await p.screenshot({path:SP+'/s_cmp2.png'});
  await p.click('#cmp-save'); await save('t_report.pdf'); console.log('ok report');
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  await p.click('.tool-tile[data-t=more]'); await p.click('.row:has-text("Flatten")');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.sheet .foot .btn.primary')]); await fc.setFiles(SP+'/form.pdf');
  await save('t_flat2.pdf'); console.log('ok flatten');
  console.log(errs.join('\n')||'no errors'); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
