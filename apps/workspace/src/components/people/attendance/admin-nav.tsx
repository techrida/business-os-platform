// The attendance admin tab strip (P7 unit H17, section 9c): the pages under /attendance that this viewer
// may open. Server-safe, drawn on the shared TabNav; fewer than two tabs render nothing, as hub tabs do.
import { TabNav } from '@/components/ui/tab-nav';
import { ATTENDANCE_ADMIN_LINKS, type PeopleViewer, visiblePeopleTabs } from '@/lib/people-hubs';

export interface AttendanceAdminNavProps {
  viewer: PeopleViewer;
  activeHref: string;
}

export function AttendanceAdminNav(props: AttendanceAdminNavProps): React.JSX.Element | null {
  const links = visiblePeopleTabs(ATTENDANCE_ADMIN_LINKS, props.viewer);
  if (links.length < 2) return null;
  return (
    <TabNav
      label="Attendance admin"
      items={links.map((link) => ({ href: link.href, label: link.label }))}
      activeHref={props.activeHref}
    />
  );
}
