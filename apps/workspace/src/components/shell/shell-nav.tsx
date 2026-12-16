'use client';

import { Icon } from '@/components/ui/icon';
import { SearchInput } from '@/components/ui/search-input';
import { isBuilt, searchNavGroups, type NavGroup } from '@/lib/nav';

import { NavLink } from './nav-link';
import { useOpenGroups } from './open-groups';
import { useShellCounts } from './shell-counts';
import { useShellControls, useShellView } from './shell-state';
import styles from './sidebar.module.css';

export const INBOX_HREF = '/inbox';

export function ShellNavSearch({ className }: { className?: string | undefined }) {
  const navQuery = useShellView('navQuery');
  const { setNavQuery } = useShellControls();
  return (
    <SearchInput
      aria-label="Search menu"
      aria-controls="app-navigation"
      placeholder="Search menu"
      wrapperClassName={className}
      value={navQuery}
      onChange={(event) => setNavQuery(event.currentTarget.value)}
    />
  );
}

export function ShellNav({
  groups,
  counts = {},
}: {
  groups: readonly NavGroup[];
  counts?: Readonly<Record<string, number>>;
}) {
  const navQuery = useShellView('navQuery');
  const { isOpen, toggle } = useOpenGroups();
  const searching = navQuery.trim() !== '';
  const matches = searchNavGroups(groups, navQuery);
  // The Inbox badge stays live through the shell's one counts poll; any other count is what the layout passed.
  const live = useShellCounts();
  const inbox = live ? live.inbox : counts[INBOX_HREF];
  const shown = inbox === undefined ? counts : { ...counts, [INBOX_HREF]: inbox };

  return (
    <nav id="app-navigation" aria-label="Main" className={styles.nav}>
      <p className={matches.length === 0 ? styles.groupLabel : 'sr-only'} role="status">
        {matches.length === 0 ? 'No matching pages' : ''}
      </p>
      {matches.map((group, index) => {
        const labelId = `nav-group-${index}`;
        const open = searching || isOpen(group.id);
        const listId = `nav-group-${index}-items`;
        return (
          <div key={group.label} className={styles.group}>
            <button
              type="button"
              id={labelId}
              className={`${styles.groupLabel} ${styles.groupToggle}`}
              aria-expanded={open}
              aria-controls={listId}
              // While the menu is searched every matching group is shown open; the stored choice stays as it was.
              aria-disabled={searching || undefined}
              onClick={searching ? undefined : () => toggle(group.id)}
            >
              <span>{group.label}</span>
              <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
            </button>
            <ul
              id={listId}
              aria-labelledby={labelId}
              className={styles.items}
              data-open={open ? 'true' : 'false'}
            >
              {group.items.filter(isBuilt).map((item) => (
                <li key={item.href}>
                  <NavLink
                    href={item.href}
                    label={item.label}
                    icon={item.icon}
                    count={shown[item.href] ?? item.count}
                  />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
