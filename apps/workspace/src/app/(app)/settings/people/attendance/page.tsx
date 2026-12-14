import { SETTINGS, SETTING_DEFAULTS } from '@bos/contracts';
import type { Metadata } from 'next';

import admin from '@/components/people/attendance/attendance-admin.module.css';
import {
  CheckinPolicyCard,
  ConsentTextCard,
} from '@/components/people/attendance/checkin-settings-cards';
import { DeviceList } from '@/components/people/attendance/device-list';
import { DeviceUserMapping } from '@/components/people/attendance/device-user-mapping';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getSetting } from '@/lib/api-admin';
import {
  listAttendanceDevices,
  listAttendanceDeviceUsers,
  listUnmappedDeviceUsers,
} from '@/lib/api-attendance-imports';
import { listEmployees } from '@/lib/api-employees';

import { BackToSettings } from '../../_components/back-link';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';

export const metadata: Metadata = { title: 'Attendance · Business OS' };

const CHECKIN_POLICY = 'people.attendance.checkin_policy' as const;
const CONSENT_TEXT = 'people.attendance.consent_text' as const;

export default async function AttendanceSettingsPage(): Promise<React.JSX.Element> {
  const session = await requireSection('people.attendance-setup');
  const [devices, mappings, unmapped, people, consent, policy] = await Promise.all([
    section('view attendance devices', () => listAttendanceDevices(session)),
    section('view attendance device users', () => listAttendanceDeviceUsers(session)),
    section('view unmapped attendance device users', () => listUnmappedDeviceUsers(session)),
    section('view employees', () =>
      listEmployees(session, { status: ['onboarding', 'active'], limit: 200 }),
    ),
    section('view the consent text', () => getSetting(session, CONSENT_TEXT)),
    section('view the check-in rules', () => getSetting(session, CHECKIN_POLICY)),
  ]);

  const employeeOptions: EmployeeOption[] = people.ok
    ? people.data.items.map((e) => ({
        id: e.id,
        name: e.displayName,
        employeeNo: e.employeeNo ?? '',
        positionTitle: e.positionTitle,
      }))
    : [];
  const deviceList = devices.ok ? devices.data : [];
  // The Device users card reads four loads; show its own notice when any of them failed, so a 403 there
  // never hides the Devices card and never reads as an empty list.
  const deviceUsersError = !mappings.ok
    ? mappings.message
    : !unmapped.ok
      ? unmapped.message
      : !people.ok
        ? people.message
        : !devices.ok
          ? devices.message
          : null;
  const consentText =
    consent.ok && typeof consent.data.value === 'string' ? consent.data.value : '';
  const parsedPolicy = policy.ok ? SETTINGS[CHECKIN_POLICY].safeParse(policy.data.value) : null;
  const policyValue =
    parsedPolicy !== null && parsedPolicy.success
      ? parsedPolicy.data
      : SETTING_DEFAULTS[CHECKIN_POLICY];

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader title="Attendance" description="Devices, device users and web check-in rules." />
      <Panel title="Devices">
        {devices.ok ? (
          <DeviceList devices={devices.data} />
        ) : (
          <SectionError message={devices.message} />
        )}
      </Panel>
      <Panel title="Device users">
        {deviceUsersError === null ? (
          <DeviceUserMapping
            mappings={mappings.ok ? mappings.data : []}
            unmapped={unmapped.ok ? unmapped.data : []}
            devices={deviceList}
            employees={employeeOptions}
          />
        ) : (
          <SectionError message={deviceUsersError} />
        )}
      </Panel>
      <Panel title="Consent text">
        {consent.ok ? (
          <ConsentTextCard value={consentText} version={consent.data.version} />
        ) : (
          <SectionError message={consent.message} />
        )}
      </Panel>
      <Panel title="Check-in rules">
        {policy.ok ? (
          <CheckinPolicyCard value={policyValue} version={policy.data.version} />
        ) : (
          <SectionError message={policy.message} />
        )}
      </Panel>
    </Page>
  );
}
