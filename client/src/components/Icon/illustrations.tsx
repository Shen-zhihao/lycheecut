import type { ReactNode } from 'react';

export const illustrations = new Map<string, ReactNode>([
  ['talking-creation', <>
    <rect x="23" y="12" width="15" height="26" rx="7.5" fill="var(--paper)" />
    <path d="M17 32v1a13.5 13.5 0 0 0 27 0v-1M30.5 46.5V53M25 53h11" />
    <path d="M27.5 23h6m-6 5.5h6" stroke="var(--primary)" strokeWidth="2.5" />
    <rect x="45" y="19" width="3.2" height="8" rx="1.6" fill="var(--primary)" stroke="none" data-icon-motion="wave" />
    <rect x="51" y="20" width="3.2" height="6" rx="1.6" fill="var(--primary)" stroke="none" data-icon-motion="wave" data-icon-delay="1" />
  </>],
  ['smart-edit', <>
    <rect x="12" y="15" width="40" height="33" rx="7" fill="var(--paper)" />
    <path d="M13 26h38" strokeWidth="2.5" />
    <g fill="currentColor" stroke="none">
      <circle cx="18.5" cy="20.7" r="1.4" />
      <circle cx="23.2" cy="20.7" r="1.4" />
    </g>
    <rect x="18" y="32" width="12" height="8" rx="2.4" fill="var(--primary)" stroke="none" data-icon-motion="clip-left" />
    <rect x="34" y="32" width="12" height="8" rx="2.4" fill="currentColor" stroke="none" data-icon-motion="clip-right" />
    <path d="M32 30v13" stroke="var(--primary)" strokeWidth="1.7" opacity=".35" data-icon-motion="cut" />
  </>],
  ['video-upscale', <>
    <rect x="13" y="17" width="38" height="30" rx="6" fill="var(--paper)" />
    <path d="M28.5 26.4a1.05 1.05 0 0 0-1.6.89v9.4c0 .82.91 1.33 1.6.89l7.3-4.7a1.05 1.05 0 0 0 0-1.78z" fill="currentColor" stroke="none" />
    <g stroke="var(--primary)" strokeWidth="3.4">
      <path d="M11 23v-8h8" data-icon-motion="frame-start" />
      <path d="M53 41v8h-8" data-icon-motion="frame-end" />
    </g>
  </>],
  ['inspiration-library', <>
    <g data-icon-motion="bookmark">
      <rect x="24" y="11" width="23" height="30" rx="5" fill="var(--paper)" stroke="var(--primary)" transform="rotate(14 35 26)" />
    </g>
    <rect x="15" y="18" width="29" height="34" rx="6" fill="var(--paper)" />
    <path d="M23 26h13v15l-6.5-4-6.5 4z" fill="var(--primary)" stroke="none" />
  </>],
  ['chat-welcome', <>
    <path d="M38 23h8a8 8 0 0 1 8 8v11a6 6 0 0 1-6 6h-3v5l-7-5h-9" stroke="var(--primary)" strokeWidth="3.4" />
    <path d="M18 13h22a8 8 0 0 1 8 8v10a8 8 0 0 1-8 8H27l-9 6v-6a8 8 0 0 1-8-8V21a8 8 0 0 1 8-8z" fill="var(--paper)" />
    <g fill="var(--primary)" stroke="none">
      <circle cx="21" cy="26" r="2" data-icon-motion="typing" />
      <circle cx="29" cy="26" r="2" data-icon-motion="typing" data-icon-delay="1" />
      <circle cx="37" cy="26" r="2" data-icon-motion="typing" data-icon-delay="2" />
    </g>
  </>],
]);
