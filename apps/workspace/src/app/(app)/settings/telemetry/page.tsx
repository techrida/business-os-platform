import { TelemetryPreferenceSchema } from '@bos/contracts';
import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { ApiError, apiFetch, readBody } from '@/lib/api';
import { requireSession } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { TelemetryOptInToggle } from './telemetry-toggle';

export const metadata: Metadata = { title: 'Telemetry · Settings · Business OS' };
export const dynamic = 'force-dynamic';

export default async function TelemetrySettingsPage() {
  const session = await requireSession('/settings/telemetry');
  const preference = await section('load your telemetry preference', async () => {
    const res = await apiFetch(session, '/v1/me/telemetry', { cache: 'no-store' });
    if (!res.ok) {
      throw new ApiError(
        res.status,
        `GET /v1/me/telemetry failed with ${res.status}`,
        await readBody(res),
      );
    }
    const parsed = TelemetryPreferenceSchema.safeParse(await readBody(res));
    if (!parsed.success) {
      throw new ApiError(502, 'GET /v1/me/telemetry returned an invalid body');
    }
    return parsed.data.optIn;
  });

  return (
    <Page>
      <PageHeader
        title="Telemetry"
        description="Control whether diagnostic activity telemetry is collected for your account. Telemetry is off for everyone until an operator activates a testing window; this preference only lets you opt out of collection when it is active."
      />
      {preference.ok ? (
        <TelemetryOptInToggle initialOptIn={preference.data} />
      ) : (
        <SectionError message={preference.message} />
      )}
    </Page>
  );
}
