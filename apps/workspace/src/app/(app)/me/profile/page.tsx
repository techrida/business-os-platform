import type { EmployeeAddress } from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { PersonalDetailsForm } from '@/components/me/personal-details-form';
import {
  EMPLOYEE_GENDER_LABELS,
  EMPLOYEE_IDENTIFIER_KIND_LABELS,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
} from '@/components/people/labels/people';
import { ProfileDialog } from '@/components/shell/profile-dialog';
import buttonStyles from '@/components/ui/button.module.css';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { SensitiveValue } from '@/components/ui/sensitive-value';
import { getMyEmployee } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';
import { getMeOrNull, getPermissionCheck } from '@/lib/live-permissions';

import { revealMyBankAccountAction, revealMyIdentifierAction } from './actions';

export const metadata: Metadata = { title: 'My record · Business OS' };
export const dynamic = 'force-dynamic';

const NONE = '-';

function fact(key: string, label: string, value: ReactNode): Fact {
  return {
    key,
    label,
    value: value === null || value === undefined || value === '' ? NONE : value,
  };
}

function addressText(address: EmployeeAddress | null | undefined): string | null {
  if (!address) return null;
  return [
    address.line1,
    address.line2,
    address.municipality,
    address.district,
    address.province,
    address.country,
  ]
    .filter(Boolean)
    .join(', ');
}

const masked = (last4: string | null) => (last4 ? `•••• ${last4}` : '••••');

export default async function MyRecordPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/me/profile');
  const [can, mine, me] = await Promise.all([
    getPermissionCheck(session),
    getMyEmployee(session),
    getMeOrNull(session.accessToken),
  ]);
  const e = mine.employee;
  const actions = me?.id ? (
    <ProfileDialog
      userId={me.id}
      name={e?.displayName ?? ''}
      imageDocumentId={me.avatarDocumentId ?? null}
      className={`${buttonStyles.button} ${buttonStyles.secondary} ${buttonStyles.medium}`}
    >
      Name, picture and sign-in
    </ProfileDialog>
  ) : undefined;

  if (e === null) {
    return (
      <HubLayout
        entryId="people.my-record"
        title="My record"
        activeHref="/me/profile"
        can={can}
        actions={actions}
      >
        <EmptyState title="No employee record yet" icon="file-text">
          HR has not created your employee record. Your tasks and timesheets still work.
        </EmptyState>
      </HubLayout>
    );
  }

  const readsPersonal = 'dateOfBirth' in e;
  const purged = Boolean(e.personalPurgedAt);
  const contact = e.emergencyContact;
  const accounts = mine.bankAccounts.filter((a) => a.status === 'active');

  return (
    <HubLayout
      entryId="people.my-record"
      title="My record"
      activeHref="/me/profile"
      can={can}
      actions={actions}
    >
      <Panel title="Employment">
        <FactList
          facts={[
            fact('employeeNo', 'Employee number', e.employeeNo),
            fact('position', 'Position', e.positionTitle),
            fact('department', 'Department', e.departmentName),
            fact('lineManager', 'Line manager', mine.lineManager?.manager?.displayName),
            fact(
              'employmentType',
              'Employment type',
              e.employmentType ? EMPLOYMENT_TYPE_LABELS[e.employmentType] : null,
            ),
            fact('joined', 'Joined', e.joinDate ? when(e.joinDate, 'date') : null),
            fact('status', 'Status', e.status ? EMPLOYEE_STATUS_LABELS[e.status] : null),
          ]}
        />
      </Panel>

      {readsPersonal ? (
        <Panel
          title="Personal details"
          actions={
            !purged && typeof e.version === 'number' && can('employee.personal.write') ? (
              <PersonalDetailsForm
                employeeId={e.id}
                version={e.version}
                initial={{
                  gender: e.gender ?? null,
                  dateOfBirth: e.dateOfBirth ?? null,
                  personalEmail: e.personalEmail ?? null,
                  personalPhone: e.personalPhone ?? null,
                  currentAddress: e.currentAddress ?? null,
                  permanentAddress: e.permanentAddress ?? null,
                  emergencyContact: e.emergencyContact ?? null,
                }}
              />
            ) : undefined
          }
        >
          {purged ? (
            <p>Removed after the retention period.</p>
          ) : (
            <FactList
              facts={[
                fact('gender', 'Gender', e.gender ? EMPLOYEE_GENDER_LABELS[e.gender] : null),
                fact(
                  'dateOfBirth',
                  'Date of birth',
                  e.dateOfBirth ? when(e.dateOfBirth, 'date') : null,
                ),
                fact('personalEmail', 'Personal email', e.personalEmail),
                fact('personalPhone', 'Personal phone', e.personalPhone),
                fact('currentAddress', 'Current address', addressText(e.currentAddress)),
                fact('permanentAddress', 'Permanent address', addressText(e.permanentAddress)),
              ]}
            />
          )}
        </Panel>
      ) : null}

      <Panel title="Emergency contact">
        <FactList
          facts={[
            fact('name', 'Name', contact?.name),
            fact('relationship', 'Relationship', contact?.relationship),
            fact('phone', 'Phone', contact?.phone),
          ]}
        />
      </Panel>

      {e.identifiers ? (
        <Panel title="Identity numbers">
          {e.identifiers.length === 0 ? (
            <p>None recorded.</p>
          ) : (
            <FactList
              facts={e.identifiers.map((i) => ({
                key: i.kind,
                label: EMPLOYEE_IDENTIFIER_KIND_LABELS[i.kind],
                value: i.purged ? (
                  'Removed'
                ) : (
                  <SensitiveValue
                    label={EMPLOYEE_IDENTIFIER_KIND_LABELS[i.kind]}
                    masked={masked(i.last4)}
                    reveal={revealMyIdentifierAction.bind(null, i.kind)}
                  />
                ),
              }))}
            />
          )}
        </Panel>
      ) : null}

      <Panel title="Bank accounts">
        {accounts.length === 0 ? (
          <p>None recorded.</p>
        ) : (
          <FactList
            facts={accounts.map((a) => ({
              key: a.id,
              label: `${a.bankName}${a.isPrimary ? ' (primary)' : ''}`,
              value: a.purged ? (
                'Removed'
              ) : (
                <>
                  {a.accountName}{' '}
                  <SensitiveValue
                    label="Bank account number"
                    masked={masked(a.last4)}
                    reveal={revealMyBankAccountAction.bind(null, a.id)}
                  />
                </>
              ),
            }))}
          />
        )}
      </Panel>
    </HubLayout>
  );
}
