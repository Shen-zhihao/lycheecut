import {createContext,useContext,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

export const TaskDetailToolbar = createContext<HTMLElement|null>(null);

export function TaskDetailActions({children}:{children:ReactNode}){
 const toolbar=useContext(TaskDetailToolbar);
 return toolbar?createPortal(children,toolbar):children;
}
