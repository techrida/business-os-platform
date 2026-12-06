import { Badge } from './badge';

export interface ExampleBadgeProps {
  /** True once an accountant signed the configuration off: the badge is not drawn. */
  reviewed?: boolean;
}

/** The mark on a row an accountant has not signed off (Finance, P7). */
export function ExampleBadge({ reviewed = false }: ExampleBadgeProps) {
  if (reviewed) return null;
  return <Badge tone="warning">Example</Badge>;
}
