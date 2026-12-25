import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { SessionWatch } from '@/components/portal/session-watch';
import { TopBar } from '@/components/portal/top-bar';
import { TutorialSidebar } from '@/components/tutorial/tutorial-sidebar';
import { VendorNoAccess } from '@/components/vendor/vendor-no-access';
import { getBranding, logoSrc } from '@/lib/api-branding';
import { getAccount } from '@/lib/portal-account';
import { getVendorOnboarding } from '@/lib/api.vendor';
import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';
import { getSession, signInPath } from '@/lib/session';

import styles from './layout.module.css';
import { loadVendor } from './load';

export const dynamic = 'force-dynamic';

/**
 * Signed-in vendor pages, in their own route group so the customer layout (and its quotations
 * landing page) never wraps them. The vendor's live status decides what the top bar offers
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

  return (
    <div className={styles.shell}>
      <SessionWatch />
      <TopBar
        kind="vendor"
        capability={onboarding.data.capability}
        brand={{ name: branding?.displayName ?? null, logoSrc: logoSrc(branding) }}
        account={account}
      />
      <div className={styles.contentRow}>
        <div className={styles.content}>{children}</div>
        <Suspense fallback={null}>
          <TutorialSidebar app="portal" />
        </Suspense>
      </div>
    </div>
  );
}
