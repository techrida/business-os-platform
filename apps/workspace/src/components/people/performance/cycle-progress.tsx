import type { PerformanceReviewStatus } from '@bos/contracts';

// How far the reviews of a cycle are (P7 unit H24): one line per review status that has any. Server-safe.

export function CycleProgress(_props: {
  progress: Record<PerformanceReviewStatus, number>;
}): React.JSX.Element {
  throw new Error('not implemented');
}
