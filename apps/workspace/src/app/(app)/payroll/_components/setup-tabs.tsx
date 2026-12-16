import { TabNav } from '@/components/ui/tab-nav';

export type SetupTabKey = 'components' | 'tables' | 'structures' | 'employees';
export interface SetupTab {
  key: SetupTabKey;
  label: string;
  href: string;
  permissions: readonly string[];
}

/** The second row of tabs on the payroll setup pages. F29 appends the Structures and Employees rows. */
export const SETUP_TABS: readonly SetupTab[] = [
  {
    key: 'components',
    label: 'Components',
    href: '/payroll/components',
    permissions: ['payroll.config.write', 'payroll.run.read'],
  },
  {
    key: 'tables',
    label: 'Tables',
    href: '/payroll/tables',
    permissions: ['payroll.config.write', 'payroll.run.read'],
  },
  {
    key: 'structures',
    label: 'Structures',
    href: '/payroll/structures',
    permissions: ['payroll.salary.read'],
  },
  {
    key: 'employees',
    label: 'Employees',
    href: '/payroll/employees',
    permissions: ['payroll.salary.read'],
  },
];

export function SetupTabs(props: {
  active: SetupTabKey;
  can: (permission: string) => boolean;
}): React.JSX.Element | null {
  const items = SETUP_TABS.filter((tab) =>
    tab.permissions.some((permission) => props.can(permission)),
  );
  if (items.length === 0) return null;
  const active = SETUP_TABS.find((tab) => tab.key === props.active);
  return (
    <TabNav
      label="Payroll setup"
      items={items.map(({ href, label }) => ({ href, label }))}
      activeHref={active?.href ?? ''}
    />
  );
}
