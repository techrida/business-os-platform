'use server';

import {
  CreateAttendanceDeviceBodySchema,
  CreateAttendanceDeviceUserBodySchema,
  ErrorBodySchema,
  UpdateAttendanceDeviceBodySchema,
  UpdateAttendanceDeviceUserBodySchema,
  type AttendanceDeviceStatus,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { DEVICE_SERIAL_TAKEN, MAPPING_OVERLAP } from '@/components/people/labels/attendance';
import { isStaleSettingError, STALE_SETTING_MESSAGE } from '@/components/settings/stale-setting';
import { putSetting } from '@/lib/api-admin';
import {
  createAttendanceDevice,
  createAttendanceDeviceUser,
  updateAttendanceDevice,
  updateAttendanceDeviceUser,
} from '@/lib/api-attendance-imports';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';

// Server Actions for Settings > People > Attendance. The section permission is re-checked on every action because
// each one is its own request, apart from the page that rendered the form.

const PATH = '/settings/people/attendance';
const CONSENT_TEXT = 'people.attendance.consent_text';
const CHECKIN_POLICY = 'people.attendance.checkin_policy';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function codeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error.code;
  }
  return undefined;
}

function refused(error: unknown, action: string, fields?: Record<string, string>): ActionState {
  return fail(describeError(error, action), fields);
}

const DEVICE_MESSAGES: Record<string, string> = {
  name: 'Enter a name of up to 120 characters.',
  serialNo: 'Enter the serial number printed on the device.',
};

function deviceIssues(issues: z.ZodError['issues'], fields: Record<string, string>): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    const message = DEVICE_MESSAGES[key];
    if (message && !fieldErrors[key]) fieldErrors[key] = message;
  }
  return { ...fail('Check the highlighted fields.', fields), fieldErrors };
}

function deviceRefused(error: unknown, fields: Record<string, string>): ActionState {
  if (codeOf(error) === 'device_serial_taken') {
    return {
      ...fail(DEVICE_SERIAL_TAKEN, fields),
      fieldErrors: { serialNo: DEVICE_SERIAL_TAKEN },
    };
  }
  return refused(error, 'manage attendance devices', fields);
}

export async function createDeviceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const fields = {
    name: text(formData, 'name'),
    serialNo: text(formData, 'serialNo'),
    model: text(formData, 'model'),
    location: text(formData, 'location'),
  };
  const parsed = CreateAttendanceDeviceBodySchema.safeParse({
    name: fields.name,
    serialNo: fields.serialNo,
    model: fields.model === '' ? null : fields.model,
    location: fields.location === '' ? null : fields.location,
    // Push devices come with H28; the page only registers file-import devices for now.
    transport: 'file_import',
  });
  if (!parsed.success) return deviceIssues(parsed.error.issues, fields);
  try {
    await createAttendanceDevice(session, parsed.data);
  } catch (error) {
    return deviceRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok(`Saved ${parsed.data.name}.`);
}

export async function updateDeviceAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const fields = {
    name: text(formData, 'name'),
    serialNo: text(formData, 'serialNo'),
    model: text(formData, 'model'),
    location: text(formData, 'location'),
  };
  const id = z.guid().safeParse(text(formData, 'id'));
  if (!id.success) return fail('That device could not be found. Reload the page.', fields);
  const parsed = UpdateAttendanceDeviceBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    device: {
      name: fields.name,
      serialNo: fields.serialNo,
      model: fields.model === '' ? null : fields.model,
      location: fields.location === '' ? null : fields.location,
    },
  });
  if (!parsed.success) {
    return deviceIssues(
      parsed.error.issues.map((issue) => ({ ...issue, path: issue.path.slice(1) })),
      fields,
    );
  }
  try {
    await updateAttendanceDevice(session, id.data, parsed.data);
  } catch (error) {
    return deviceRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok(`Saved ${fields.name}.`);
}

export async function setDeviceStatusAction(
  id: string,
  expectedVersion: number,
  status: AttendanceDeviceStatus,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const parsed = z.guid().safeParse(id);
  if (!parsed.success) return fail('That device could not be found. Reload the page.');
  try {
    await updateAttendanceDevice(session, parsed.data, { expectedVersion, device: { status } });
  } catch (error) {
    return refused(error, 'manage attendance devices');
  }
  revalidatePath(PATH);
  return ok(status === 'retired' ? 'Device retired.' : 'Device active again.');
}

