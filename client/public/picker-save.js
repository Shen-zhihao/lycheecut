(() => {
 const button=document.getElementById('save'),caption=button.querySelector('span');
 const invoke=(action,extra={})=>window.__TAURI__.core.invoke('picker_control',{action,...extra});
 let drag=null,suppressClick=false,moving=false,pending=null,timer;
 function feedback(message){clearTimeout(timer);caption.textContent=String(message);timer=setTimeout(()=>caption.textContent='保存当前作品',1800)}
 async function flush(){
  if(moving)return;moving=true;
  try{while(pending){const p=pending;pending=null;const [x,y]=await p.origin;await invoke('move',{x:x+p.dx,y:y+p.dy})}}
  catch{feedback('移动失败')}finally{moving=false}
 }
 button.addEventListener('pointerdown',e=>{
  if(e.button!==0||!e.isPrimary)return;
  suppressClick=false;button.setPointerCapture(e.pointerId);
  const origin=invoke('position');origin.catch(()=>{});
  drag={pointer:e.pointerId,x:e.screenX,y:e.screenY,origin,moved:false};
 });
 button.addEventListener('pointermove',e=>{
  if(!drag||drag.pointer!==e.pointerId)return;
  const dx=e.screenX-drag.x,dy=e.screenY-drag.y;
  if(!drag.moved&&Math.hypot(dx,dy)<5)return;
  drag.moved=true;pending={origin:drag.origin,dx,dy};void flush();
 });
 button.addEventListener('pointerup',e=>{if(drag?.pointer===e.pointerId){suppressClick=drag.moved;drag=null}});
 button.addEventListener('lostpointercapture',()=>{if(drag){suppressClick=true;drag=null}});
 button.addEventListener('click',async e=>{if(suppressClick&&e.detail!==0){suppressClick=false;return}try{await invoke('save')}catch(err){feedback(err)}});
})();
