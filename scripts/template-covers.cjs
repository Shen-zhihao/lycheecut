// Build neutral template catalogue artwork from preview UI only. No user media,
// model request, video export or installation is executed by this script.
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {startServer}=require('../packages/renderer/serve.cjs');
const {demoParams}=require('../packages/renderer/template-demo.cjs');
async function main(){
  const root=path.resolve(__dirname,'..');
  const browser=await chromium.launch({headless:true,executablePath:path.join(root,'runtime/toolchain/browsers/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe')});
  const output=path.join(root,'client/src/assets/template-covers');fs.mkdirSync(output,{recursive:true});
  try {for(const manifest of require('../packages/templates/catalog.json').templates){
    const server=await startServer({templateId:manifest.id,params:demoParams(manifest)});
    const page=await browser.newPage({viewport:{width:640,height:600},deviceScaleFactor:1});
    try{
      const url=new URL(server.url);url.searchParams.set('t',manifest.id);url.searchParams.set('params',server.prefix+'params.json');url.searchParams.set('embedded','1');url.searchParams.set('hostControls','1');
      await page.goto(url.href);await page.evaluate(()=>window.__lkReady);await page.evaluate(()=>document.fonts.ready);
      await page.evaluate(id=>{window.__lkPreview.setPlaying(false);window.__lkPreview.seek(id==='word-captions'?2.8:Math.min(4,window.__lkPreview.state.duration*.5));},manifest.id);
      await page.locator('.lk-stage').screenshot({path:path.join(output,manifest.id+'.png')});
      console.log(manifest.id+': 中性模板封面已生成');
    }finally{await page.close();await server.close();}
  }}finally{await browser.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
