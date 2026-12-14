'use client';

import { CONTRACT_CONSENT_TEXT_VERSION } from '@bos/contracts';
import { SignaturePad } from '@bos/signature-pad';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Input } from '@/components/portal/field';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

import { signAction } from '../actions';
import styles from '../sign.module.css';
import { SigningCodeField } from './signing-code-field';

export function SignForm({
  contractId,
  documentSha256,
  consentText,
  consentTextVersion,
}: {
  contractId: string;
  documentSha256: string;
  consentText: string;
  consentTextVersion: string;
}) {
  const router = useRouter();
  const [method, setMethod] = useState<'typed' | 'drawn'>('typed');
  const [typedName, setTypedName] = useState('');
  const [png, setPng] = useState<Blob | null>(null);
  const [consent, setConsent] = useState(false);
  const [codeSent, setCodeSent] = useState<{ sentTo: string; at: number } | null>(null);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(false);
  const ready =
    consent &&
    /^[0-9]{6}$/.test(code) &&
    (method === 'typed' ? typedName.trim() !== '' : png !== null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    setReload(false);
    try {
      let signatureDocumentId: string | undefined;
      if (method === 'drawn') {
        const response = await fetch('/contracts/' + contractId + '/sign/signature', {
          method: 'POST',
          headers: { 'content-type': 'image/png', 'x-file-name': 'signature.png' },
          body: png,
        });
        const body = (await response.json()) as {
          documentId?: string;
          error?: string;
        };
        if (!response.ok || !body.documentId) {
          setError(body.error ?? 'The signature could not be uploaded. Draw it again.');
          return;
        }
        signatureDocumentId = body.documentId;
      }
      const result = await signAction(contractId, {
        method,
        ...(method === 'typed' ? { typedName: typedName.trim() } : { signatureDocumentId }),
        consent: true,
        consentTextVersion: consentTextVersion || CONTRACT_CONSENT_TEXT_VERSION,
        documentSha256,
        code,
      });
      if (result.ok) {
        router.refresh();
        return;
      }
      setError(result.error);
      setReload(result.reload === true);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate className={styles.form} onSubmit={(event) => void submit(event)}>
      <div role="tablist" aria-label="Signature method" className={styles.tabs}>
        <button
          type="button"
          role="tab"
          aria-selected={method === 'typed'}
          onClick={() => setMethod('typed')}
        >
          Type your name
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={method === 'drawn'}
          onClick={() => setMethod('drawn')}
        >
          Draw your signature
        </button>
      </div>
      {method === 'typed' ? (
        <Field label="Type your name">
          {(control) => (
            <Input
              {...control}
              maxLength={200}
              autoComplete="name"
              value={typedName}
              onChange={(event) => setTypedName(event.target.value)}
              disabled={pending}
            />
          )}
        </Field>
      ) : (
        <Field label="Signature">
          {() => <SignaturePad onChange={setPng} disabled={pending} />}
        </Field>
      )}
      <label className={styles.consent}>
        <Checkbox checked={consent} onCheckedChange={setConsent} disabled={pending} value="on" />
        {consentText}
      </label>
      <SigningCodeField
        contractId={contractId}
        sent={codeSent}
        onSent={setCodeSent}
        code={code}
        onCode={setCode}
        disabled={pending}
      />
      <Button type="submit" disabled={!ready || pending}>
        {pending ? 'Signing…' : 'Sign contract'}
      </Button>
      {error ? (
        <Alert
          tone="error"
          role="alert"
          actions={
            reload ? (
              <Button type="button" variant="secondary" onClick={() => router.refresh()}>
                Reload
              </Button>
            ) : null
          }
        >
          {error}
        </Alert>
      ) : null}
    </form>
  );
}
