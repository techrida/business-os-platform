'use client';

import type {
  GlAccountDto,
  GlAccountRoleDto,
  GlLinkOwnerDto,
  GlAccountLinkDto,
} from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';

import { setGlAccountRolesAction, setGlAccountLinksAction } from '../actions';
import { initialGlFormState, type GlFormState } from '../_lib/state';
import styles from '../accounts.module.css';

export interface RolesAndLinksProps {
  roles: readonly GlAccountRoleDto[];
  owners: readonly GlLinkOwnerDto[];
  links: readonly GlAccountLinkDto[];
  accounts: readonly GlAccountDto[];
  canWrite: boolean;
  keySeed: string;
}
const label = (account: { code: string; name: string }) => `${account.code} ${account.name}`;
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
function Status({ state, success }: { state: GlFormState; success: string }) {
  const error = state.error ?? Object.values(state.errors ?? {})[0];
  return error ? (
    <Alert tone="error" role="alert" title={error} />
  ) : state.done ? (
    <Alert tone="success" role="status" title={state.pending ? 'Sent for approval' : success} />
  ) : null;
}
export function RolesAndLinks({
  roles,
  owners,
  links,
  accounts,
  canWrite,
  keySeed,
}: RolesAndLinksProps) {
  const [roleValues, setRoleValues] = useState<Record<string, string>>({});
  const [linkValues, setLinkValues] = useState<Record<string, string>>({});
  const [from, setFrom] = useState('');
  const [roleState, roleAction, rolePending] = useActionState(
    async (prev: GlFormState, form: FormData) => {
      const next = await setGlAccountRolesAction(prev, form);
      if (next.done) setRoleValues({});
      return next;
    },
    initialGlFormState(keySeed + '-roles'),
  );
  const [linkState, linkAction, linkPending] = useActionState(
    async (prev: GlFormState, form: FormData) => {
      const next = await setGlAccountLinksAction(prev, form);
      if (next.done) setLinkValues({});
      return next;
    },
    initialGlFormState(keySeed + '-links'),
  );
  const postable = accounts.filter((a) => a.isPostable && a.status === 'active');
  const accountOptions = (
    rows: readonly GlAccountDto[],
    empty: string,
    current: { id: string; code: string; name: string } | null,
  ) => [
    { value: '', label: empty },
    ...rows.map((a) => ({ value: a.id, label: label(a) })),
    ...(current && !rows.some((a) => a.id === current.id)
      ? [{ value: current.id, label: label(current), disabled: true }]
      : []),
  ];
  return (
    <>
      <Panel title="Account roles">
        <form noValidate action={roleAction} className={styles.stack}>
          <input type="hidden" name="idempotencyKey" value={roleState.key} />
          <Table caption="Account roles">
            <thead>
              <tr>
                <Th>Role</Th>
                <Th>Account</Th>
                <Th>From</Th>
                <Th>Required</Th>
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.roleKey}>
                  <Td>{role.label}</Td>
                  <Td>
                    {canWrite ? (
                      <>
                        <input
                          type="hidden"
                          name={`current.${role.roleKey}`}
                          value={role.account?.id ?? ''}
                        />
                        <Select
                          aria-label={role.label}
                          name={`role.${role.roleKey}`}
                          value={roleValues[role.roleKey] ?? role.account?.id ?? ''}
                          onChange={(e) =>
                            setRoleValues((old) => ({ ...old, [role.roleKey]: e.target.value }))
                          }
                          options={accountOptions(
                            postable.filter((a) => a.type === role.accountType),
                            'Not set',
                            role.account,
                          )}
                        />
                      </>
                    ) : role.account ? (
                      label(role.account)
                    ) : (
                      'Not set'
                    )}
                  </Td>
                  <Td nowrap>{role.effectiveFrom ?? ''}</Td>
                  <Td>{role.required ? 'Required' : ''}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {canWrite && (
            <>
              <Status state={roleState} success="Roles saved" />
              <div className={styles.formEnd}>
                <Field label="Starts on" error={roleState.errors?.rolesFrom}>
                  {(props) => (
                    <DatePicker
                      {...props}
                      name="rolesFrom"
                      value={from}
                      onChange={setFrom}
                      required
                    />
                  )}
                </Field>
                <Button type="submit" disabled={rolePending}>
                  Save roles
                </Button>
              </div>
            </>
          )}
        </form>
      </Panel>
      <Panel title="Links">
        <form noValidate action={linkAction} className={styles.stack}>
          <input type="hidden" name="idempotencyKey" value={linkState.key} />
          {owners.map((owner) =>
            owner.rows.length === 0 ? (
              <p key={owner.ownerType}>No {owner.label.toLowerCase()} records yet.</p>
            ) : (
              <section key={owner.ownerType} className={styles.stack}>
                <h3>{owner.label}</h3>
                <Table caption={owner.label}>
                  <thead>
                    <tr>
                      <Th>Record</Th>
                      {owner.purposes.map((purpose) => (
                        <Th key={purpose}>{cap(purpose)}</Th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {owner.rows.map((row) => (
                      <tr key={row.ownerId}>
                        <Td>
                          {row.label} {!row.active && <Badge tone="neutral">Inactive</Badge>}
                        </Td>
                        {owner.purposes.map((purpose) => {
                          const name = `${owner.ownerType}.${row.ownerId}.${purpose}`;
                          const current =
                            links.find(
                              (l) =>
                                l.ownerType === owner.ownerType &&
                                l.ownerId === row.ownerId &&
                                l.purpose === purpose,
                            )?.account ?? null;
                          return (
                            <Td key={purpose}>
                              {canWrite ? (
                                <>
                                  <input
                                    type="hidden"
                                    name={`currentLink.${name}`}
                                    value={current?.id ?? ''}
                                  />
                                  <Select
                                    aria-label={`${row.label} ${cap(purpose)}`}
                                    name={`link.${name}`}
                                    value={linkValues[name] ?? current?.id ?? ''}
                                    onChange={(e) =>
                                      setLinkValues((old) => ({ ...old, [name]: e.target.value }))
                                    }
                                    options={accountOptions(postable, 'Not linked', current)}
                                  />
                                </>
                              ) : current ? (
                                label(current)
                              ) : (
                                'Not linked'
                              )}
                            </Td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </section>
            ),
          )}
          {canWrite && (
            <>
              <Status state={linkState} success="Links saved" />
              <div className={styles.formEnd}>
                <Button type="submit" disabled={linkPending}>
                  Save links
                </Button>
              </div>
            </>
          )}
        </form>
      </Panel>
    </>
  );
}
