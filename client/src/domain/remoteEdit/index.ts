export function sameInstant(left: unknown, right: unknown) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  return Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime === rightTime;
}

export function sharedRevisionCheck(read: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= read().finally(() => { pending = undefined; });
    return pending;
  };
}
