import {HelpTip} from './ui';
export default function FieldHelp({label,lines}:{label:string;lines:string[]}){
  return <HelpTip label={`查看${label}说明`}>{lines.map((line,i)=><p key={i}>{line}</p>)}</HelpTip>;
}
