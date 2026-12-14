import Link from 'next/link';
import { Panel } from '@/components/ui/panel';
import { listEmployees, getPeopleGaps } from '@/lib/api-employees';
import type { OverviewCardProps } from './types';

export async function PeopleDeskCard(props: OverviewCardProps): Promise<React.ReactNode> {
  let joining: number;
  let gapsToFix: number;
  try {
    const [onboarding, gaps] = await Promise.all([
      listEmployees(props.session, { status: ['onboarding'], limit: 1, offset: 0 }),
      getPeopleGaps(props.session),
    ]);
    joining = onboarding.total;
    gapsToFix = gaps.gaps.length;
  } catch {
    return null;
  }
  return (
    <Panel title="People desk">
      <ul>
        <li>
          <Link href="/people?status=onboarding">{joining} joining</Link>
        </li>
        <li>
          <Link href="/people/gaps">{gapsToFix} gaps to fix</Link>
        </li>
      </ul>
    </Panel>
  );
}
