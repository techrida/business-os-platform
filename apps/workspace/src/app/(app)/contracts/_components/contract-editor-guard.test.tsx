// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { fill, mountForm } from '@/test/form-interactions';

import { ClauseEditor } from './clause-editor';
import { ContractActions } from './contract-actions';
import { ContractEditorGuard } from './contract-editor-guard';
import { contractOf } from './fixture';

vi.mock('../[id]/actions', () => ({
  saveClausesAction: vi.fn(),
  submitContractAction: vi.fn(),
  discardContractAction: vi.fn(),
  reviseContractAction: vi.fn(),
  terminateContractAction: vi.fn(),
}));
// ContractActions now imports the signing dialogs, whose server actions pull in server-only modules.
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

let view: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await view?.unmount();
});

it('requires the visible clauses to be saved or restored before submitting', async () => {
  const contract = contractOf({}, { edit: true, submit: true, discard: true });
  const key = '99999999-9999-4999-8999-999999999999';
  view = await mountForm(
    <ContractEditorGuard>
      <ContractActions contract={contract} idempotencyKey={key} />
      <ClauseEditor
        contractId={contract.id}
        version={contract.currentVersion}
        editable
        idempotencyKey={key}
      />
    </ContractEditorGuard>,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll('button')].find(
      (b) => b.textContent?.startsWith(label) === true,
    )!;
  const blocked = (label: string) =>
    button(label).disabled || button(label).getAttribute('aria-disabled') === 'true';
  expect(blocked('Submit')).toBe(false);
  const text = view.container.querySelector('input[name="clauses.0.title"]');
  await fill(text, 'Changed wording');
  expect(blocked('Submit')).toBe(true);
  expect(blocked('Discard draft')).toBe(true);
  await fill(text, contract.currentVersion.clauses[0]!.title);
  expect(blocked('Submit')).toBe(false);
});
