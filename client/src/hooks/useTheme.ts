import { useState, useEffect } from 'react';
export type Theme = 'light' | 'dark' | 'sunrise';
export const themes: Theme[] = ['light', 'sunrise', 'dark'];
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('likeai.theme');
    return saved === 'dark' || saved === 'sunrise' ? saved : 'light';
  });
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('likeai.theme', theme); }, [theme]);
  return { theme, setTheme };
}
