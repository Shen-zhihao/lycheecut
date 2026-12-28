import type {ReactNode} from 'react';
import {Toolbar} from './ui';
import './ImageEditorFooter.css';

export default function ImageEditorFooter({settings,tools,leading,children}:{
    settings?:ReactNode;
    tools?:ReactNode;
    leading?:ReactNode;
    children?:ReactNode;
}) {
    return <div className="image-editor-footer">
        {settings&&<Toolbar className="image-editor-settings">{settings}</Toolbar>}
        {(leading||tools||children)&&<Toolbar className="image-editor-commands">
            {leading&&<Toolbar className="image-editor-leading">{leading}</Toolbar>}
            {(tools||children)&&<Toolbar className="image-editor-actions">{tools}{children}</Toolbar>}
        </Toolbar>}
    </div>;
}
