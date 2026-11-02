const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport:{width:412,height:860}, acceptDownloads:true, hasTouch:true }); const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  await p.goto('http://localhost:8765/index.html'); await p.waitForFunction(()=>window.__ready);
  console.log('tiles', await p.$$eval('.tool-tile',e=>e.map(x=>x.textContent.trim()).join(',')));
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('.tool-tile[data-t=pics]')]);
  await fc.setFiles(SP+'/sample.pdf');
  await p.waitForSelector('#ei-r'); await p.fill('#ei-r','1-2'); await p.click('#ei-fmt button[data-v=jpeg]'); 
  await p.click('.sheet .foot .btn.primary');
  const dl = await p.waitForEvent('download',{timeout:60000}).catch(()=>null);
  console.log('download', dl && dl.suggestedFilename()); if(dl) await dl.saveAs(SP+'/pics_out.bin');
  await p.waitForTimeout(500); console.log((await p.innerText('body')).slice(-200).replace(/\n/g,' | '));
  console.log(errs.join('\n')||'no errors'); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
