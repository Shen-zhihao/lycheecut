// Editor-only decoration. It follows the actual slot element and is never
// enabled in export mode, regardless of any requested editor state.
export function paintEditGuides({ document, slots, mode, hostControls, enabled }) {
  document.querySelectorAll('.lk-edit-guide').forEach(node => node.remove());
  if (mode !== 'preview' || !hostControls || !enabled) return;
  for (const slot of slots) {
    const guide=document.createElement('div');guide.className='lk-edit-guide';
    const label=document.createElement('span');label.textContent='取景范围 · 辅助';
    guide.appendChild(label);slot.appendChild(guide);
  }
}
