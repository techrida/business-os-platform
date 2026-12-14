import type { ContractRenderView } from '../render/contract-html';
import { renderContractHtml } from '../render/contract-html';

export interface ExecutedCopySigner {
  seq: number;
  party: 'customer' | 'company';
  name: string;
  title: string | null;
  method: 'typed' | 'drawn';
  typedName: string | null;
  signedAt: string;
  ip: string | null;
  consentTextVersion: string | null;
}

export interface ExecutedCopyView {
  contract: ContractRenderView;
  signedDocumentSha256Hex: string;
  requestId: string;
  completedAt: string;
  signers: readonly ExecutedCopySigner[];
}

const esc = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export function renderExecutedCopyHtml(view: ExecutedCopyView): string {
  const base = renderContractHtml(view.contract);
  const bodyEnd = base.lastIndexOf('</body>');
  if (bodyEnd === -1) throw new Error('contract html has no body end');

  const signers = [...view.signers]
    .sort((left, right) => left.seq - right.seq)
    .map(
      (signer) =>
        `<tr><td>${signer.seq}</td><td>${signer.party === 'customer' ? 'Customer' : 'Company'}</td>` +
        `<td>${esc(signer.name)}</td><td>${signer.title === null ? '—' : esc(signer.title)}</td>` +
        `<td>${signer.method === 'typed' ? `Typed: ${esc(signer.typedName ?? '')}` : 'Drawn'}</td>` +
        `<td>${esc(signer.signedAt)}</td><td>${signer.ip === null ? '—' : esc(signer.ip)}</td>` +
        `<td>${signer.consentTextVersion === null ? '—' : esc(signer.consentTextVersion)}</td></tr>`,
    )
    .join('');

  const record =
    `<section style="break-before: page; page-break-before: always"><h1>Signature record</h1>` +
    `<p>Contract ${esc(view.contract.number)} · Version ${view.contract.versionNo}</p>` +
    `<p>Fingerprint (SHA-256) of the signed document: <code>${esc(view.signedDocumentSha256Hex)}</code></p>` +
    `<p>Signing request: ${esc(view.requestId)}</p>` +
    `<p>Completed: ${esc(view.completedAt)} (UTC)</p>` +
    '<table><thead><tr><th>Order</th><th>Party</th><th>Name</th><th>Title</th><th>Signature</th>' +
    '<th>Signed at (UTC)</th><th>IP address</th><th>Consent text</th></tr></thead>' +
    `<tbody>${signers}</tbody></table>` +
    '<p>Each signer ticked "I have read and agree to this contract".</p></section>';

  return base.slice(0, bodyEnd) + record + base.slice(bodyEnd);
}

/** The scan state of one drawn signature: the current document version, or null when it is missing or removed. */
export interface DrawnSignatureState {
  signerId: string;
  status:
    'awaiting_content' | 'quarantined' | 'clean' | 'infected' | 'rejected' | 'scan_failed' | null;
}

export type ExecutedCopyGate =
  | { kind: 'ready' }
  | { kind: 'wait' }
  | { kind: 'blocked'; signerId: string; documentStatus: string };

/** R-19: the executed copy is made only when every drawn signature is clean. */
export function executedCopyGate(drawn: readonly DrawnSignatureState[]): ExecutedCopyGate {
  const blocked = drawn.find(
    ({ status }) =>
      status === 'infected' ||
      status === 'rejected' ||
      status === 'awaiting_content' ||
      status === null,
  );
  if (blocked !== undefined)
    return {
      kind: 'blocked',
      signerId: blocked.signerId,
      documentStatus: blocked.status ?? 'missing',
    };
  if (drawn.some(({ status }) => status === 'quarantined' || status === 'scan_failed'))
    return { kind: 'wait' };
  return { kind: 'ready' };
}
