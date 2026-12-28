// Credentials arrive on stdin, stay in memory, and never enter media commands or diagnostics.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {prepareVideo}=require('./analysis-video.cjs');
const {uploadFile}=require('./upload-stream.cjs');
const {saveAnalysisDiagnostic,saveAnalysisTiming}=require('./media-process.cjs');
const LIMIT=100000000,PREPARE_TIMEOUT=15*60*1000,UPLOAD_TIMEOUT=15*60*1000;
function destination(base){const u=new URL(base);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('接口地址须为 HTTPS 或本机开发地址');u.pathname=u.pathname.replace(/\/$/,'')+'/api/v1/analysis/upload';return u;}
function inputType(file,size){const ext=path.extname(file).toLowerCase();const images={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'};if(!Number.isSafeInteger(size)||size<=0)throw Error('素材为空或大小无效');if(images[ext]){if(size>LIMIT)throw Error('辅助图片不得超过 100 MB');return images[ext];}if(!['.mp4','.mov','.mkv','.webm','.m4v'].includes(ext))throw Error('分析仅上传主视频和 PNG、JPEG、WebP 图片');return 'video/mp4';}
function timeoutFailure(error,preparationTimedOut,uploadTimedOut){
 if(preparationTimedOut)return Object.assign(Error('本地分析副本准备超时（15 分钟），尚未上传或调用模型'),{code:'ANALYSIS_PREPARE_TIMEOUT',diagnostic:error.diagnostic});
 if(uploadTimedOut)return Object.assign(Error('分析素材上传或等待平台确认超时（15 分钟），未自动重试'),{code:'ANALYSIS_UPLOAD_TIMEOUT'});
 return error;
}
async function execute(p,report=()=>{},services={}){
 const target=destination(p.base),stat=fs.statSync(p.file);if(!stat.isFile())throw Error('素材不存在');const mime=inputType(p.file,stat.size);
 const prepareSignal=AbortSignal.timeout(PREPARE_TIMEOUT);let uploadSignal,prepared,edited,stage='validating',uploadStarted=false,unlock;
 const began=performance.now(),started_at=new Date().toISOString(),stageMs={};let stageAt=began,uploadAt,outputBytes=null,outputDuration=null,assetID,status='failed';
 const finishStage=()=>{const now=performance.now();stageMs[stage]=Math.round((stageMs[stage]||0)+now-stageAt);stageAt=now;};
 const progress=value=>{const next=typeof value==='string'?value:value.stage;if(next!==stage){finishStage();stage=next;}report(value);};
 try{
  progress('validating');const hash=crypto.createHash('sha256');for await(const data of fs.createReadStream(p.file)){prepareSignal.throwIfAborted();hash.update(data);}if(hash.digest('hex')!==p.sha256)throw Error('原素材已变化，请重新导入');
  let file=p.file,duration=0;
  if(mime==='video/mp4'){
   unlock=await require('./media-cache.cjs').heavyLease(p.workDir,prepareSignal,progress);
   if(require('./runtime/automation.js').hasAutomation(p.automation)){
    progress('retiming-source');edited=await (services.prepareEditedSource||require('./edited-source.cjs').prepareEditedSource)(file,{automation:p.automation,workDir:p.workDir,signal:prepareSignal,maxDuration:600,purpose:'analysis',report:progress});
    // 调速与分析编码合并；已核对的分析文件不再进入第二次 FFmpeg 编码。
    file=edited.file;duration=edited.duration;
   }else{
    progress('preparing');prepared=await (services.prepareVideo||prepareVideo)(file,{workDir:p.workDir,signal:prepareSignal,report:progress});file=prepared.file;duration=prepared.duration;
   }
  }
  unlock?.();unlock=null;
  const size=fs.statSync(file).size;if(size<=0||size>LIMIT)throw Error('分析文件须大于零且不超过 100 MB');outputBytes=size;outputDuration=duration;
  const fd=fs.openSync(file,'r');const head=Buffer.alloc(12);try{fs.readSync(fd,head,0,12,0);}finally{fs.closeSync(fd);}
  const valid=mime==='video/mp4'?head.subarray(4,8).toString()==='ftyp':mime==='image/png'?head.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):mime==='image/jpeg'?head[0]===255&&head[1]===216&&head[2]===255:head.subarray(0,4).toString()==='RIFF'&&head.subarray(8,12).toString()==='WEBP';if(!valid)throw Error('文件内容与类型不符');
  prepareSignal.throwIfAborted();uploadSignal=AbortSignal.timeout(UPLOAD_TIMEOUT);uploadStarted=true;uploadAt=performance.now();
  const uploadStage=mime==='video/mp4'?'uploading-video':'uploading-image';progress(uploadStage);
  const res=await (services.uploadFile||uploadFile)(target,file,{signal:uploadSignal,report:progress,stage:uploadStage,total:size,headers:{Authorization:'Bearer '+p.token,'Content-Type':mime,'Content-Length':String(size),'X-Media-Duration':String(duration),'X-Source-Sha256':p.sha256,'X-Media-Name':encodeURIComponent(path.basename(p.file))}});
  const parts=[];let count=0;for await(const b of res){count+=b.length;if(count>65536){res.destroy();throw Error('上传响应过大');}parts.push(b);}const result=JSON.parse(Buffer.concat(parts).toString());if(res.statusCode<200||res.statusCode>=300)throw Error(result.error?.message||result.message||'中转失败，未自动重试');if(typeof result.id!=='string')throw Error('上传响应无效');assetID=result.id;status='completed';return result;
 }catch(error){
  const failure=timeoutFailure(error,!uploadStarted&&prepareSignal.aborted,uploadStarted&&uploadSignal?.aborted);
  if(!uploadStarted)saveAnalysisDiagnostic(p.workDir,failure,stage,p.file);
  throw failure;
 }finally{
  unlock?.();finishStage();const end=performance.now();saveAnalysisTiming(p.workDir,{kind:mime==='video/mp4'?'video':'image',status,asset_id:assetID,started_at,finished_at:new Date().toISOString(),elapsed_ms:Math.round(end-began),prepare_ms:Math.round((uploadAt??end)-began),upload_ms:uploadAt===undefined?null:Math.round(end-uploadAt),stage_ms:stageMs,bytes:outputBytes,duration:outputDuration,source_duration:edited?.sourceDuration??prepared?.duration??null,cache_hit:!!(edited?.cacheHit||prepared?.cacheHit),media:edited?.diagnostics||prepared?.diagnostics});
  prepared?.cleanup();edited?.cleanup();
 }
}
if(require.main===module){const emit=value=>process.stdout.write(JSON.stringify(value)+'\n');let raw='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>{raw+=s;if(raw.length>512000)process.exit(1);});process.stdin.on('end',()=>{execute(JSON.parse(raw),event=>emit(typeof event==='string'?{stage:event}:event)).then(result=>emit({result})).catch(error=>emit({error:'分析素材处理失败，未自动重试：'+error.message}));});}
module.exports={destination,inputType,LIMIT,execute,timeoutFailure,PREPARE_TIMEOUT,UPLOAD_TIMEOUT};
