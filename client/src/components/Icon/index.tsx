// 编辑器共用的线条图标和插画入口。
import { illustrations } from './illustrations';
import './style.css';

const paths: Record<string, string> = {
  heart:
    '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
  message:
    '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.9-5.5a9 9 0 0 1-.9-4A8.5 8.5 0 0 1 12.5 3h.5a8.5 8.5 0 0 1 8 8v.5Z"/>',
  share: '<path d="m15 3 6 6-6 6V11c-6 0-9 3-12 8 0-8 4-12 12-12Z"/>',
  bookmark: '<path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z"/>',
  trend: '<path d="M3 3v18h18M6 15l4-4 4 3 6-8"/>',
  flame:
    '<path d="M12.5 2c1 5-3.5 6.5-3.5 10 0 .8.2 1.5.7 2.1-2.1-.7-3.2-2.3-3.1-4.4C4.9 11.5 4 13.4 4 15.6a8 8 0 0 0 16 0c0-3.8-2-6.3-4.1-8.5.2 2-1 3-1.8 3.5.4-3.2-.2-5.8-1.6-8.6Z"/>',
  upscale: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m8 13 4-4 4 4M12 9v7"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  pause: '<path d="M9 5v14M15 5v14"/>',
  shield: '<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/><path d="m8.5 12 2.3 2.3 4.7-4.6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4M12 17h.01"/>',
  video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3z"/>',
  home: '<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.2 8.2 20 20M8.2 15.8 20 4"/>',
  box: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.1-1.2L14 3h-4l-.4 2.7a7 7 0 0 0-2.1 1.2l-2.4-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.4-1a7 7 0 0 0 2.1 1.2L10 21h4l.4-2.7a7 7 0 0 0 2.1-1.2l2.4 1 2-3.4-2-1.5c.07-.4.1-.8.1-1.2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  trackLocked:
    '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3"/>',
  trackUnlocked:
    '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0M12 14v3"/>',
  prevEdit: '<path d="M4 5v14M20 5v14L8 12Z" fill="currentColor"/>',
  nextEdit: '<path d="M20 5v14M4 5v14l12-7Z" fill="currentColor"/>',
  frameLeft: '<path d="M16.5 5 8 12l8.5 7"/>',
  frameRight: '<path d="m7.5 5 8.5 7-8.5 7"/>',
  prev: '<path d="M19 5v14L9 12zM5 5v14"/>',
  next: '<path d="M5 5v14l10-7zM19 5v14"/>',
  eye: '<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="m3 3 18 18M9 5q7-2 13 7l-3 4m-3 2Q8 22 2 12l3.5-4.5M10 10a3 3 0 0 0 4 4"/>',
  link: '<path d="m10 13 4-4m-6 1-3 3a4 4 0 0 0 6 6l3-3m2-2 3-3a4 4 0 0 0-6-6l-3 3"/>',
  magnet: '<path d="M4 4h5v10a3 3 0 0 0 6 0V4h5v10a8 8 0 0 1-16 0zM4 9h5m6 0h5"/>',
  mixer:
    '<path d="M5 3v3m0 4v11M12 3v11m0 4v3M19 3v5m0 4v9"/><rect x="3" y="6" width="4" height="4" rx="1"/><rect x="10" y="14" width="4" height="4" rx="1"/><rect x="17" y="8" width="4" height="4" rx="1"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/>',
  volumeMuted: '<path d="M11 5 6 9H3v6h3l5 4zM16 9l5 6m0-6-5 6"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  alert: '<path d="M12 4 2.5 20h19zM12 10v4M12 17h.01"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.3L3 9M3 4v5h5M4 13a8 8 0 0 0 14.3 4.3L21 15M21 20v-5h-5"/>',
  chart: '<path d="M5 19V9m7 10V5m7 14v-7"/><path d="M3 19h18"/>',
  spark: '<path d="M12 3l1.9 5.6L19.5 11l-5.6 2.4L12 19l-1.9-5.6L4.5 11l5.6-2.4z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  file: '<path d="M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',
  undo: '<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>',
  split: '<path d="M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
  chevR: '<path d="m9 6 6 6-6 6"/>',
  chevD: '<path d="m6 9 6 6 6-6"/>',
  min: '<path d="M5 12h14"/>',
  max: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 5 1.5A9 9 0 1 0 17 20"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  cpu: '<path d="M4 18V6M9 18v-7M14 18V9M19 18v-4"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  logout: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
  login: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M14 8l4 4-4 4M18 12H8"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>',
};
export default function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const illustration = illustrations.get(name);
  if (illustration)
    return (
      <svg
        className="illustrated-icon"
        data-illustration={name}
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="2" width="60" height="60" rx="17" fill="var(--accent-soft)" stroke="none" />
        {illustration}
      </svg>
    );

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: paths[name] || paths.file }}
    />
  );
}
