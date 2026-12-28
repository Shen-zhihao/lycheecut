import {Selector} from './ui';
export interface MenuOption{value:string;label:string;detail?:string;disabled?:boolean}
export default function SelectMenu({value,options,onChange,placeholder='请选择',label='',searchable=false,disabled=false,width,hideLabel=true}:{value:string;options:MenuOption[];onChange:(value:string)=>void;placeholder?:string;label?:string;searchable?:boolean;disabled?:boolean;width?:number;hideLabel?:boolean}){
  return <Selector label={label} hideLabel={hideLabel} width={width} value={value} options={options.map(o=>({...o,description:o.detail}))} onChange={onChange} placeholder={placeholder} searchable={searchable} disabled={disabled}/>;
}
