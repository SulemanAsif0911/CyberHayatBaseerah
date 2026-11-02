const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
const fs = require('fs');
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, acceptDownloads:true, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push('PE '+e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  const step=(s)=>console.log('ok', s);
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  const save = async (name, label='Save to device') => { await p.waitForSelector('text=is ready',{timeout:60000}); const [dl]=await Promise.all([p.waitForEvent('download'),p.click('text='+label)]); await dl.saveAs(SP+'/'+name); };
  const home = async () => { await p.evaluate(()=>{document.querySelectorAll('.sheet,.scrim').forEach(e=>e.remove());}); await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready); };

  // 1. PDF -> Excel via More tools
  await p.click('.tool-tile[data-t=more]');
  let [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.row:has-text("PDF to Excel")')]);
  await fc.setFiles(SP+'/cmp_a.pdf'); await save('t_excel.xlsx'); step('pdf->xlsx');
  // 2. xlsx -> pdf via More tools (round trip)
  await home(); await p.click('.tool-tile[data-t=more]');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.row:has-text("Excel, PowerPoint or web page")')]);
  await fc.setFiles(SP+'/t_excel.xlsx'); await save('t_xlsx.pdf'); step('xlsx->pdf');
  await home(); await p.click('.tool-tile[data-t=more]');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.row:has-text("Excel, PowerPoint or web page")')]);
  await fc.setFiles(SP+'/page.html'); await save('t_html.pdf'); step('html->pdf');
  // 3. compare
  await home(); await p.click('.tool-tile[data-t=compare]');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=a]')]); await fc.setFiles(SP+'/cmp_a.pdf');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-s=b]')]); await fc.setFiles(SP+'/cmp_b.pdf');
  await p.click('#cmp-go'); await p.waitForSelector('.cmp'); console.log('cmp rows', await p.$$eval('.cmp',e=>e.map(x=>x.textContent.trim())));
  await p.screenshot({path:SP+'/s_compare.png'}); step('compare');
  // 4. headers/footers/bates via More tools
  await home(); await p.click('.tool-tile[data-t=more]');
  await p.click('.row:has-text("Headers, footers & Bates numbers")');
  await p.waitForSelector('.hf-row'); 
  await p.click('[data-sw=bates]'); await p.fill('input[data-k=hc]','{name} — {date}');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.sheet .foot .btn.primary')]); await fc.setFiles(SP+'/cmp_a.pdf');
  await save('t_hf.pdf'); step('header/footer/bates');
  // 5. clean hidden data
  await home(); await p.click('.tool-tile[data-t=more]');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.row:has-text("Remove hidden data")')]); await fc.setFiles(SP+'/cmp_a.pdf');
  await p.waitForSelector('.sheet:has-text("Author")'); console.log((await p.innerText('.sheet .body')).replace(/\n+/g,' | ').slice(0,260));
  await p.click('.sheet .foot .btn.primary'); await save('t_clean.pdf'); step('clean');
  // 6. flatten (form)
  await home(); await p.click('.tool-tile[data-t=more]');
  await p.click('.row:has-text("Flatten")');
  [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.sheet .foot .btn.primary')]); await fc.setFiles(SP+'/form.pdf');
  await save('t_flat.pdf'); step('flatten');
  console.log(errs.join('\n')||'no errors'); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
