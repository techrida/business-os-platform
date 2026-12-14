import { StatCard } from '@/components/ui/stat-card';
import { getLeaveOverview } from '@/lib/api-leave';
import type { OverviewCardProps } from './types';

export async function OnLeaveTodayCard(props: OverviewCardProps): Promise<React.ReactNode> {
  let value: number | null;
  try {
    value = (await getLeaveOverview(props.session)).onLeaveToday;
  } catch {
    return null;
  }
  return value === null ? null : (
    <StatCard label="People on leave today" value={value} icon="briefcase" />
  );
}
export async function TeamLeaveCard(props: OverviewCardProps): Promise<React.ReactNode> {
  let value: number | null;
  try {
    value = (await getLeaveOverview(props.session)).teamLeaveNext14Days;
  } catch {
    return null;
  }
  return value === null ? null : (
    <StatCard label="Team leave in the next 14 days" value={value} icon="briefcase" />
  );
}
