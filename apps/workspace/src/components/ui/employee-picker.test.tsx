// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';
import { EmployeePicker, type EmployeeOption } from './employee-picker';

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const EMPLOYEES: readonly EmployeeOption[] = [
  { id: 'e1', name: 'Anita Break', employeeNo: 'E-0001', positionTitle: 'Accountant' },
  { id: 'e2', name: 'Tim Sheet', employeeNo: 'E-0002', positionTitle: null },
];

const input = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const rows = () =>
  [...document.querySelectorAll('[role="option"]')].map((o) => ({
    name: o.querySelector('span > span:first-child')?.textContent,
    meta: [...o.querySelectorAll('span > span:not(:first-child)')].map((s) => s.textContent),
    disabled: o.getAttribute('aria-disabled') === 'true',
  }));

async function open(box: HTMLInputElement) {
  await act(() => {
    box.focus();
    box.click();
    return Promise.resolve();
  });
}

it('options read as name, then number and position', async () => {
  mounted = await mountForm(<EmployeePicker label="Employee" employees={EMPLOYEES} />);
  const box = input(mounted.container);
  box.focus();
  await fill(box, 'e-000');
  expect(rows()).toEqual([
    { name: 'Anita Break', meta: ['E-0001 · Accountant'], disabled: false },
    { name: 'Tim Sheet', meta: ['E-0002'], disabled: false },
  ]);
});

it('the form posts the chosen employee id under the name', async () => {
  mounted = await mountForm(
    <form>
      <EmployeePicker label="Employee" name="employeeId" employees={EMPLOYEES} />
    </form>,
  );
  await open(input(mounted.container));
  await click(document.querySelectorAll('[role="option"]')[1] ?? null);
  const form = mounted.container.querySelector('form')!;
  expect(new FormData(form).get('employeeId')).toBe('e2');
});

it('a saved employee not in the list still reads by name and cannot be chosen again', async () => {
  mounted = await mountForm(
    <EmployeePicker
      label="Employee"
      employees={EMPLOYEES}
      value="e9"
      current={{ id: 'e9', name: 'Doug Gate', employeeNo: 'E-0009' }}
    />,
  );
  await open(input(mounted.container));
  // The Combobox sorts by label, so the saved row is found by name, not by position.
  expect(rows().find((row) => row.name === 'Doug Gate')).toEqual({
    name: 'Doug Gate',
    meta: ['E-0009', 'Cannot be chosen again'],
    disabled: true,
  });
});

it('the default empty and no-match texts', async () => {
  mounted = await mountForm(<EmployeePicker label="Employee" employees={[]} />);
  await open(input(mounted.container));
  expect(document.body.textContent).toContain('No employees yet.');
  await mounted.unmount();
  document.body.innerHTML = '';

  mounted = await mountForm(<EmployeePicker label="Employee" employees={EMPLOYEES.slice(0, 1)} />);
  const box = input(mounted.container);
  box.focus();
  await fill(box, 'zzz');
  expect(document.body.textContent).toContain('No employee matches.');
});

it('a hidden employee number (PPL-L34) shows nothing: no stray separator, no empty line', async () => {
  mounted = await mountForm(
    <EmployeePicker
      label="Employee"
      employees={[
        { id: 'e3', name: 'Hidden Number', employeeNo: '', positionTitle: 'Driver' },
        { id: 'e4', name: 'Hidden Both', employeeNo: '', positionTitle: null },
      ]}
      value="e9"
      current={{ id: 'e9', name: 'Doug Gate', employeeNo: '' }}
    />,
  );
  await open(input(mounted.container));
  const byName = (name: string) => rows().find((row) => row.name === name);
  expect(byName('Hidden Number')?.meta).toEqual(['Driver']);
  expect(byName('Hidden Both')?.meta).toEqual([]);
  expect(byName('Doug Gate')?.meta).toEqual(['Cannot be chosen again']);
});
