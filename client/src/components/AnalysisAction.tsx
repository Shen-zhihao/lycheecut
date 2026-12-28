import {HelpTip} from './ui';
import {BusyButton} from './Loading';
import ElapsedTime from './ElapsedTime';
export default function AnalysisAction({disabled,label,maxCalls,start,end,execute}:{disabled:boolean;label:string;maxCalls:number;start:number|null;end:number|null;execute:()=>Promise<unknown>}){
 return <div className="flow-action"><HelpTip label="查看请求说明">本次最多 {maxCalls} 次请求，不代表固定扣费次数；具体费用由所选模型实际调用决定。平台返回的请求标识将保留以便对照。</HelpTip><ElapsedTime start={start} end={end}/><BusyButton className="button primary" disabled={disabled} onClick={execute}>{label}</BusyButton></div>;
}
