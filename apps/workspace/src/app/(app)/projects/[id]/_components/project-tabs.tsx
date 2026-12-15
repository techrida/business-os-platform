'use client';
import { usePathname } from 'next/navigation';
import { TabNav } from '@/components/ui/tab-nav';

export function ProjectTabs({
  id,
  tabs,
}: {
  id: string;
  tabs: readonly { label: string; suffix: string }[];
}) {
  const pathname = usePathname();
  const items = tabs.map(({ label, suffix }) => ({ label, href: `/projects/${id}${suffix}` }));
  const overviewHref = `/projects/${id}`;
  const active = [...items]
    .reverse()
    .find(
      (item) =>
        pathname === item.href ||
        (item.href !== overviewHref && pathname.startsWith(item.href + '/')),
    );
  return <TabNav label="Project sections" items={items} activeHref={active?.href ?? ''} />;
}
