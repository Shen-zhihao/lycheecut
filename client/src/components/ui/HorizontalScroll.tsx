import {forwardRef,useEffect,useImperativeHandle,useRef,type HTMLAttributes} from 'react';

export type HorizontalScrollProps = Omit<HTMLAttributes<HTMLDivElement>,'onWheel'> & {wheelToHorizontal?:boolean};

export const HorizontalScroll=forwardRef<HTMLDivElement,HorizontalScrollProps>(function HorizontalScroll({children,className='',tabIndex=0,wheelToHorizontal=true,...props},forwardedRef){
    const root=useRef<HTMLDivElement>(null);
    useImperativeHandle(forwardedRef,()=>root.current!,[]);
    useEffect(()=>{
        const node=root.current;
        if(!node||!wheelToHorizontal)return;
        function wheel(event:WheelEvent){
            // Keep browser zoom, modifier gestures and native horizontal trackpad input intact.
            if(event.defaultPrevented||!event.cancelable||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.deltaX!==0||event.deltaY===0)return;
            const target=event.target instanceof Element?event.target:null;
            if(target?.closest('textarea,select,input,[contenteditable="true"]'))return;
            const max=node!.scrollWidth-node!.clientWidth;
            if(max<=1)return;
            const unit=event.deltaMode===1?(parseFloat(getComputedStyle(node!).lineHeight)||16):event.deltaMode===2?node!.clientWidth:1;
            const current=node!.scrollLeft,next=Math.max(0,Math.min(max,current+event.deltaY*unit));
            // At either edge, leave the wheel event to the surrounding vertical scroll area.
            if(Math.abs(next-current)<.5)return;
            event.preventDefault();
            node!.scrollLeft=next;
        }
        node.addEventListener('wheel',wheel,{passive:false});
        return()=>node.removeEventListener('wheel',wheel);
    },[wheelToHorizontal]);
    return <div {...props} ref={root} tabIndex={tabIndex} className={'ui-horizontal-scroll '+className}>{children}</div>;
});
