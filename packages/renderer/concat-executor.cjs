const fs=require('node:fs'),path=require('node:path');
const {runMediaTool}=require('./media-process.cjs');
const {hashFile,cachedMedia,plain}=require('./media-cache.cjs');
const {encodeWithFallback,videoArgs,toolIdentity,VERSION}=require('./media-encoding.cjs');
const {sourceDimensions,canStreamCopy,crossfadeBatch,clipSeconds}=require('./concat-policy.cjs');
const {crossfadeGraph}=require('./concat-transitions.cjs');
const {directoryBytes}=require('./resources.cjs');
function options(plan,width,height){const args=videoArgs(plan.backend,{purpose:'final',width,height,fps:30,threads:plan.threads});if(plan.backend==='cpu')args.push('-preset','veryfast','-crf','20');return args;}
// 逐包看 DTS：任何一处超过 1.5 帧的空档，播放时都会把上一帧冻住，这就是"每段结尾卡一下"。
async function timelineGaps(file,run,ffprobe){
 const raw=String(await run(ffprobe,['-v','error','-select_streams','v:0','-show_entries','packet=dts_time','-of','csv=p=0',file],'检查时间轴'));
 const times=raw.split('\n').map(Number).filter(Number.isFinite),gaps=[];
 for(let i=1;i<times.length;i++)if(times[i]-times[i-1]>1.5/30)gaps.push(times[i-1]);
 return gaps;
}
async function runConcat({clips,out,aspectRatio='3:4',transitionSeconds=0,signal,onProgress=()=>{}}){
 if(!Array.isArray(clips)||!clips.length||clips.length>100||!['3:4','4:3','9:16','16:9'].includes(aspectRatio))throw Error('拼接需要1～100个片段及有效画幅');
 if(!Number.isFinite(transitionSeconds)||transitionSeconds<0||transitionSeconds>2)throw Error('叠化时长须为0～2秒');
 if(!path.isAbsolute(out)||path.extname(out).toLowerCase()!=='.mp4'||fs.existsSync(out))throw Error('请选择新的MP4输出路径');
 const ffmpeg=process.env.LIKEAI_FFMPEG||'ffmpeg',ffprobe=process.env.LIKEAI_FFPROBE||'ffprobe',root=plain(path.resolve(process.env.LIKEAI_WORK_DIR||path.join(__dirname,'../../runtime/renderer')));
 fs.mkdirSync(root,{recursive:true});const work=fs.mkdtempSync(path.join(root,'concat-')),started=performance.now(),leases=[];
 const run=(program,args,label)=>runMediaTool(program,args,{cwd:work,signal,label});
 const probe=async file=>JSON.parse(await run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_data','-show_streams','-show_format','-of','json',file],'读取片段规格'));
 try{
  const inputs=[];let duration=0,totalBytes=0;
  for(const clip of clips){
   signal?.throwIfAborted();if(!clip||!path.isAbsolute(clip.path||''))throw Error('片段须使用本地绝对路径');const file=fs.realpathSync(clip.path),stat=fs.statSync(file);if(!stat.isFile())throw Error('片段文件不可读');
   const sha256=await hashFile(file,signal);if(clip.sha256&&clip.sha256.toLowerCase()!==sha256)throw Error('片段内容与所选版本不一致');
   const metadata=await probe(file),v=metadata.streams?.find(s=>s.codec_type==='video'),seconds=clipSeconds(metadata);if(!v||!Number.isFinite(seconds)||seconds<=0||seconds>600)throw Error('片段缺少有效画面或时长');
   duration+=seconds;totalBytes+=stat.size;inputs.push({file,sha256,metadata,seconds,audio:metadata.streams.some(s=>s.codec_type==='audio')});
  }
  if(duration>600)throw Error('拼接总时长不能超过600秒');
  const {width,height}=sourceDimensions(inputs);
  const copy=canStreamCopy(inputs,width,height),required=copy&&transitionSeconds===0?totalBytes*2+64*1024**2:Math.ceil(totalBytes+duration*6_000_000+256*1024**2);
  const disk=fs.statfsSync(work,{bigint:true});if(required>Number(process.env.LIKEAI_CACHE_MAX_BYTES||16*1024**3)||Number(disk.bavail*disk.bsize)<required)throw Error('口播拼接空间不足，未修改原片');
  const spec={tool:'ffmpeg',purpose:'final',width,height,fps:30,workDir:root,signal,report:onProgress};
  const encoded=await encodeWithFallback(spec,async plan=>{
   for(const done of leases.splice(0))done();for(const name of fs.readdirSync(work)){const file=plain(path.join(work,name));if(fs.statSync(file).isDirectory())directoryBytes(file);fs.rmSync(file,{recursive:true,force:true});}
   const names=[];
   for(let i=0;i<inputs.length;i++){
    const input=inputs[i],name='clip-'+String(i).padStart(3,'0')+'.mp4',target=path.join(work,name);if(fs.existsSync(target))fs.unlinkSync(target);
    let source=input.file;
    if(!copy){
     onProgress({stage:'normalizing',completed:i,total:inputs.length});
     const cached=await cachedMedia({identity:{policy:VERSION,quality:'talking-native-size-v3',source:input.sha256,width,height,fps:30,backend:plan.backend,tool:plan.identity},workDir:root,signal,report:onProgress,expectedBytes:Math.ceil(input.seconds*3_000_000+1024**2),
      produce:async output=>{
       const args=['-y','-v','error','-nostdin','-protocol_whitelist','file,pipe','-i',input.file];if(!input.audio)args.push('-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000');
       // 画面按视频轨时长裁；音频补齐到同一时刻，不把编码器补的静音尾巴留进成片。
       args.push('-map','0:v:0','-map',input.audio?'0:a:0':'1:a:0','-t',String(input.seconds),'-vf','fps=30,tpad=stop_mode=clone:stop_duration=1','-af','aresample=48000:async=1:first_pts=0,apad,atrim=duration='+input.seconds,...options(plan,width,height),'-c:a','aac','-b:a','192k','-ar','48000','-ac','2','-video_track_timescale','30000','-map_metadata','-1','-map_chapters','-1','-movflags','+faststart',output);
       await run(ffmpeg,args,'规范化口播片段');return {diagnostics:{backend:plan.backend,path:'concat-normalize'}};
      },
      validate:async output=>{const m=await probe(output),v=m.streams.find(s=>s.codec_type==='video'),a=m.streams.find(s=>s.codec_type==='audio'),videoSeconds=Number(v?.duration),seconds=Number(m.format.duration);if(v?.width!==width||v?.height!==height||v.codec_name!=='h264'||a?.codec_name!=='aac'||!Number.isFinite(seconds)||Math.abs(seconds-input.seconds)>.3||Math.abs(videoSeconds-seconds)>.05)throw Error('规范化结果规格不符');return {duration:seconds};}
     });source=cached.file;leases.push(cached.cleanup);
    }
    try{fs.linkSync(source,target);}catch(e){if(e.code!=='EXDEV')throw e;fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);}names.push(name);onProgress({stage:copy?'joining':'normalizing',completed:i+1,total:inputs.length});
   }
   if(transitionSeconds>0&&names.length>1){
    let group=[];for(const name of names){const m=await probe(path.join(work,name)),seconds=Number(m.streams.find(s=>s.codec_type==='video')?.duration||m.format.duration);if(!Number.isFinite(seconds)||seconds<=transitionSeconds*2)throw Error('片段过短，请减小叠化时长或使用硬切');group.push({file:name,seconds});}
    const batchSize=crossfadeBatch(width,height);let round=0;onProgress({stage:'joining'});
    while(group.length>1){const next=[];for(let i=0;i<group.length;i+=batchSize){const batch=group.slice(i,i+batchSize);if(batch.length===1){next.push(batch[0]);continue;}
      const graph=crossfadeGraph(batch.map(v=>v.seconds),transitionSeconds),filename=`join-${round}-${i}.mp4`,target=path.join(work,filename);if(fs.existsSync(target))fs.unlinkSync(target);
      const args=['-y','-v','error','-nostdin','-filter_complex_threads',String(Math.min(4,plan.threads))];for(const item of batch)args.push('-protocol_whitelist','file,pipe','-i',item.file);
      args.push('-filter_complex',graph.filter,'-map',graph.video,'-map',graph.audio,...options(plan,width,height),'-r','30','-c:a','aac','-b:a','192k','-ar','48000','-ac','2','-map_metadata','-1','-map_chapters','-1','-movflags','+faststart',filename);await run(ffmpeg,args,'叠化拼接');
      const m=await probe(target),seconds=Number(m.format.duration);if(!Number.isFinite(seconds)||seconds<=0)throw Error('叠化结果时长无效');next.push({file:filename,seconds});for(const item of batch)fs.unlinkSync(path.join(work,item.file));
     }group=next;round++;}
    if(fs.existsSync(path.join(work,'output.mp4')))fs.unlinkSync(path.join(work,'output.mp4'));fs.renameSync(path.join(work,group[0].file),path.join(work,'output.mp4'));
   }else{
    fs.writeFileSync(path.join(work,'clips.txt'),names.map(n=>`file '${n}'`).join('\n')+'\n');await run(ffmpeg,['-y','-v','error','-nostdin','-protocol_whitelist','file,pipe','-f','concat','-safe','1','-i','clips.txt','-map','0:v:0','-map','0:a:0','-c','copy','-map_metadata','-1','-map_chapters','-1','-movflags','+faststart','output.mp4'],'封装口播成片');
   }
   return plan;
  },copy&&transitionSeconds===0?{backends:[]}:undefined);
  const output=path.join(work,'output.mp4'),metadata=await probe(output),video=metadata.streams.find(s=>s.codec_type==='video'),seconds=Number(metadata.format.duration),expected=duration-(inputs.length-1)*transitionSeconds;
  if(video?.width!==width||video?.height!==height||!metadata.streams.some(s=>s.codec_type==='audio')||!Number.isFinite(seconds)||Math.abs(seconds-expected)>Math.max(.3,inputs.length*.04))throw Error('拼接结果画幅、音轨或累计时长无效');
 if(!Number.isFinite(Number(video?.duration))||Math.abs(Number(video.duration)-seconds)>.05)throw Error('拼接结果音画时长不一致');
 const gaps=await timelineGaps(output,run,ffprobe);if(gaps.length)throw Error('拼接结果存在时间轴断档：'+gaps.slice(0,3).map(s=>s.toFixed(3)+'s').join('，'));
  signal?.throwIfAborted();const sha256=await hashFile(output,signal);await require('./template-export.cjs').publish(output,out,signal);
  onProgress({stage:'completed',progress:1});return {output_path:out,bytes:fs.statSync(out).size,sha256,duration:seconds,width,height,fps:30,renderer_version:'0.1.0',total_ms:performance.now()-started,backend:copy&&transitionSeconds===0?'stream-copy':encoded.plan.backend,path:copy?'compatible-stream-copy':'normalized-group',execution:require('./media-encoding.cjs').executionLocation()};
 }finally{for(const release of leases)release();plain(work);if(path.dirname(work)!==root)throw Error('拼接临时目录越界');directoryBytes(work);fs.rmSync(work,{recursive:true,maxRetries:3,retryDelay:100});}
}
module.exports={runConcat};
