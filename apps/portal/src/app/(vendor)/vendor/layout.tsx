import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { ActivityProvider } from '@/components/activity-provider';
import { SessionWatch } from '@/components/portal/session-watch';
import { PortalHeader } from '@/components/shell/portal-header';
import { PortalSidebar } from '@/components/shell/sidebar';
import { ShellFrame, ShellMain } from '@/components/shell/shell-state';
import { TutorialSidebar } from '@/components/tutorial/tutorial-sidebar';
import { VendorNoAccess } from '@/components/vendor/vendor-no-access';
import { visibleVendorLinks } from '@/components/vendor/vendor-nav';
import { getBranding, logoSrc } from '@/lib/api-branding';
import { VENDOR_PORTAL_LABEL } from '@/lib/brand';
import { getEnv } from '@/lib/env';
import { getAccount } from '@/lib/portal-account';
import { getVendorOnboarding } from '@/lib/api.vendor';
import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';
import { getSession, signInPath } from '@/lib/session';

import styles from './layout.module.css';
import { loadVendor } from './load';

export const dynamic = 'force-dynamic';

/**
 * Signed-in vendor pages, in their own route group so the customer layout (and its quotations
 * landing page) never wraps them. The vendor's live status decides what the sidebar offers
 * (`capability`): the API is the authority, so a 403 here, from a caller that is not a vendor with
 * a party, shows the no-access notice in place and renders none of the pages. Anything but a
 * vendor session goes to `/` before any vendor API call, and the customer layout there refuses
 * anything but a customer. Without a session, the visitor signs in and comes back to the page they
 * asked for, which the proxy hands this layout because a server layout cannot see the URL.
 */
export default async function VendorLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (!session) redirect(signInPath((await headers()).get(REQUESTED_PATH_HEADER), '/vendor'));
  if (session.orgKind !== 'vendor') redirect('/');

  // Independent reads, so none waits for another; getBranding and getAccount never throw (null when unreadable).
  const [onboarding, branding, account] = await Promise.all([
    loadVendor(() => getVendorOnboarding(session), '/vendor'),
    getBranding(session),
    getAccount(session),
  ]);
  if (onboarding.kind !== 'ok') {
    return (
      <>
        <SessionWatch />
        <VendorNoAccess />
      </>
    );
  }

  let activityEnabled = false;
  try {
    const diagMode = getEnv().DIAG_ACTIVITY_MODE;
    activityEnabled = diagMode === 'structured' || diagMode === 'synthetic';
  } catch {
    activityEnabled = false;
  }

  return (
    <ShellFrame>
      <SessionWatch />
      <Suspense fallback={null}>
        {activityEnabled ? <ActivityProvider enabled={activityEnabled} surface="portal" /> : null}
      </Suspense>
      <PortalSidebar
        kind="vendor"
        links={visibleVendorLinks(onboarding.data.capability)}
        brand={{ name: branding?.displayName ?? null, logoSrc: logoSrc(branding) }}
        account={account}
      />
      <ShellMain>
        <PortalHeader label={VENDOR_PORTAL_LABEL} />
        <div className={styles.contentRow}>
          <div className={styles.content}>{children}</div>
          <Suspense fallback={null}>
            <TutorialSidebar app="portal" />
          </Suspense>
        </div>
      </ShellMain>
    </ShellFrame>
  );
}
