const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {loadManifest,templateDirectory,resolveTemplateCanvas}=require('./catalog.cjs');
const {loadBundledRuntime}=require('./bundle-runtime.cjs');
const {hashFile,cachedMedia,plain}=require('./media-cache.cjs');
const {VERSION,budget,encodeWithFallback}=require('./media-encoding.cjs');
const {MAX_RENDER_WORKERS}=require('./render-scheduler.cjs');
const {DEFAULT_JPEG_QUALITY}=require('./frame-capture.cjs');
const {probeSource}=require('./analysis-video.cjs');
async function treeHash(root,signal){const rows=[];async function walk(dir){plain(dir);for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name);plain(file);if(entry.isDirectory())await walk(file);else if(entry.isFile())rows.push([path.relative(root,file),await hashFile(file,signal)]);}}await walk(root);return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');}
async function publish(file,out,signal){
 signal?.throwIfAborted();const temp=path.join(path.dirname(out),'.likeai-publish-'+crypto.randomUUID()+'.mp4');
 try{await fs.promises.copyFile(file,temp,fs.constants.COPYFILE_EXCL);signal?.throwIfAborted();fs.linkSync(temp,out);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
async function runWithPolicy(options,attempt,{WORK,FFMPEG,FFPROBE}){
 if(typeof options.out!=='string'||!path.isAbsolute(options.out)||path.extname(options.out).toLowerCase()!=='.mp4'||fs.existsSync(options.out))throw Error('请选择新的MP4输出路径');
 const baseManifest=loadManifest(options.template,options.templateDirectory);
 let parsedParams={};
 if(options.params&&fs.existsSync(options.params)){try{const raw=JSON.parse(fs.readFileSync(options.params,'utf8'));parsedParams=raw?.params||raw||{};}catch{}}
 const {width,height,fps}=resolveTemplateCanvas(baseManifest,parsedParams),requested=options.workers===undefined?1:Number(options.workers);
 if(!Number.isInteger(requested)||requested<1||requested>MAX_RENDER_WORKERS)throw Error(`workers须为1～${MAX_RENDER_WORKERS}`);
 const profile=options.profile||'balanced',allocation=budget({profile,width,height,workers:requested}),started=performance.now(),report=options.onProgress||(()=>{});
 let templateHash=null;
 const render=async output=>encodeWithFallback({tool:'ffmpeg',purpose:'final',width,height,fps,workers:allocation.workers,workDir:WORK,signal:options.signal,report},plan=>{
  const workers=allocation.workers;
  return attempt({...options,out:output,workers,_encoderWorkers:Math.min(2,workers),_encodingPlan:plan,_workerBudget:budget({profile,width,height,workers}),_templateHash:templateHash});
 });
 // 只有已核验运行资源身份的发行版才复用完整模板结果；开发环境保持直接渲染。
 const bundle=await loadBundledRuntime({ffmpeg:FFMPEG,ffprobe:FFPROBE});
 if(!bundle){const {value,plan}=await render(options.out);value.summary.backend=plan.backend;return value;}
 const slots=[];for(const [id,file]of Object.entries(options.slots||{}).sort(([a],[b])=>a.localeCompare(b)))slots.push([id,await hashFile(file,options.signal)]);
 const params=options.params?await hashFile(options.params,options.signal):null;
 const template=await treeHash(templateDirectory(options.template,options.templateDirectory),options.signal);templateHash=template;
 const identity={policy:VERSION,capture_policy:'prefetch-pool-2',purpose:'template-final',template_id:options.template,template,params,canvas:{width,height,fps},slots,duration:options.duration??null,format:options.format||'jpeg',jpeg_quality:(options.format||'jpeg')==='jpeg'?(options.jpegQuality??DEFAULT_JPEG_QUALITY):null,runtime:bundle.summary.manifestSha256};
 let rendered;
 const cached=await cachedMedia({identity,workDir:WORK,signal:options.signal,report,expectedBytes:64*1024**2,
  produce:async output=>{const result=await render(output);rendered=result.value;return {diagnostics:{path:'html-template',backend:result.plan.backend,browser:rendered.summary.browser,frames:rendered.summary.info.frames}};},
  validate:async output=>{const info=await probeSource(output,options.signal);if(info.videoCodec!=='h264'||info.width!==width||info.height!==height||Math.abs(info.fps-fps)>.01)throw Error('模板缓存输出规格不符');return info;}
 });
 try{
  report({stage:'publishing'});await publish(cached.file,options.out,options.signal);
  const summary=rendered?.summary||{info:{frames:cached.diagnostics.frames},browser:cached.diagnostics.browser,resources:{scope:'完整缓存复用，本次未启动浏览器渲染'},warnings:[],stages:{}};
  Object.assign(summary,{out:options.out,bytes:fs.statSync(options.out).size,sha256:await hashFile(options.out,options.signal),outputDuration:cached.duration,backend:cached.diagnostics.backend,cacheHit:cached.cacheHit});
  summary.stages.totalMs=performance.now()-started;return {jobDir:rendered?.jobDir,summary};
 }finally{cached.cleanup();}
}
module.exports={runWithPolicy,treeHash,publish};
