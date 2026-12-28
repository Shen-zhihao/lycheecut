function crossfadeGraph(seconds, duration) {
  if(!Array.isArray(seconds)||seconds.length<2||seconds.length>6||!Number.isFinite(duration)||duration<=0||duration>2||seconds.some(n=>!Number.isFinite(n)||n<=duration*2))throw new Error('叠化时长须小于每段时长的一半，单次最多处理六段');
  const graph=[];
  seconds.forEach((n,i)=>{graph.push(`[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);graph.push(`[${i}:a]atrim=duration=${n},asetpts=PTS-STARTPTS[a${i}]`)});
  let end=seconds[0],video='v0',audio='a0';
  for(let i=1;i<seconds.length;i++){graph.push(`[${video}][v${i}]xfade=transition=fade:duration=${duration}:offset=${Number((end-duration).toFixed(6))}[xv${i}]`);graph.push(`[${audio}][a${i}]acrossfade=d=${duration}:c1=tri:c2=tri[xa${i}]`);end+=seconds[i]-duration;video=`xv${i}`;audio=`xa${i}`}
  return {filter:graph.join(';'),video:`[${video}]`,audio:`[${audio}]`,duration:end};
}
module.exports={crossfadeGraph};
