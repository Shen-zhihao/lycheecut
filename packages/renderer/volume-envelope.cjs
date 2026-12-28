/** 仅精简 MLT 的音量动画；速度/时间映射不经过本模块。 */
const MAX_ERROR_DB = 0.0001;

function compactVolumeKeys(keys, {pinnedFrames=[]}={}) {
  if (!Array.isArray(keys) || keys.length > 108001) throw Error('音量关键点数量无效');
  const points=keys.map((text,i)=>{
    const match=typeof text==='string'&&/^(\d+)=(-?\d+(?:\.\d+)?)dB$/.exec(text);
    if(!match)throw Error('音量关键点格式无效');
    const x=Number(match[1]),y=Number(match[2]);
    if(!Number.isSafeInteger(x)||!Number.isFinite(y))throw Error('音量关键点数值无效');
    return {x,y,text};
  });
  if(points.some((p,i)=>i&&p.x<=points[i-1].x))throw Error('音量关键点须按时间递增');
  if(points.length<3)return [...keys];

  const frames=new Set(pinnedFrames.filter(Number.isSafeInteger));
  const keep=new Set([0,points.length-1]);
  for(let i=1;i<points.length-1;i++){
    const before=points[i].y-points[i-1].y,after=points[i+1].y-points[i].y;
    // 保留静音平台边缘与极值；平台内部可合并，不能桥接而使静音抬升。
    if(frames.has(points[i].x)||before*after<0||(before===0)!==(after===0))keep.add(i);
  }
  const anchors=[...keep].sort((a,b)=>a-b),pending=[];
  for(let i=1;i<anchors.length;i++)pending.push([anchors[i-1],anchors[i]]);
  // MLT 在保留点间仍做连续线性插值。只要所有原关键点的 dB 误差有界，
  // 两条分段线性包络之间的误差也有界；不抽样检查、不改为阶梯音量。
  while(pending.length){
    const [a,b]=pending.pop();let error=0,split=-1;
    for(let i=a+1;i<b;i++){
      const value=points[a].y+(points[b].y-points[a].y)*(points[i].x-points[a].x)/(points[b].x-points[a].x);
      const delta=Math.abs(value-points[i].y);if(delta>error){error=delta;split=i;}
    }
    if(error>MAX_ERROR_DB){keep.add(split);pending.push([a,split],[split,b]);}
  }
  // 原始节点值逐字保留，包含用户控制点、淡入淡出连接点及端点。
  return [...keep].sort((a,b)=>a-b).map(i=>points[i].text);
}

module.exports={MAX_ERROR_DB,compactVolumeKeys};
