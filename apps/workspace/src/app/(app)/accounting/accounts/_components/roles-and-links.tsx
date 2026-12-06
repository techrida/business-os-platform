'use client';

import type {
  GlAccountDto,
  GlAccountLinkDto,
  GlAccountRoleDto,
  GlLinkOwnerDto,
} from '@bos/contracts';
import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import { setGlAccountLinksAction, setGlAccountRolesAction } from '../actions';
import { initialGlFormState, type GlFormState } from '../_lib/state';

export interface RolesAndLinksProps {
  roles: readonly GlAccountRoleDto[];
  owners: readonly GlLinkOwnerDto[];
  links: readonly GlAccountLinkDto[];
  accounts: readonly GlAccountDto[];
  canWrite: boolean;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replaceAll('_', ' ');
const accountText = (a: { code: string; name: string }) => `${a.code} ${a.name}`;

/** One form's action state, with a refresh after each success so the page shows the saved values. */
function useGlForm(action: (prev: GlFormState, form: FormData) => Promise<GlFormState>) {
  const router = useRouter();
  const [initial] = useState(() => initialGlFormState(crypto.randomUUID()));
  const [state, dispatch, pending] = useActionState(action, initial);
  useEffect(() => {
    if (state.done) router.refresh();
  }, [state, router]);
  return { state, dispatch, pending };
}

function Outcome({ state, saved }: { state: GlFormState; saved: string }) {
  if (state.error) {
    return (
      <Alert
        tone="error"
        role="alert"
        actions={
          state.reload ? <a href="/accounting/accounts?view=links">Reload this page</a> : null
        }
      >
        {state.error}
      </Alert>
    );
  }
  // A refused select is marked on its row; say why once above the button.
  const rowError = Object.entries(state.errors ?? {}).find(
    ([name]) => name.startsWith('role.') || name.startsWith('link.'),
  );
  if (rowError) {
    return (
      <Alert tone="error" role="alert">
        {rowError[1]}
      </Alert>
    );
  }
  if (!state.done) return null;
  return (
    <Alert tone="success" role="status">
      {state.pending ? 'Sent for approval' : saved}
    </Alert>
  );
}

/** The account each posting role uses, and the account each linked record posts to. */
export function RolesAndLinks({ roles, owners, links, accounts, canWrite }: RolesAndLinksProps) {
  const postable = accounts.filter((a) => a.isPostable && a.status === 'active');
  const rolesForm = useGlForm(setGlAccountRolesAction);
  const linksForm = useGlForm(setGlAccountLinksAction);
  const linkOf = (ownerType: string, ownerId: string, purpose: string) =>
    links.find((l) => l.ownerType === ownerType && l.ownerId === ownerId && l.purpose === purpose);

  return (
    <>
      <Panel title="Account roles">
        <form noValidate action={rolesForm.dispatch}>
          <input type="hidden" name="idempotencyKey" value={rolesForm.state.key} />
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
              {roles.map((role) => {
                const current = role.account?.id ?? '';
                return (
                  <tr key={role.roleKey}>
                    <Td>{role.label}</Td>
                    <Td>
                      {canWrite ? (
                        <>
                          <input type="hidden" name={`current.${role.roleKey}`} value={current} />
                          <Select
                            name={`role.${role.roleKey}`}
                            aria-label={`Account for ${role.label}`}
                            aria-invalid={
                              rolesForm.state.errors?.[`role.${role.roleKey}`] ? true : undefined
                            }
                            defaultValue={current}
                            options={[
                              { value: '', label: 'Not set' },
                              ...postable
                                .filter((a) => a.type === role.accountType)
                                .map((a) => ({ value: a.id, label: accountText(a) })),
                            ]}
                          />
                        </>
                      ) : role.account ? (
                        accountText(role.account)
                      ) : (
                        'Not set'
                      )}
                    </Td>
                    <Td nowrap>{role.effectiveFrom ?? ''}</Td>
                    <Td>{role.required ? 'Required' : ''}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {canWrite ? (
            <>
              <Field label="Starts on" error={rolesForm.state.errors?.rolesFrom}>
                {(control) => <DatePicker {...control} name="rolesFrom" required />}
              </Field>
              <Outcome state={rolesForm.state} saved="Roles saved" />
              <Button
                type="submit"
                disabled={rolesForm.pending}
                aria-busy={rolesForm.pending || undefined}
              >
                Save roles
              </Button>
            </>
          ) : null}
        </form>
      </Panel>

      <Panel title="Links">
        <form noValidate action={linksForm.dispatch}>
          <input type="hidden" name="idempotencyKey" value={linksForm.state.key} />
          {owners.map((owner) =>
            owner.rows.length === 0 ? (
              <p key={owner.ownerType}>No {owner.label.toLowerCase()} records yet.</p>
            ) : (
              <Table key={owner.ownerType} caption={owner.label}>
                <thead>
                  <tr>
                    <Th>Record</Th>
                    {owner.purposes.map((purpose) => (
                      <Th key={purpose}>{capital(purpose)}</Th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {owner.rows.map((row) => (
                    <tr key={row.ownerId}>
                      <Td>
                        {row.label} {row.active ? null : <Badge tone="neutral">Inactive</Badge>}
                      </Td>
                      {owner.purposes.map((purpose) => {
                        const field = `${owner.ownerType}.${row.ownerId}.${purpose}`;
                        const link = linkOf(owner.ownerType, row.ownerId, purpose);
                        const current = link?.account.id ?? '';
                        return (
                          <Td key={purpose}>
                            {canWrite ? (
                              <>
                                <input
                                  type="hidden"
                                  name={`currentLink.${field}`}
                                  value={current}
                                />
                                <Select
                                  name={`link.${field}`}
                                  aria-label={`${capital(purpose)} account for ${row.label}`}
                                  aria-invalid={
                                    linksForm.state.errors?.[`link.${field}`] ? true : undefined
                                  }
                                  defaultValue={current}
                                  options={[
                                    { value: '', label: 'Not linked' },
                                    ...postable.map((a) => ({
                                      value: a.id,
                                      label: accountText(a),
                                    })),
                                  ]}
                                />
                              </>
                            ) : link ? (
                              accountText(link.account)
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
            ),
          )}
          {canWrite ? (
            <>
              {linksForm.state.errors?.links ? (
                <Alert tone="error" role="alert">
                  {linksForm.state.errors.links}
                </Alert>
              ) : null}
              <Outcome state={linksForm.state} saved="Links saved" />
              <Button
                type="submit"
                disabled={linksForm.pending}
                aria-busy={linksForm.pending || undefined}
              >
                Save links
              </Button>
            </>
          ) : null}
        </form>
      </Panel>
    </>
  );
}
