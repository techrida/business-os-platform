'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { requestPdfRetry } from '@/components/ui/pdf-retry';

import { DELIVERIES_PATH } from '../../_lib/model';

export function DeliveryNoteSection({
  deliveryOrderId,
  status,
}: {
  deliveryOrderId: string;
  status: 'pending' | 'ready' | 'failed';
}) {
  const router = useRouter();
  const [problem, setProblem] = useState(false);
  const [pending, setPending] = useState(false);
  if (status === 'ready') {
    return (
      <LinkButton
        variant="secondary"
        href={`${DELIVERIES_PATH}/${deliveryOrderId}/note`}
        aria-label="Download delivery note"
      >
        Download delivery note
      </LinkButton>
    );
  }

  async function retry() {
    setPending(true);
    setProblem(false);
    const outcome = await requestPdfRetry(`${DELIVERIES_PATH}/${deliveryOrderId}/note/retry`);
    if (outcome === 'queued' || outcome === 'not-needed') router.refresh();
    else setProblem(true);
    setPending(false);
  }

  return (
    <div>
      <p>The delivery note is being prepared.</p>
      <Button type="button" variant="secondary" disabled={pending} onClick={() => void retry()}>
        {pending ? 'Trying again…' : 'Try again'}
      </Button>
      {problem ? (
        <Alert tone="error">The delivery note could not be requested again. Try again later.</Alert>
      ) : null}
    </div>
  );
}
