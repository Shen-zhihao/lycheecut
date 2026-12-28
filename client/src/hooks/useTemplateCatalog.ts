import {useEffect, useState} from 'react';
import {request, safeMessage} from '../api';
import type {CatalogTemplate} from '../templates';

export function useTemplateCatalog(base: string, token: string, active: boolean) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{source: string; items: CatalogTemplate[] | null; loading: boolean; error: string}>({source: '', items: null, loading: false, error: ''});
  const source = JSON.stringify([base, token, active, revision]);
  useEffect(() => {
    let live = true;
    setState({source, items: null, loading: Boolean(token && active), error: ''});
    if (token && active) {
      void request<{items: CatalogTemplate[]}>(base, token, '/templates').then(result => {
        if (live) setState({source, items: result.items, loading: false, error: ''});
      }).catch(error => {
        if (live) setState({source, items: null, loading: false, error: safeMessage(error)});
      });
    }
    return () => { live = false; };
  }, [base, token, active, source]);
  useEffect(() => {
    if (!active || !token) return;
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [active, token]);
  return {
    ...(state.source === source ? state : {items: null, loading: Boolean(token && active), error: ''}),
    reload: () => setRevision(value => value + 1),
  };
}
