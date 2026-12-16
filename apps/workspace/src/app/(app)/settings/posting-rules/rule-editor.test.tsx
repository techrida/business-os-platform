// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, submit, typeKeys } from '@/test/form-interactions';

import type { GlAccountRoleKey, PostingRuleDto, PostingRuleSetDetailDto } from '@bos/contracts';

const mocks = vi.hoisted(() => ({ saveRulesAction: vi.fn() }));
vi.mock('./actions', () => ({ saveRulesAction: mocks.saveRulesAction }));

import { RuleEditor } from './rule-editor';

const SET_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CREATED = '2026-12-15T00:00:00.000Z';

function rule(
  componentKey: string,
  lineNo: number,
  side: 'debit' | 'credit',
  roleKey: GlAccountRoleKey,
): PostingRuleDto {
  return {
    id: `${String(lineNo).padStart(8, '0')}-1111-4111-8111-111111111111`,
    ruleSetId: SET_ID,
    eventType: 'invoice_issued',
    componentKey,
    lineNo,
    side,
    accountSource: 'role' as const,
    roleKey,
    linkPurpose: null,
    glAccountId: null,
    condition: null,
    carryDimensions: roleKey === 'ar_control' ? ['party'] : [],
    memoTemplate: null,
    createdAt: CREATED,
    updatedAt: CREATED,
  };
}

const ruleSet: PostingRuleSetDetailDto = {
  id: SET_ID,
  version: 1,
  status: 'draft',
  effectiveFrom: null,
  isExample: false,
  signoffId: null,
  approvalRequestId: null,
  createdBy: SET_ID,
  submittedAt: null,
  activatedAt: null,
  retiredAt: null,
  rowVersion: 3,
  createdAt: CREATED,
  updatedAt: CREATED,
  ruleCount: 6,
  rules: [
    rule('goods_net', 1, 'debit', 'ar_control'),
    rule('goods_net', 2, 'credit', 'revenue_goods'),
    rule('services_net', 1, 'debit', 'ar_control'),
    rule('services_net', 2, 'credit', 'revenue_services'),
    rule('vat', 1, 'debit', 'ar_control'),
    rule('vat', 2, 'credit', 'vat_output'),
  ],
};

const accounts = [{ id: ACCOUNT_ID, code: '2100', name: 'Output VAT' }];
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.saveRulesAction.mockResolvedValue({ key: 'next-key' });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function rowForPartAndLine(
  container: HTMLElement,
  part: string,
  line: string,
): HTMLTableRowElement {
  const rows = [...container.querySelectorAll('tbody tr')];
  const row = rows.find((candidate) => {
    const partValue = candidate.querySelector('button[aria-label="Part"]')?.textContent?.trim();
    const lineValue = candidate.querySelector<HTMLInputElement>('input[aria-label="Line"]')?.value;
    return partValue === part && lineValue === line;
  });
  if (!(row instanceof HTMLTableRowElement)) {
    const seen = rows.map((candidate) => ({
      part: candidate.querySelector('button[aria-label="Part"]')?.textContent?.trim(),
      line: candidate.querySelector<HTMLInputElement>('input[aria-label="Line"]')?.value,
    }));
    throw new Error(`Missing ${part} line ${line}; saw ${JSON.stringify(seen)}`);
  }
  return row;
}

async function chooseIn(row: HTMLElement, label: string, optionLabel: string) {
  const trigger = row.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  await click(trigger);
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (candidate) => candidate.textContent?.trim() === optionLabel,
  );
  await click(option ?? null);
}

function readRules(source: HTMLFormElement | FormData): Record<string, unknown>[] {
  const data = source instanceof FormData ? source : new FormData(source);
  const raw = data.get('rules');
  if (typeof raw !== 'string') throw new Error('Missing serialized rules');
  return JSON.parse(raw) as Record<string, unknown>[];
}

describe('RuleEditor', () => {
  it('edits a line and submits all event rules as JSON', async () => {
    mounted = await mountForm(
      <RuleEditor ruleSet={ruleSet} eventType="invoice_issued" accounts={accounts} />,
    );
    let vatLine = rowForPartAndLine(mounted.container, 'Output VAT of the document', '2');
    await chooseIn(vatLine, 'Account from', 'Account');
    vatLine = rowForPartAndLine(mounted.container, 'Output VAT of the document', '2');
    await chooseIn(vatLine, 'Account', '2100 Output VAT');

    const form = mounted.container.querySelector('form');
    if (!form) throw new Error('Missing rule editor form');
    const rows = readRules(form);
    expect(rows).toHaveLength(6);
    const changed = rows.find((row) => row.componentKey === 'vat' && row.lineNo === 2);
    expect(changed).toMatchObject({ accountSource: 'fixed', glAccountId: ACCOUNT_ID });
    expect(changed).not.toHaveProperty('roleKey');

    const add = [...mounted.container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Add line',
    );
    await click(add ?? null);
    expect(readRules(form)).toHaveLength(7);

    const remove = [...mounted.container.querySelectorAll('button')]
      .filter((button) => button.textContent?.trim() === 'Remove')
      .at(-1);
    await click(remove ?? null);
    expect(readRules(form)).toHaveLength(6);

    await submit(mounted.container);
    const submitted = mocks.saveRulesAction.mock.calls[0]?.[1] as FormData | undefined;
    expect(submitted).toBeDefined();
    const submittedRules = readRules(submitted!);
    const submittedVat = submittedRules.find(
      (row) => row.componentKey === 'vat' && row.lineNo === 2,
    );
    expect(submittedVat).toMatchObject({ accountSource: 'fixed', glAccountId: ACCOUNT_ID });
    expect(submittedVat).not.toHaveProperty('roleKey');
  });

  it('rejects decimals and reports a line below the minimum', async () => {
    mounted = await mountForm(
      <RuleEditor ruleSet={ruleSet} eventType="invoice_issued" accounts={accounts} />,
    );
    const line = mounted.container.querySelector<HTMLInputElement>('input[aria-label="Line"]');
    if (!line) throw new Error('Missing line input');
    line.setSelectionRange(line.value.length, line.value.length);
    await typeKeys(line, '.');
    expect(line.value).toBe('1');
    expect(mounted.container.textContent).toContain('Whole numbers only.');

    line.setSelectionRange(0, line.value.length);
    await typeKeys(line, '0');
    expect(line.value).toBe('0');
    expect(
      readRules(mounted.container.querySelector('form')!).some((row) => row.lineNo === 0),
    ).toBe(true);
    // The controlled parent re-renders when the hidden rules JSON changes, but the mounted row
    // keeps its identity while the line number changes.
    const updatedLine = mounted.container.querySelector<HTMLInputElement>(
      'input[aria-label="Line"]',
    );
    if (!updatedLine) throw new Error('Missing updated line input');
    expect(updatedLine).toBe(line);
    await act(() => Promise.resolve(updatedLine.focus()));
    await act(() => Promise.resolve(updatedLine.blur()));
    expect(mounted.container.textContent).toContain('At least 1');
    expect(
      readRules(mounted.container.querySelector('form')!).some((row) => row.lineNo === 0),
    ).toBe(true);
  });
});
