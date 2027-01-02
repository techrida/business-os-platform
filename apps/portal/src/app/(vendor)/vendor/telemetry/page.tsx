import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { Alert } from '@/components/portal/alert';
import pageStyles from '@/components/portal/page.module.css';
import { TelemetryPreference } from '@/components/profile/telemetry-preference';
import { getTelemetryPreference } from '@/lib/api-telemetry';
import { getSession, signInPath } from '@/lib/session';

export const metadata: Metadata = { title: 'Telemetry · Business OS' };
export const dynamic = 'force-dynamic';

const HERE = '/vendor/telemetry';

export default async function VendorTelemetryPage() {
  const session = await getSession();
  if (!session) redirect(signInPath(HERE));
  if (session.orgKind !== 'vendor') redirect('/');
  const preference = await getTelemetryPreference(session);

  return (
    <main className={pageStyles.main}>
      <div className={pageStyles.head}>
        <h1 className={pageStyles.title}>Telemetry</h1>
        <p className={pageStyles.lede}>
          Control whether diagnostic activity telemetry is collected for your account while a
          testing window is active.
        </p>
      </div>
      {preference.ok ? (
        <TelemetryPreference initialOptIn={preference.optIn} />
      ) : (
        <Alert tone="error" role="alert" title="Telemetry preference could not be loaded">
          {preference.message}
        </Alert>
      )}
    </main>
  );
}
