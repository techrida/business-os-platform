// @vitest-environment jsdom
// Each chart draws a table a screen reader can read (unit C03, US-133). The chart library itself is stubbed: these
// tests check the table, which is the part that carries the numbers.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { money } from '@/lib/kernel-format';

import { BarChart, ChartCard, LineChart, Sparkline, StackedBarChart } from './index';
import type { ChartSeries } from './types';

vi.mock('./chart-client', () => ({ default: () => <div data-chart="drawn" /> }));

const npr: ChartSeries = {
  key: 'NPR',
  label: 'NPR',
  currency: 'NPR',
  points: [
    { x: 'Qualified', y: '100.00', href: '/x' },
    { x: 'Proposal', y: '50.00', href: null },
  ],
};

let container: HTMLDivElement;
let root: Root;

async function mount(node: ReactNode) {
  await act(async () => {
    root.render(node);
    await vi.dynamicImportSettled();
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const headers = () => [...container.querySelectorAll('thead th')].map((th) => th.textContent);
const cells = () =>
  [...container.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.children].map((c) => c.textContent),
  );

function expectMoneyTable() {
  expect(container.querySelector('caption')?.textContent).toBe('Pipeline value by stage');
  expect(headers()).toEqual(['Stage', 'NPR']);
  expect(cells()).toEqual([
    ['Qualified', money('100.00', 'NPR')],
    ['Proposal', money('50.00', 'NPR')],
  ]);
  const link = container.querySelector<HTMLAnchorElement>('tbody a');
  expect(link?.getAttribute('href')).toBe('/x');
  expect(link?.textContent).toBe(money('100.00', 'NPR'));
}

describe('chart kit', () => {
  it('a bar chart renders its table', async () => {
    await mount(
      <BarChart series={npr} xLabel="Stage" valueKind="money" caption="Pipeline value by stage" />,
    );
    expectMoneyTable();
  });

  it('a line chart renders its table', async () => {
    await mount(
      <LineChart series={npr} xLabel="Stage" valueKind="money" caption="Pipeline value by stage" />,
    );
    expectMoneyTable();
  });

  it('a stacked bar chart renders one column per series', async () => {
    const open: ChartSeries = {
      key: 'open',
      label: 'Open',
      currency: null,
      points: [
        { x: 'Asha', y: '2', href: null },
        { x: 'Bikash', y: '1', href: null },
      ],
    };
    const won: ChartSeries = {
      key: 'won',
      label: 'Won',
      currency: null,
      points: [{ x: 'Asha', y: '4', href: null }],
    };
    await mount(
      <StackedBarChart
        series={[open, won]}
        xLabel="Owner"
        valueKind="number"
        caption="Deals by owner"
      />,
    );
    expect(headers()).toEqual(['Owner', 'Open', 'Won']);
    expect(cells()).toEqual([
      ['Asha', '2', '4'],
      ['Bikash', '1', '-'],
    ]);
  });

  it('a sparkline keeps a hidden table', async () => {
    await mount(<Sparkline series={npr} label="Pipeline trend" />);
    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    expect(table?.closest('.sr-only')).not.toBeNull();
  });

  it('a chart card shows its definition', async () => {
    await mount(
      <ChartCard title="Pipeline" definition="Open deals by stage.">
        <p>body</p>
      </ChartCard>,
    );
    expect(container.querySelector('h2')?.textContent).toBe('Pipeline');
    expect(container.querySelector('button[aria-label="What this shows"]')).not.toBeNull();
    expect(container.textContent).toContain('Open deals by stage.');
  });
});
