/** 只在关键码流参数完全一致时免转码；扩展名不能证明可拼接。 */
function streamPair(data){return {v:data.streams?.find(s=>s.codec_type==='video'),a:data.streams?.find(s=>s.codec_type==='audio')};}
function concatSignature(data,width,height){
 const {v,a}=streamPair(data);if(!v||!a||v.codec_name!=='h264'||a.codec_name!=='aac'||v.width!==width||v.height!==height||v.pix_fmt!=='yuv420p'||v.avg_frame_rate!=='30/1'||v.r_frame_rate!=='30/1'||a.sample_rate!=='48000'||a.channels!==2||!v.extradata||!a.extradata)return null;
 if(v.sample_aspect_ratio&&v.sample_aspect_ratio!=='1:1'||v.field_order&&v.field_order!=='progressive'||Math.abs(Number(v.start_time||0))>.01||Math.abs(Number(a.start_time||0))>.01||Math.abs(Number(data.format?.start_time||0))>.01||Number(v.tags?.rotate||0)!==0||(v.side_data_list||[]).some(s=>Number(s.rotation||0)!==0))return null;
 // 音画时长必须一致：视频轨比容器短时流拷贝会把这段空档原样搬进成片。
 const videoSeconds=Number(v.duration),formatSeconds=Number(data.format?.duration);
 if(!Number.isFinite(videoSeconds)||!Number.isFinite(formatSeconds)||Math.abs(videoSeconds-formatSeconds)>1/30)return null;
 const keys=['codec_name','profile','level','codec_tag_string','time_base','pix_fmt','width','height','sample_aspect_ratio','sample_rate','channels','channel_layout','sample_fmt','extradata'];
 return JSON.stringify([v,a].map(s=>keys.map(k=>s[k]??null)));
}
function canStreamCopy(inputs,width,height){const keys=inputs.map(v=>concatSignature(v.metadata,width,height));return keys.length>0&&keys[0]!==null&&keys.every(k=>k===keys[0]);}
// 画面时长以视频轨为准：模型输出的音频轨常带 20～90ms 静音尾巴，按容器时长裁会让画面提前结束、拼出断档。
function clipSeconds(data){
 const {v}=streamPair(data);
 const video=Number(v?.duration);
 if(Number.isFinite(video)&&video>0)return video;
 const format=Number(data?.format?.duration);
 return Number.isFinite(format)&&format>0?format:null;
}
function crossfadeBatch(width,height,memory=require('node:os').totalmem()){return Math.max(2,Math.min(6,Math.floor(memory*.15/(width*height*64))));}
function sourceDimensions(inputs){
 const sizes=inputs.map((input,index)=>{
  const {v}=streamPair(input.metadata);
  const rotation=Number(v?.side_data_list?.find(d=>d.rotation!=null)?.rotation??v?.tags?.rotate??0);
  if(!Number.isInteger(v?.width)||v.width<=0||!Number.isInteger(v?.height)||v.height<=0||rotation%90!==0)throw Error('第 '+(index+1)+' 段的画面尺寸或旋转信息无效');
  const sideways=Math.abs(rotation)%180===90;
  const ratio=String(v.sample_aspect_ratio||'1:1').replace(/^N\/A$|^0:1$/,'1:1').split(':');
  if(sideways)ratio.reverse();
  return {width:sideways?v.height:v.width,height:sideways?v.width:v.height,sar:ratio.join(':')};
 });
 const first=sizes[0];
 if(sizes.some(s=>s.width!==first.width||s.height!==first.height||s.sar!==first.sar)){
  const description=sizes.map((s,i)=>'第 '+(i+1)+' 段 '+s.width+'×'+s.height+(s.sar!=='1:1'?'（像素比 '+s.sar+'）':''));
  throw Error('片段画面尺寸不一致，请选择同尺寸版本：'+description.join('，'));
 }
 return first;
}
module.exports={sourceDimensions,streamPair,concatSignature,canStreamCopy,crossfadeBatch,clipSeconds};
