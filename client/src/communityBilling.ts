export type BillingSource = 'tool_original' | 'community';
export const communityDirectLabel = '社区积分（UStori 直连）';

const sourceObservers = new Set<(source?: BillingSource) => void>();

export function publishBillingSource(source?: BillingSource) {
  for (const observe of sourceObservers) observe(source);
}

export function subscribeBillingSource(observe: (source?: BillingSource) => void) {
  sourceObservers.add(observe);
  return () => { sourceObservers.delete(observe); };
}
