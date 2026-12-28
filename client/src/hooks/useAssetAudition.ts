import {useCallback,useEffect,useRef,useState} from 'react';
import {apiUrl,safeMessage} from '../api';
export default function useAssetAudition(base:string,token:string,scope:string){
 const live=useRef(0),entry=useRef<{audio?:HTMLAudioElement;url?:string;abort?:AbortController}>({}),[id,setId]=useState(''),[error,setError]=useState('');
 const stop=useCallback(()=>{++live.current;const v=entry.current;v.abort?.abort();if(v.audio){v.audio.onended=null;v.audio.onerror=null;v.audio.pause();v.audio.removeAttribute('src');v.audio.load()}if(v.url)URL.revokeObjectURL(v.url);entry.current={};setId('')},[]);
 useEffect(()=>{setError('');return stop},[base,token,scope,stop]);
 async function play(asset:string){stop();if(!asset)return;const n=live.current;const abort=new AbortController();entry.current={abort};setId(asset);setError('');
  try{const r=await fetch(apiUrl(base,'/assets/'+encodeURIComponent(asset)+'/content'),{headers:{Authorization:'Bearer '+token},signal:abort.signal});if(!r.ok)throw Error('无法读取这条音频');const blob=await r.blob();if(n!==live.current)return;
   const url=URL.createObjectURL(blob),audio=new Audio(url);entry.current={audio,url};audio.onended=()=>{if(n===live.current)stop()};audio.onerror=()=>{if(n===live.current){stop();setError('无法播放这条音频')}};await audio.play();
  }catch(e){if(n===live.current){stop();setError(safeMessage(e))}}
 }
 return {id,error,play,stop,toggle:(asset:string)=>id===asset?stop():void play(asset)};
}
