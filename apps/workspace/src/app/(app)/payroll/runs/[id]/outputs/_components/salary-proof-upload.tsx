'use client';

import { useRef, useState, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { PROOF_ACCEPT, proofProblem } from '../../../../../payments/new/proof-rules';

export function SalaryProofUpload(props: { runId: string; recordedCount: number }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  async function upload(file: File) {
    if (busyRef.current) return;
    const problem = proofProblem(file);
    if (problem !== null) {
      setDone(null);
      setError(problem);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await fetch(`/payroll/runs/${props.runId}/outputs/proofs`, {
        method: 'POST',
        headers: {
          'content-type': file.type,
          'x-file-name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const body = (await response.json().catch(() => null)) as {
        recordedCount?: number;
        withoutProofCount?: number;
        error?: { message?: string };
      } | null;
      if (response.ok) {
        const recorded =
          typeof body?.recordedCount === 'number' ? body.recordedCount : props.recordedCount;
        const without =
          typeof body?.withoutProofCount === 'number' ? body.withoutProofCount : undefined;
        const attached = without === undefined ? recorded : Math.max(0, recorded - without);
        setDone(`Confirmation attached to ${attached} payments.`);
      } else {
        setError(body?.error?.message ?? 'The upload failed. Try again.');
      }
    } catch {
      setError('The upload failed. Check the connection and try again.');
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (picker.current) picker.current.value = '';
    }
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <p>
        Attach the bank&apos;s confirmation once the bank has paid. It is added to every payment of
        this run that is still waiting.
      </p>
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => picker.current?.click()}
        >
          Upload bank confirmation
        </Button>
        <input
          ref={picker}
          type="file"
          accept={PROOF_ACCEPT}
          disabled={busy}
          aria-label="Bank confirmation file"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file !== undefined) void upload(file);
          }}
        />
      </div>
      {busy ? (
        <p role="status">Uploading the bank confirmation…</p>
      ) : done !== null ? (
        <Alert tone="success" role="status">
          {done}
        </Alert>
      ) : null}
      {error !== null ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
