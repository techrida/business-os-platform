import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { apiFetch } from '@/lib/api';
import { requireSession } from '../guard';
import { TelemetryOptInToggle } from './telemetry-toggle';

export const metadata: Metadata = { title: 'Telemetry · Settings · Business OS' };
export const dynamic = 'force-dynamic';

export default async function TelemetrySettingsPage() {
  const session = await requireSession('/settings/telemetry');
  let initialOptIn = true;
  try {
    const res = await apiFetch(session, '/v1/me/telemetry', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { optIn?: boolean };
      if (typeof data.optIn === 'boolean') initialOptIn = data.optIn;
    }
  } catch {
    // Keep default visual state; PATCH will surface any real error.
  }

  return (
    <Page>
      <PageHeader
        title="Telemetry"
        description="Control whether diagnostic activity telemetry is collected for your account."
      />
      <TelemetryOptInToggle initialOptIn={initialOptIn} />
    </Page>
  );
}
