type Issue = 'response-incomplete' | 'project-shape' | 'talking-render' | 'ai-chat-render' | 'window-error' | 'unhandled-rejection';
const recent = new Map<Issue, number>();

// Never send exception text, project data, DOM contents or request URLs to the log.
export function recordUIIssue(category: Issue, error?: unknown) {
  const core = window.__TAURI__?.core;
  const now = Date.now();
  if (!core || now - (recent.get(category) ?? 0) < 10_000) return;
  recent.set(category, now);
  const frames = error instanceof Error
    ? Array.from((error.stack || '').matchAll(/\/assets\/([A-Za-z0-9_-]{1,80}\.js:\d+:\d+)/g), m => m[1]).slice(0, 4)
    : [];
  void core.invoke('record_ui_issue', { category, frames }).catch(() => { });
}
