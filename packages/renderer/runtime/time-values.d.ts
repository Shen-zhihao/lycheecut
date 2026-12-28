interface CanvasSpec { width: number; height: number; fps: number }
interface Manifest { id: string; canvas?: CanvasSpec; params: { key: string; label: string; type: string }[] }
export function timeSeconds(value: unknown): number;
export function inspectTemplateTimes(manifest: Manifest, input: Record<string, unknown>): { params: Record<string, unknown>; errors: string[] };
export function normalizeTemplateTimes(manifest: Manifest, input: Record<string, unknown>): Record<string, unknown>;
export function resolveTemplateCanvas(manifest: Manifest, params?: Record<string, unknown>): CanvasSpec;
