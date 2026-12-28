// 指针使用绝对位置，原点小范围吸附为原速/原音量；不叠加旧点的插值。
export function timingPadValues(x:number,y:number){
  const snap=(n:number)=>Math.abs(n-.5)<.02?.5:Math.max(0,Math.min(1,n));
  return {gain:snap(x)*2,speed:2**((.5-snap(y))*4)};
}
