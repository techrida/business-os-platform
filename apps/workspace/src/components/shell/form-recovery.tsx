'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  captureLeadForm,
  dismissRecovery,
  dismissRecoveryElsewhere,
  isLeadCreatePath,
  readRecovery,
  setRecoveryAccount,
  subscribeRecovery,
} from '@/lib/form-recovery';

import { RecoveryEntries } from './recovery-entries';
import styles from './form-recovery.module.css';

/**
 * Keeps the safe entries typed in Create Lead in this tab's memory and, after a stale-deployment
 * error remounts the page, offers them again for manual copying. It never fills the form, writes
 * storage, reloads or retries anything.
 */
export function FormRecovery({
  account,
  children,
}: {
  account: string | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const snapshot = useSyncExternalStore(
    subscribeRecovery,
    () => readRecovery(account, pathname),
    () => null,
  );

  useEffect(() => {
    setRecoveryAccount(account);
  }, [account]);

  useEffect(() => {
    dismissRecoveryElsewhere(pathname);
  }, [pathname]);

  useEffect(() => {
    if (account === null || !isLeadCreatePath(pathname)) return;
    const capture = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const form = target.closest('form');
      if (!(form instanceof HTMLFormElement)) return;
      if (form.querySelector('input[name="idempotencyKey"]') === null) return;
      captureLeadForm(account, pathname, new FormData(form));
    };
    document.addEventListener('input', capture, true);
    document.addEventListener('change', capture, true);
    document.addEventListener('submit', capture, true);
    return () => {
      document.removeEventListener('input', capture, true);
      document.removeEventListener('change', capture, true);
      document.removeEventListener('submit', capture, true);
    };
  }, [account, pathname]);

  const reminder = snapshot !== null && snapshot.stale && snapshot.entries.length > 0;
  return (
    <>
      {reminder ? (
        <div className={styles.wrap}>
          <Alert
            tone="warning"
            role="status"
            title="Your unsaved entries are still in this tab"
            actions={
              <Button variant="secondary" size="small" onClick={() => dismissRecovery()}>
                Discard entries
              </Button>
            }
          >
            <RecoveryEntries entries={snapshot.entries} title="Show entries" />
          </Alert>
        </div>
      ) : null}
      {children}
    </>
  );
}
