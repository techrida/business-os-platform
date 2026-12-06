// @vitest-environment jsdom
import { APPROVAL_FACTS, type ApprovalFact, type Condition } from '@bos/contracts';
import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { RuleBuilder } from './rule-builder';

const QUOTE = APPROVAL_FACTS['quotation_version'] ?? [];
const BILL = APPROVAL_FACTS['vendor_bill'] ?? [];
const MEMO = APPROVAL_FACTS['test_memo'] ?? [];
const leaf: Condition = { field: 'amountNpr', op: 'gt', value: '100' };

const render = (facts: readonly ApprovalFact[], value: Condition) =>
  renderToStaticMarkup(
    <RuleBuilder documentType="t" facts={facts} value={value} onChange={() => {}} />,
  );

function Harness({
  start,
  facts,
  spy,
}: {
  start: Condition;
  facts: readonly ApprovalFact[];
  spy: (next: Condition) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <RuleBuilder
      documentType="t"
      facts={facts}
      value={value}
      onChange={(next) => {
        spy(next);
        setValue(next);
      }}
    />
  );
}

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});
const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text)) ?? null;

describe('RuleBuilder', () => {
  it('shows a saved any-group with each condition as fact, comparison and value', () => {
    const html = render(QUOTE, {
      any: [
        { field: 'amountNpr', op: 'gt', value: '100000' },
        { field: 'discountApprovalRequired', op: 'eq', value: true },
      ],
    });
    expect(html).toContain('<option value="any" selected="">any of these</option>');
    expect(html).toContain('<option value="amountNpr" selected="">Total amount (NPR)</option>');
    expect(html).toContain(
      '<option value="discountApprovalRequired" selected="">Discount above 12%</option>',
    );
    expect(html).toContain('<option value="eq" selected="">is</option>');
    expect(html).toContain('<option value="true" selected="">Yes</option>');
    expect(html).toContain('>Amount<');
  });

  it('Add condition turns one condition into an all group', async () => {
    const spy = vi.fn();
    mounted = await mountForm(<Harness start={leaf} facts={MEMO} spy={spy} />);
    await click(button(mounted.container, 'Add condition'));
    expect(spy).toHaveBeenLastCalledWith({
      all: [leaf, { field: 'amountNpr', op: 'gt', value: '' }],
    });
  });

  it('Remove is offered only while a group has more than one condition', () => {
    const one = render(MEMO, { all: [leaf] });
    const two = render(MEMO, { all: [leaf, leaf] });
    expect(one).not.toContain('> condition 1<');
    expect(two).toContain('> condition 1<');
    expect(two).toContain('> condition 2<');
  });

  it('Add group stops at the deepest level', () => {
    const html = render(MEMO, { all: [{ all: [{ all: [leaf] }] }] });
    expect(html.match(/>Add group</g)).toHaveLength(2);
  });

  it('a choice tested with "is one of" shows one tick-box per choice', async () => {
    const spy = vi.fn();
    mounted = await mountForm(
      <Harness
        start={{ field: 'band', op: 'in', value: ['management', 'founder'] }}
        facts={BILL}
        spy={spy}
      />,
    );
    const html = mounted.container.innerHTML;
    for (const text of ['Values', 'None', 'Management', 'Founder']) expect(html).toContain(text);
    const founder = [...mounted.container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === 'Founder',
    );
    await click(
      founder?.querySelector('[role="checkbox"], input[type="checkbox"], button') ?? null,
    );
    expect(spy).toHaveBeenLastCalledWith({ field: 'band', op: 'in', value: ['management'] });
  });
});
