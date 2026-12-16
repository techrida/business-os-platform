import type { OverviewCardProps } from './types';

export async function FinishSetupCard({
  session,
}: OverviewCardProps): Promise<React.JSX.Element | null> {
  void session;
  throw new Error('not implemented');
}
