'use client';

import { usePathname } from 'next/navigation';
import { useMemo, useState, useSyncExternalStore } from 'react';

import { NAV_GROUPS, ownsPath } from '@/lib/nav';
import { NAV_GROUP_DEFS } from '@/lib/registry/groups';
import type { NavGroupId } from '@/lib/registry/types';

export const OPEN_GROUPS_KEY = 'bos.nav.open-groups';

const STORAGE_VERSION = 2;
const DEFAULT_OPEN: readonly NavGroupId[] = [];
const GROUP_IDS: ReadonlySet<string> = new Set(NAV_GROUP_DEFS.map((def) => def.id));

const isGroupId = (value: unknown): value is NavGroupId =>
  typeof value === 'string' && GROUP_IDS.has(value);

/** `{ "v": 2, "open": NavGroupId[] }`, else the default (none). Unknown group ids are dropped. */
function parseOpen(raw: string | null): readonly NavGroupId[] {
  if (raw === null) return DEFAULT_OPEN;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === 'object' &&
      value !== null &&
      'v' in value &&
      value.v === STORAGE_VERSION &&
      'open' in value &&
      Array.isArray(value.open)
    ) {
      return (value.open as unknown[]).filter(isGroupId);
    }
  } catch {
    // Rubbish in storage: the default applies.
  }
  return DEFAULT_OPEN;
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(OPEN_GROUPS_KEY);
  } catch {
    // Storage can be blocked. The default applies for this page view.
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

// The server and the first browser render both use the default, so the HTML matches (no hydration error).
const readOnServer = () => null;

/**
 * Which sidebar groups are open. A group is open when the person opened it (kept in this browser)
 * or it holds the current page; closing the current page's group lasts until they move to another group.
 */
export function useOpenGroups(): {
  isOpen: (id: NavGroupId) => boolean;
  toggle: (id: NavGroupId) => void;
} {
  const pathname = usePathname();
  const currentId = NAV_GROUPS.find((group) =>
    group.items.some((item) => item.href !== undefined && ownsPath(item.href, pathname)),
  )?.id;

  const raw = useSyncExternalStore(subscribe, readStored, readOnServer);
  const fromStorage = useMemo(() => parseOpen(raw), [raw]);
  // What this page view chose; it wins over storage, so opening and closing work when storage is blocked.
  const [chosen, setChosen] = useState<readonly NavGroupId[] | null>(null);
  const stored = chosen ?? fromStorage;

  const [dismissed, setDismissed] = useState<NavGroupId | null>(null);
  // A closed current group opens again once the person reaches a page of another group.
  const [dismissedFor, setDismissedFor] = useState(currentId);
  if (dismissedFor !== currentId) {
    setDismissedFor(currentId);
    setDismissed(null);
  }

  const isOpen = (id: NavGroupId) => stored.includes(id) || (id === currentId && dismissed !== id);

  const toggle = (id: NavGroupId) => {
    let next: readonly NavGroupId[];
    if (isOpen(id)) {
      next = stored.filter((open) => open !== id);
      if (id === currentId) setDismissed(id);
    } else {
      next = [...stored, id];
      if (dismissed === id) setDismissed(null);
    }
    setChosen(next);
    try {
      window.localStorage.setItem(
        OPEN_GROUPS_KEY,
        JSON.stringify({ v: STORAGE_VERSION, open: next }),
      );
    } catch {
      // Storage can be blocked or full. Opening and closing still works for this page view.
    }
  };

  return { isOpen, toggle };
}
