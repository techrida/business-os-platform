'use client';
import { usePathname } from 'next/navigation';
import { TabNav } from '@/components/ui/tab-nav';
const tabs = [
  ['Overview', ''],
  ['Board', '/board'],
  ['Milestones', '/milestones'],
  ['Cycles', '/cycles'],
  ['Budget', '/budget'],
  ['Change Requests', '/change-requests'],
  ['UAT', '/uat'],
  ['Closure', '/closure'],
] as const;
export function ProjectTabs({ id }: { id: string }) {
  const pathname = usePathname();
  const items = tabs.map(([label, suffix]) => ({ label, href: `/projects/${id}${suffix}` }));
  const active = [...items]
    .reverse()
    .find(
      (item) =>
        pathname === item.href ||
        (item.href !== items[0]?.href && pathname.startsWith(item.href + '/')),
    );
  return <TabNav label="Project sections" items={items} activeHref={active?.href ?? ''} />;
}
