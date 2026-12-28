import React from 'react';
import ReactDOM from 'react-dom/client';
import { BootScreen } from './components/Loading';
import './style.css';
import {recordUIIssue} from './uiDiagnostics';
window.addEventListener('error',event=>{if(event.error)recordUIIssue('window-error',event.error)});
window.addEventListener('unhandledrejection',event=>recordUIIssue('unhandled-rejection',event.reason));
const App = React.lazy(() => import('./App'));
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode>
  <React.Suspense fallback={<BootScreen />}><App /></React.Suspense>
</React.StrictMode>);
