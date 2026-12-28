import type {ReactNode} from 'react';
import {FormDialog} from './ui';
// 既有业务入口仅作参数适配，焦点/关闭/布局统一归公共组件。
export default function Dialog({title,children,actions,onClose,wide=false,toolbar,compact=false,closeDisabled=false,trackChanges=true,saveDraft,className,height}:{height?:'viewport'|'content';className?:string;title:string;children:ReactNode;actions?:ReactNode;onClose:()=>void;wide?:boolean;toolbar?:ReactNode;compact?:boolean;closeDisabled?:boolean;trackChanges?:boolean;saveDraft?:()=>Promise<unknown>}){
  return <FormDialog height={height} className={className} title={title} trackChanges={trackChanges} saveDraft={saveDraft} closeDisabled={closeDisabled} actions={actions} onClose={onClose} size={compact?'compact':wide?'wide':'normal'} tabs={toolbar}>{children}</FormDialog>;
}
