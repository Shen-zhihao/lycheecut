import {useEffect,useState} from 'react';
import {elapsedText} from '../smartEditApply';
export default function ElapsedTime({start,end}:{start:number|null;end:number|null}){
 const[now,setNow]=useState(Date.now());
 useEffect(()=>{if(!start||end)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[start,end]);
 return start?<time className="elapsed-time mono" aria-label="已用时间" title="已用时间">{elapsedText(start,end??now)}</time>:null;
}
