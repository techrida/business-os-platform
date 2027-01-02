'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';

import {
  installActivityBridge,
  uninstallActivityBridge,
  activityNavigate,
  activityRecord,
} from '@/lib/activity-bridge';
import { consumeLeadCreateForPath } from '@/lib/lead-create-pending';

/**
 * Bootstraps testing telemetry only after the signed-in shell renders and the server env mode is
 * active (`enabled` is a primitive boolean computed on the server). The browser library is a
 * lazy dynamic import inside the enabled branch; when off, no runtime import, network, listener or
 * enum constant is loaded.
 */
export function ActivityProvider({
  enabled,
  surface,
}: {
  enabled: boolean;
  surface: 'workspace' | 'portal';
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Memory-only key to notice same-path filter changes; raw query text is never emitted.
  const searchToken = searchParams ? searchParams.toString() : '';
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (stopTimer.current !== null) {
      clearTimeout(stopTimer.current);
      stopTimer.current = null;
    }
    let cancelled = false;
    void import('@bos/activity-browser').then((mod) => {
      if (cancelled) return;
      const client = mod.getActivityClient();
      installActivityBridge({
        client: client as unknown as Parameters<typeof installActivityBridge>[0]['client'],
        pairedActionFor: mod.pairedActionFor,
        rememberActivation: mod.rememberActivation,
        abandonForm: (bridgeClient, form, reason) =>
          mod.abandonFormElement(
            bridgeClient as unknown as Parameters<typeof mod.abandonFormElement>[0],
            form,
            reason,
          ),
        markFormClean: mod.markFormClean,
      });
      void client.bootstrap({ surface }).then((ok) => {
        if (!cancelled && ok) client.navigate(pathname, searchToken);
      });
    });
    return () => {
      cancelled = true;
      // Defer the unmount stop so Strict Mode's immediate remount cancels it (idempotent singleton).
      stopTimer.current = setTimeout(() => {
        stopTimer.current = null;
        uninstallActivityBridge();
      }, 0);
    };
    // Bootstrap once per mount/surface; navigation is handled by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, surface]);

  useEffect(() => {
    if (!enabled) return;
    activityNavigate(pathname, searchToken);
    const created = consumeLeadCreateForPath(pathname);
    if (created !== null) {
      activityRecord('result', 'success', {
        action: created.action,
        route: 'ws.leads.new',
        detail: {
          choice: 'committed',
          ...(created.record !== null ? { record: created.record } : {}),
        },
      });
    }
  }, [enabled, pathname, searchToken]);

  return null;
}
