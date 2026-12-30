// 桌面编辑器和共享渲染器使用同一份帧区间及画布百分比契约。
export type GraphicMotionPoint = { frame: number; x: number; y: number };
type GraphicTiming = {
  id: string;
  start: number;
  duration: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  disabled?: boolean;
  entrance?: 'fade' | 'rise';
  exit?: 'fade' | 'rise';
  motionFrames?: number;
  motionPath?: GraphicMotionPoint[];
  parentId?: string;
  parentAnchor?: { x: number; y: number };
};

export type TimelineGraphic = GraphicTiming &
  (
    | {
        kind: 'text';
        text: string;
        color: string;
        fontSize: number;
        align: 'left' | 'center' | 'right';
        background?: string;
      }
    | { kind: 'shape'; shape: 'rectangle' | 'ellipse'; color: string }
    | { kind: 'image'; asset: string }
  );

export function validateGraphics(value: unknown, fps: number): TimelineGraphic[];
export function graphicEnd(graphics?: readonly TimelineGraphic[]): number;
export function graphicMotionFrames(graphic: TimelineGraphic): number;
export function graphicPose(
  graphics: readonly TimelineGraphic[],
  layer: TimelineGraphic,
  frame: number
): { x: number; y: number; opacity: number; disabled: boolean };
export function resolveGraphic(graphics: readonly TimelineGraphic[], layer: TimelineGraphic): TimelineGraphic;
export function bindGraphic(
  graphics: readonly TimelineGraphic[],
  layer: TimelineGraphic,
  parentId: string | undefined,
  frame: number
): TimelineGraphic;

export function motionAt(
  path: readonly GraphicMotionPoint[] | undefined,
  frame: number
): { x: number; y: number };
export function sliceMotion(
  path: readonly GraphicMotionPoint[],
  from: number,
  length: number
): GraphicMotionPoint[];
