'use client';

import { Icon } from '@/components/ui/icon';

import { Brand, type BrandProps } from './brand';
import { CollapseToggle, SIDEBAR_ID, useShellControls, useShellView } from './shell-state';
import styles from './sidebar.module.css';

/**
 * The sidebar top block. Expanded, it is the brand and the collapse button; collapsed to the rail,
 * the brand mark itself is the expand button and swaps to an open-sidebar icon on hover or focus.
 */
export function SidebarBrand({ name, logoSrc }: Pick<BrandProps, 'name' | 'logoSrc'>) {
  const collapsed = useShellView('collapsed');
  const { toggleCollapsed } = useShellControls();
  if (!collapsed) {
    return (
      <>
        <Brand name={name} logoSrc={logoSrc} />
        <CollapseToggle />
      </>
    );
  }
  return (
    <button
      type="button"
      className={styles.brandButton}
      aria-label="Expand sidebar"
      aria-expanded={false}
      aria-controls={SIDEBAR_ID}
      onClick={toggleCollapsed}
    >
      <Brand
        name={name}
        logoSrc={logoSrc}
        mark={
          <>
            <Icon name="star" size={16} className={styles.brandStar} />
            <Icon name="panel-left-open" size={16} className={styles.brandExpand} />
          </>
        }
      />
    </button>
  );
}
