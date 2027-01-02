'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { NoticeCard } from '@/components/shell/notice-card';
import { Button } from '@/components/ui/button';
import { CenteredPage } from '@/components/ui/centered-page';
import {
  activityPairedAction,
  activityRecord,
} from '@/lib/activity-bridge';
import { consumeLeadCreateUnknown } from '@/lib/lead-create-pending';
import {
  markStaleRecovery,
  readRecoveryForLastAccount,
  subscribeRecovery,
} from '@/lib/form-recovery';

import { RecoveryEntries } from './recovery-entries';

/**
 * Shown by the error boundary when a Server Action from an older deployment was not found. The page
 * is not reloaded: opening a fresh copy in a new tab leaves this tab and its recovery entries open
 * for copying, and reloading this tab is a separate, explicit choice.
 */
export function StaleDeploymentRecovery({
  openFreshCopy,
  reloadTab,
}: {
  openFreshCopy?: () => Window | null | void;
  reloadTab?: () => void;
} = {}) {
  const emitted = useRef(false);
  useEffect(() => {
    markStaleRecovery();
    if (emitted.current) return;
    emitted.current = true;
    activityRecord('error', 'action_missing', {
      control: 'ws.stale.recovery',
      detail: { classification: 'stale_deployment_action_missing' },
    });
    const pendingLeadAction = consumeLeadCreateUnknown();
    if (pendingLeadAction !== null) {
      activityRecord('result', 'unknown', {
        action: pendingLeadAction,
        route: 'ws.leads.new',
        detail: { classification: 'stale_deployment_action_missing', choice: 'stale' },
      });
    }
  }, []);

  const snapshot = useSyncExternalStore(
    subscribeRecovery,
    () => {
      const path = typeof window === 'undefined' ? null : window.location.pathname;
      return path === null ? null : readRecoveryForLastAccount(path);
    },
    () => null,
  );
  const [blocked, setBlocked] = useState(false);
  const entries = snapshot?.entries ?? [];

  function openCopy(): void {
    try {
      const opened = openFreshCopy ? openFreshCopy() : window.open(window.location.href, '_blank');
      if (opened && !openFreshCopy) {
        try {
          opened.opener = null;
        } catch {
          try {
            opened.close();
          } catch {
            // Best-effort close if opener isolation failed.
          }
          setBlocked(true);
          return;
        }
      }
      setBlocked(opened === null);
    } catch {
      setBlocked(true);
    }
  }

  function reload(): void {
    if (reloadTab) reloadTab();
    else window.location.reload();
  }

  return (
    <CenteredPage>
      <NoticeCard
        title="This tab is out of date"
        actions={
          <>
            <Button
              activity="ws.stale.open_copy"
              onClick={(event) => {
                const action = activityPairedAction(event.currentTarget);
                activityRecord('error', 'recovered', {
                  ...(action ? { action } : {}),
                  control: 'ws.stale.recovery',
                  detail: { choice: 'open_fresh_copy' },
                });
                openCopy();
              }}
            >
              Open fresh copy
            </Button>
            <Button
              variant="secondary"
              activity="ws.stale.reload"
              onClick={(event) => {
                const action = activityPairedAction(event.currentTarget);
                activityRecord('error', 'recovered', {
                  ...(action ? { action } : {}),
                  control: 'ws.stale.recovery',
                  detail: { choice: 'reload_tab' },
                });
                reload();
              }}
            >
              Reload this tab
            </Button>
          </>
        }
      >
        <p role="alert">Business OS was updated after this tab opened. Nothing was saved.</p>
        {blocked ? (
          <p role="alert">Your browser blocked the new tab. Allow pop-ups and try again.</p>
        ) : null}
        {entries.length > 0 ? <RecoveryEntries entries={entries} /> : null}
      </NoticeCard>
    </CenteredPage>
  );
}
