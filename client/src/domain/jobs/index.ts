export function isJobProcessing({ status, stage }: { status: string; stage?: string }): boolean {
  // A talking batch stays submitted while paused or waiting for storyboard review.
  return stage !== 'paused' && stage !== 'frame_review' &&
    ['submitting', 'submitted', 'running', 'cancelling'].includes(status);
}
