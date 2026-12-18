'use server';

import {
  calculatePayrollRun,
  cancelPayrollRun,
  createPayrollRun,
  submitPayrollRun,
  supersedePayrollRun,
} from '@/lib/api-payroll-runs';

import { runPayrollAction } from '../../_lib/run-action';
import { payrollRunFailure } from './failure';
import { parseCreateRunForm, parseReasonForm, parseVersionForm } from './forms';
import type { PayrollRunFormState } from './state';

const RUN_ACTION_BASE = {
  sessionPath: '/payroll/runs',
  permissions: ['payroll.run.read', 'payroll.run.prepare'] as const,
  forbiddenMessage: 'Your roles do not include preparing payroll runs.',
  failure: (err: unknown) => payrollRunFailure(err, 'prepare'),
};

export async function createPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...RUN_ACTION_BASE,
    parse: parseCreateRunForm,
    run: (session, parsed, key) => createPayrollRun(session, parsed.data, key),
    revalidate: () => ['/payroll/runs'],
  });
}

export async function calculatePayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...RUN_ACTION_BASE,
    parse: parseVersionForm,
    run: (session, parsed, key) =>
      calculatePayrollRun(session, parsed.id, parsed.expectedVersion, key),
    revalidate: (parsed) => ['/payroll/runs', `/payroll/runs/${parsed.id}`],
  });
}

export async function submitPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...RUN_ACTION_BASE,
    parse: parseVersionForm,
    run: (session, parsed, key) =>
      submitPayrollRun(session, parsed.id, parsed.expectedVersion, key),
    revalidate: (parsed) => ['/payroll/runs', `/payroll/runs/${parsed.id}`],
  });
}

export async function cancelPayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...RUN_ACTION_BASE,
    parse: parseReasonForm,
    run: (session, parsed, key) =>
      cancelPayrollRun(
        session,
        parsed.id,
        { expectedVersion: parsed.expectedVersion, reason: parsed.reason },
        key,
      ),
    revalidate: (parsed) => ['/payroll/runs', `/payroll/runs/${parsed.id}`],
  });
}

export async function supersedePayrollRunAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...RUN_ACTION_BASE,
    parse: parseReasonForm,
    run: (session, parsed, key) =>
      supersedePayrollRun(
        session,
        parsed.id,
        { expectedVersion: parsed.expectedVersion, reason: parsed.reason },
        key,
      ),
    revalidate: (parsed) => ['/payroll/runs', `/payroll/runs/${parsed.id}`],
  });
}
