// The native bridge and renderer both require contiguous, unpadded clip numbers.
export function concatSlots<T>(clips:readonly T[]) {
 if(clips.length<1||clips.length>100)throw Error('拼接需要 1 至 100 个口播片段。');
 return clips.map((clip,index)=>({clip,index,slot:'clip'+(index+1)}));
}
