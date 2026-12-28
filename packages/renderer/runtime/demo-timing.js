// Fast overview only. Project time, animation code and exported duration are untouched.
export function demoTiming(contentDuration, enabled, templateId) {
  // Slot templates have no source media in a demo. Their neutral content ends
  // much earlier than the manifest's fallback video length.
  if (enabled) contentDuration = { 'pip-lineart': 16, 'talking-notes': 20, 'talking-chapters': 30, 'talking-card': 21, 'multicam-talk': 12, 'word-captions': 6 }[templateId] || contentDuration;
  const duration = enabled ? Math.min(12, contentDuration) : contentDuration;
  return { duration, contentDuration, contentTime: time => enabled ? Math.max(0, Math.min(duration, time)) / duration * contentDuration : time };
}
