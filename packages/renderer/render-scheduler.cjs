/** 渲染页面与编码会话分开预算；只保留有界的在途帧，按帧号顺序写入。 */
const MAX_RENDER_WORKERS = 8;
function renderGroups(frames, renderWorkers, encoderWorkers = 2) {
  if (![frames,renderWorkers,encoderWorkers].every(Number.isSafeInteger) || frames < 1 || renderWorkers < 1 || renderWorkers > MAX_RENDER_WORKERS || encoderWorkers < 1)
    throw new Error('渲染并行预算无效');
  const pages = Math.min(renderWorkers,frames), encoders = Math.min(encoderWorkers,pages);
  return Array.from({length:encoders}, (_,index) => {
    const pageStart=Math.floor(index*pages/encoders),pageEnd=Math.floor((index+1)*pages/encoders);
    return { encoder:index, first:Math.floor(pageStart*frames/pages), endExclusive:Math.floor(pageEnd*frames/pages), pages:Array.from({length:pageEnd-pageStart},(_,i)=>pageStart+i) };
  });
}

async function captureInOrder({ first, endExclusive, pages, capture, consume, signal }) {
  const pending = new Map();
  function schedule(page,n) {
    const promise = Promise.resolve().then(()=>{signal?.throwIfAborted();return capture(page,n,pages.length);});
    promise.catch(()=>{});pending.set(page,promise);
  }
  pages.forEach((page,index)=>{if(first+index<endExclusive)schedule(page,first+index);});
  for(let n=first;n<endExclusive;n++) {
    signal?.throwIfAborted();
    const page=pages[(n-first)%pages.length], value=await pending.get(page);
    pending.delete(page);
    // 当前Buffer已独立持有，可以与编码管道写入重叠准备该页面的下一帧。
    if(n+pages.length<endExclusive)schedule(page,n+pages.length);
    await consume(n,page,value);
  }
}

async function selectRenderWorkers({ maxWorkers, frames, fps, capture, signal, now = () => performance.now() }) {
  if(maxWorkers<2 || frames<Math.max(fps*20,maxWorkers*24)) return {workers:Math.min(maxWorkers,frames),reason:'small-budget-or-clip',trials:[]};
  const counts=Array.from({length:maxWorkers-1},(_,i)=>i+2),trials=[];
  const batch=Math.min(24,Math.floor(frames/2));
  for(const workers of counts) {
    const groups=renderGroups(frames,workers,2);
    // 按真实编码分组预热/试跑；不同页面通常处理相隔较远的素材，不能全部拿同一秒测。
    await Promise.all(groups.flatMap(group=>group.pages.map((page,i)=>capture(page,group.first+i,group.pages.length))));
    const times=[];
    for(const fraction of [0,.5]) {
      const start=now();
      await Promise.all(groups.map(group=>{
        const count=Math.floor(batch*group.pages.length/workers);
        const first=group.first+Math.floor((group.endExclusive-group.first-count)*fraction);
        return captureInOrder({first,endExclusive:first+count,pages:group.pages,capture,consume:async()=>{},signal});
      }));
      times.push(now()-start);
    }
    trials.push({workers,frames:batch*2,totalMs:times.reduce((a,b)=>a+b,0)});
  }
  return {workers:chooseRenderWorkers(trials),reason:'sampled-throughput-with-10-percent-margin',trials};
}
function chooseRenderWorkers(trials) {
  const valid=trials.filter(t=>Number.isInteger(t.workers)&&t.workers>=1&&t.workers<=MAX_RENDER_WORKERS&&Number.isFinite(t.totalMs)&&t.totalMs>0).sort((a,b)=>a.workers-b.workers);
  if(!valid.length)throw new Error('并行采样未取得有效耗时');
  let selected=valid[0];for(const trial of valid.slice(1))if(trial.totalMs<selected.totalMs*.9)selected=trial;
  return selected.workers;
}
module.exports={renderGroups,captureInOrder,selectRenderWorkers,chooseRenderWorkers,MAX_RENDER_WORKERS};
