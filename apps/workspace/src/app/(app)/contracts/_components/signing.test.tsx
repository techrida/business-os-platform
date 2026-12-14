// @vitest-environment jsdom
import type {
  ContractDto,
  SignatureEventDto,
  SignatureRequestDto,
  SignerCandidatesDto,
} from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('../[id]/signing-actions', () => ({ sendForSignatureAction: vi.fn() }));

import { contractOf } from './fixture';
import { SendForSignatureDialog } from './send-for-signature-dialog';
import { SignatureEventLog } from './signature-event-log';
import { SignersCard } from './signers-card';

const UUID = '11111111-1111-4111-8111-111111111111';
const request: SignatureRequestDto = {
  id: UUID,
  status: 'partially_signed',
  documentSha256: 'a'.repeat(64),
  expiresAt: '2026-12-20T18:14:59.000Z',
  sentAt: '2026-12-14T10:00:00.000Z',
  sentByName: 'Mohan Shrestha',
  signers: [
    {
      id: UUID,
      seq: 1,
      party: 'customer',
      name: 'Parbati Rai',
      title: null,
      emailMasked: 'pa…@bookish.test',
      status: 'signed',
      method: 'typed',
      signedAt: '2026-12-14T10:10:00.000Z',
      declineReason: null,
      isCaller: false,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      seq: 2,
      party: 'company',
      name: 'Mohan Shrestha',
      title: null,
      emailMasked: 'mo…@bookish.test',
      status: 'pending',
      method: null,
      signedAt: null,
      declineReason: null,
      isCaller: true,
    },
  ],
  events: [],
  completedAt: null,
  completedSha256: null,
  voidReason: null,
  version: 2,
};

const event: SignatureEventDto = {
  id: UUID,
  kind: 'signed',
  at: '2026-12-14T10:10:00.000Z',
  actorName: 'Parbati Rai',
  signerName: 'Parbati Rai',
};

const candidates: SignerCandidatesDto = {
  customer: [],
  company: [{ userId: UUID, name: 'Mohan Shrestha', email: 'mohan@bookish.test' }],
};

let mounted: Awaited<ReturnType<typeof mountForm>> | null = null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

it('W5 shows signer state and signature activity', async () => {
  mounted = await mountForm(
    <>
      <SignersCard request={request} />
      <SignatureEventLog events={[event]} />
    </>,
  );

  expect(mounted.container.textContent).toContain('Signed');
  expect(mounted.container.textContent).toContain('Waiting');
  expect(mounted.container.textContent).toContain('Parbati Rai signed');

  const empty = await mountForm(<SignatureEventLog events={[]} />);
  expect(empty.container.textContent).toContain('No activity yet.');
  await empty.unmount();
});

it('W6 explains when the customer has no portal signer and hides Send', async () => {
  const contract: ContractDto = contractOf();
  mounted = await mountForm(
    <SendForSignatureDialog contract={contract} candidates={candidates} idempotencyKey={UUID} />,
  );

  const trigger = [...mounted.container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Send for signature'),
  );
  await click(trigger ?? null);

  expect(document.body.textContent).toContain(
    'This customer has no portal user yet. Invite one first.',
  );
  expect(
    [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === 'Send',
    ),
  ).toBe(false);
});

it('searches signer choices by name and email while showing the signing role', async () => {
  mounted = await mountForm(
    <SendForSignatureDialog
      contract={contractOf()}
      candidates={{
        customer: [{ userId: UUID, name: 'Parbati Rai', email: 'parbati@example.test' }],
        company: [
          {
            userId: '22222222-2222-4222-8222-222222222222',
            name: 'Mohan Shrestha',
            email: 'mohan@example.test',
          },
        ],
      }}
      idempotencyKey={UUID}
    />,
  );
  const trigger = [...mounted.container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Send for signature'),
  );
  await click(trigger ?? null);

  const customer = document.querySelector<HTMLInputElement>('input[role="combobox"]');
  expect(customer).not.toBeNull();
  await click(customer);
  const option = [...document.querySelectorAll('[role="option"]')].find((item) =>
    item.textContent?.includes('Parbati Rai'),
  );
  expect(option?.textContent).toContain('Customer admin');
});
