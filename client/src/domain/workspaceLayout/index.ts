// 工作区布局领域模型。布局只控制面板显示和宽度，不保存任何工程内容。
export type WorkspacePanelId = 'media' | 'transcript' | 'properties' | 'timeline' | 'ai';
export type WorkspaceLayout = {
  version: 1;
  focus: WorkspacePanelId | null;
  panels: Record<WorkspacePanelId, { visible: boolean; width: number }>;
};

const panels: WorkspacePanelId[] = ['media', 'transcript', 'properties', 'timeline', 'ai'];
const widths: Record<WorkspacePanelId, number> = {
  media: 292,
  transcript: 292,
  properties: 292,
  timeline: 288,
  ai: 430,
};
const defaults = (narrow: boolean): WorkspaceLayout => ({
  version: 1,
  focus: null,
  panels: {
    media: { visible: !narrow, width: widths.media },
    transcript: { visible: false, width: widths.transcript },
    properties: { visible: !narrow, width: widths.properties },
    timeline: { visible: true, width: widths.timeline },
    ai: { visible: false, width: widths.ai },
  },
});

export function defaultWorkspaceLayout(viewportWidth = 1180) {
  return defaults(viewportWidth < 980);
}

export function normalizeWorkspaceLayout(value: unknown, viewportWidth = 1180): WorkspaceLayout {
  const base = defaults(viewportWidth < 980);
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return base;
    }
  }
  if (!value || typeof value !== 'object') return base;
  const record = value as Record<string, unknown>;
  const inputPanels =
    record.panels && typeof record.panels === 'object' ? (record.panels as Record<string, unknown>) : {};
  for (const id of panels) {
    const input = inputPanels[id];
    if (!input || typeof input !== 'object') continue;
    const item = input as Record<string, unknown>;
    const width =
      typeof item.width === 'number' && Number.isFinite(item.width)
        ? Math.max(id === 'timeline' ? 170 : 240, Math.min(960, item.width))
        : base.panels[id].width;
    base.panels[id] = { width, visible: item.visible !== false };
  }
  const focus =
    typeof record.focus === 'string' && panels.includes(record.focus as WorkspacePanelId)
      ? (record.focus as WorkspacePanelId)
      : null;
  return focus ? focusWorkspacePanel({ ...base, focus }, focus) : base;
}

export function toggleWorkspacePanel(layout: WorkspaceLayout, id: WorkspacePanelId): WorkspaceLayout {
  return {
    ...layout,
    focus: null,
    panels: { ...layout.panels, [id]: { ...layout.panels[id], visible: !layout.panels[id].visible } },
  };
}

export function focusWorkspacePanel(layout: WorkspaceLayout, id: WorkspacePanelId | null): WorkspaceLayout {
  if (!id) {
    return {
      ...layout,
      focus: null,
      panels: Object.fromEntries(
        panels.map((panel) => [
          panel,
          {
            ...layout.panels[panel],
            visible:
              panel === 'timeline' || panel === 'media' || panel === 'properties'
                ? true
                : layout.panels[panel].visible,
          },
        ])
      ) as WorkspaceLayout['panels'],
    };
  }
  return {
    ...layout,
    focus: id,
    panels: Object.fromEntries(
      panels.map((panel) => [panel, { ...layout.panels[panel], visible: panel === id }])
    ) as WorkspaceLayout['panels'],
  };
}
