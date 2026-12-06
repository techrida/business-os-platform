import { notFound, redirect } from 'next/navigation';

import pageStyles from '@/components/portal/page.module.css';
import { PortalTabs } from '@/components/portal/portal-tabs';
import { accountTabs } from '@/components/vendor/account-tabs';
import { OnboardingView } from '@/components/vendor/onboarding-view';
import { VendorNoAccess } from '@/components/vendor/vendor-no-access';
import { getVendorOnboarding } from '@/lib/api.vendor';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession } from '@/lib/session';

import { loadVendor } from '../load';

export const dynamic = 'force-dynamic';

const HERE = '/vendor/account';

/** Vendor Account: the company papers (the onboarding checklist), with a tab to the bank account. */
export default async function VendorAccountPage() {
  const session = await getSession();
  if (!session) redirect(`/auth/login?returnTo=${encodeURIComponent(HERE)}`);

  const display = getPortalDisplay(session);
  const result = await loadVendor(() => getVendorOnboarding(session), HERE);
  if (result.kind === 'forbidden') return <VendorNoAccess />;
  if (result.kind === 'missing') notFound();

  return (
    <main className={pageStyles.main}>
      <div className={pageStyles.head}>
        <h1 className={pageStyles.title}>Account</h1>
        <p className={pageStyles.lede}>Your company papers and the bank account we pay.</p>
      </div>
      <PortalTabs label="Account" tabs={accountTabs(result.data.capability)} />
      <OnboardingView view={result.data} display={await display} />
    </main>
  );
}
