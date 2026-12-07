// @vitest-environment jsdom
import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReminderRulesForm } from './reminder-rules-form';
vi.mock('../actions', () => ({ saveReminderRulesAction: vi.fn() }));
afterEach(cleanup);
it('adds, removes and checks steps', () => {
  render(<ReminderRulesForm rules={DEFAULT_REMINDER_RULES} version={null} />);
  const rows = () => screen.getAllByLabelText('Days from the due date');
  const add = screen.getByRole('button', { name: 'Add step' });
  fireEvent.click(add);
  expect(rows()).toHaveLength(6);
  fireEvent.change(rows()[0]!, { target: { value: '-61' } });
  expect(screen.getByText('Use a whole number from -60 to 365.')).toBeTruthy();
  fireEvent.change(rows()[0]!, { target: { value: '7' } });
  expect(screen.getByText('Each step needs its own day.')).toBeTruthy();
  fireEvent.click(add);
  fireEvent.click(add);
  expect(rows()).toHaveLength(8);
  expect((add as HTMLButtonElement).disabled).toBe(true);
  for (let i = 0; i < 7; i++)
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
  expect(rows()).toHaveLength(1);
  expect((screen.getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(true);
});