const MAPPING_MESSAGES: Record<string, string> = {
  deviceUserId: 'Enter the id the device shows for this person.',
  employeeId: 'Choose an employee.',
  effectiveFrom: 'Choose the first day.',
  effectiveTo: 'Choose a valid last day.',
};

function mappingIssues(issues: z.ZodError['issues'], fields: Record<string, string>): ActionState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    const message = MAPPING_MESSAGES[key];
    if (message && !fieldErrors[key]) fieldErrors[key] = message;
  }
  return { ...fail('Check the highlighted fields.', fields), fieldErrors };
}

function mappingRefused(error: unknown, fields: Record<string, string>): ActionState {
  if (codeOf(error) === 'assignment_overlap') {
    return { ...fail(MAPPING_OVERLAP, fields), fieldErrors: { effectiveFrom: MAPPING_OVERLAP } };
  }
  return refused(error, 'map attendance device users', fields);
}

export async function createMappingAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const fields = {
    deviceId: text(formData, 'deviceId'),
    deviceUserId: text(formData, 'deviceUserId'),
    employeeId: text(formData, 'employeeId'),
    effectiveFrom: text(formData, 'effectiveFrom'),
    effectiveTo: text(formData, 'effectiveTo'),
  };
  const parsed = CreateAttendanceDeviceUserBodySchema.safeParse({
    // Blank means the mapping applies to every device.
    deviceId: fields.deviceId === '' ? null : fields.deviceId,
    deviceUserId: fields.deviceUserId,
    employeeId: fields.employeeId,
    effectiveFrom: fields.effectiveFrom,
    effectiveTo: fields.effectiveTo === '' ? null : fields.effectiveTo,
  });
  if (!parsed.success) return mappingIssues(parsed.error.issues, fields);
  try {
    await createAttendanceDeviceUser(session, parsed.data);
  } catch (error) {
    return mappingRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok('Device user mapped.');
}

export async function updateMappingAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const fields = {
    employeeId: text(formData, 'employeeId'),
    effectiveFrom: text(formData, 'effectiveFrom'),
    effectiveTo: text(formData, 'effectiveTo'),
  };
  const id = z.guid().safeParse(text(formData, 'id'));
  if (!id.success) return fail('That mapping could not be found. Reload the page.', fields);
  const parsed = UpdateAttendanceDeviceUserBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    mapping: {
      employeeId: fields.employeeId,
      effectiveFrom: fields.effectiveFrom,
      effectiveTo: fields.effectiveTo === '' ? null : fields.effectiveTo,
    },
  });
  if (!parsed.success) {
    return mappingIssues(
      parsed.error.issues.map((issue) => ({ ...issue, path: issue.path.slice(1) })),
      fields,
    );
  }
  try {
    await updateAttendanceDeviceUser(session, id.data, parsed.data);
  } catch (error) {
    return mappingRefused(error, fields);
  }
  revalidatePath(PATH);
  return ok('Mapping saved.');
}

export async function saveConsentTextAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const value = text(formData, 'text');
  const rawVersion = text(formData, 'expectedVersion');
  const fields = { text: value, expectedVersion: rawVersion };
  try {
    await putSetting(session, CONSENT_TEXT, value, rawVersion === '' ? null : Number(rawVersion));
  } catch (error) {
    // No revalidation here: the page must keep the version the person loaded until they reload.
    if (isStaleSettingError(error)) return fail(STALE_SETTING_MESSAGE, fields);
    return fail(describeError(error, 'save the consent text'), fields);
  }
  revalidatePath(PATH);
  return ok(
    value === ''
      ? 'Web check-in is off.'
      : 'Consent text saved. People accept it again before their next check-in.',
  );
}

export async function saveCheckinPolicyAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.attendance-setup');
  const rawVersion = text(formData, 'expectedVersion');
  const fields = {
    photoRequired: formData.get('photoRequired') === 'on' ? 'on' : '',
    locationRequired: formData.get('locationRequired') === 'on' ? 'on' : '',
    expectedVersion: rawVersion,
  };
  try {
    await putSetting(
      session,
      CHECKIN_POLICY,
      {
        photoRequired: formData.get('photoRequired') === 'on',
        locationRequired: formData.get('locationRequired') === 'on',
      },
      rawVersion === '' ? null : Number(rawVersion),
    );
  } catch (error) {
    if (isStaleSettingError(error)) return fail(STALE_SETTING_MESSAGE, fields);
    return fail(describeError(error, 'save the check-in rules'), fields);
  }
  revalidatePath(PATH);
  return ok('Check-in rules saved.');
}
