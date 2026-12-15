'use client';

import { Fragment, useActionState, useState } from 'react';

import {
  GL_ACCOUNT_ROLES,
  GL_LINK_OWNERS,
  type GlAccountRoleKey,
  type PostingRuleInput,
  type PostingRuleSetDetailDto,
  type PostingAccountSource,
  postingEventType,
} from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { DecimalInput } from '@/components/ui/number-input';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';

import { saveRulesAction } from './actions';
import { conditionText, rulesOf, toRuleInput } from './_lib/rules-model';
import { initialRulesFormState } from './_lib/state';
import styles from './posting-rules.module.css';

export interface RuleEditorProps {
  ruleSet: PostingRuleSetDetailDto;
  eventType: string;
  accounts: readonly { id: string; code: string; name: string }[];
}

const roles = GL_ACCOUNT_ROLES;
const purposes = [
  ...new Set(
    GL_LINK_OWNERS.flatMap((owner) => owner.purposes).filter((purpose) => purpose !== 'self'),
  ),
];

interface EditorRow {
  key: string;
  rule: PostingRuleInput;
}

function withoutAccount(
  row: PostingRuleInput,
): Omit<PostingRuleInput, 'roleKey' | 'linkPurpose' | 'glAccountId'> {
  const base = { ...row };
  delete base.roleKey;
  delete base.linkPurpose;
  delete base.glAccountId;
  return base;
}

function accountValue(row: PostingRuleInput): string {
  if (row.accountSource === 'role') return row.roleKey ?? '';
  if (row.accountSource === 'link') return row.linkPurpose ?? '';
  return row.glAccountId ?? '';
}

export function RuleEditor({ ruleSet, eventType, accounts }: RuleEditorProps) {
  const components = postingEventType(eventType)?.components ?? [];
  const [editorRows, setEditorRows] = useState<EditorRow[]>(() =>
    rulesOf(ruleSet.rules, eventType).map((rule) => ({
      key: crypto.randomUUID(),
      rule: toRuleInput(rule),
    })),
  );
  const rows = editorRows.map(({ rule }) => rule);
  const [initialKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState(
    saveRulesAction,
    initialRulesFormState(initialKey),
  );

  if (components.length === 0) {
    return <Alert tone="info">This kind of document has no parts to post.</Alert>;
  }

  const update = (index: number, next: (row: PostingRuleInput) => PostingRuleInput) => {
    setEditorRows((current) =>
      current.map((entry, i) => (i === index ? { ...entry, rule: next(entry.rule) } : entry)),
    );
  };

  const chooseAccount = (index: number, value: string) => {
    update(index, (row) => {
      const base = withoutAccount(row);
      if (row.accountSource === 'role') {
        return value === '' ? base : { ...base, roleKey: value as GlAccountRoleKey };
      }
      if (row.accountSource === 'link')
        return value === '' ? base : { ...base, linkPurpose: value };
      return value === '' ? base : { ...base, glAccountId: value };
    });
  };

  const addLine = () => {
    const componentKey = components[0]?.key ?? '';
    setEditorRows((current) => {
      const highest = current
        .filter((entry) => entry.rule.componentKey === componentKey)
        .reduce((max, entry) => Math.max(max, entry.rule.lineNo), 0);
      return [
        ...current,
        {
          key: crypto.randomUUID(),
          rule: {
            eventType,
            componentKey,
            lineNo: highest + 1,
            side: 'debit',
            accountSource: 'role',
            carryDimensions: [],
          },
        },
      ];
    });
  };

  return (
    <form noValidate action={formAction}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="id" value={ruleSet.id} />
      <input type="hidden" name="expectedVersion" value={ruleSet.rowVersion} />
      <input type="hidden" name="eventType" value={eventType} />
      <input type="hidden" name="rules" value={JSON.stringify(rows)} />
      <Table caption="Edit the rules of this kind of document" minWidth={980}>
        <thead>
          <tr>
            <Th>Part</Th>
            <Th>Line</Th>
            <Th>Side</Th>
            <Th>Account from</Th>
            <Th>Account</Th>
            <Th>Condition</Th>
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {editorRows.map(({ key, rule: row }, index) => {
            const error = state.errors?.[`row.${index}`];
            return (
              <Fragment key={key}>
                <tr>
                  <Th scope="row">
                    <Select
                      aria-label="Part"
                      value={row.componentKey}
                      onChange={(event) =>
                        update(index, (current) => ({
                          ...current,
                          componentKey: event.target.value,
                        }))
                      }
                    >
                      {components.map((component) => (
                        <option key={component.key} value={component.key}>
                          {component.meaning}
                        </option>
                      ))}
                    </Select>
                  </Th>
                  <Td>
                    <DecimalInput
                      aria-label="Line"
                      intDigits={9}
                      scale={0}
                      min="1"
                      value={String(row.lineNo)}
                      onValueChange={(value) =>
                        update(index, (current) => ({ ...current, lineNo: Number(value) }))
                      }
                    />
                  </Td>
                  <Td>
                    <Select
                      aria-label="Side"
                      value={row.side}
                      onChange={(event) =>
                        update(index, (current) => ({
                          ...current,
                          side: event.target.value as 'debit' | 'credit',
                        }))
                      }
                    >
                      <option value="debit">Debit</option>
                      <option value="credit">Credit</option>
                    </Select>
                  </Td>
                  <Td>
                    <Select
                      aria-label="Account from"
                      value={row.accountSource}
                      onChange={(event) =>
                        update(index, (current) => ({
                          ...withoutAccount(current),
                          accountSource: event.target.value as PostingAccountSource,
                        }))
                      }
                    >
                      <option value="role">Role</option>
                      <option value="link">Link</option>
                      <option value="fixed">Account</option>
                    </Select>
                  </Td>
                  <Td>
                    {row.accountSource === 'role' ? (
                      <Select
                        aria-label="Role"
                        value={accountValue(row)}
                        onChange={(event) => chooseAccount(index, event.target.value)}
                      >
                        <option value="">Choose a role</option>
                        {roles.map((role) => (
                          <option key={role.key} value={role.key}>
                            {role.label}
                          </option>
                        ))}
                      </Select>
                    ) : row.accountSource === 'link' ? (
                      <Select
                        aria-label="Link"
                        value={accountValue(row)}
                        onChange={(event) => chooseAccount(index, event.target.value)}
                      >
                        <option value="">Choose a link</option>
                        {purposes.map((purpose) => (
                          <option key={purpose} value={purpose}>
                            {purpose
                              .replaceAll('_', ' ')
                              .replace(/^./, (letter) => letter.toUpperCase())}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Select
                        aria-label="Account"
                        value={accountValue(row)}
                        onChange={(event) => chooseAccount(index, event.target.value)}
                      >
                        <option value="">Choose an account</option>
                        {accounts.map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.code} {account.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Td>
                  <Td>{conditionText(row.condition)}</Td>
                  <Td>
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setEditorRows((current) => current.filter((_, i) => i !== index))
                      }
                      disabled={pending}
                    >
                      Remove
                    </Button>
                  </Td>
                </tr>
                {error ? (
                  <tr>
                    <Td colSpan={7} className={styles.rowError}>
                      {error}
                    </Td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </Table>
      <div className={styles.editorActions}>
        <Button variant="secondary" onClick={addLine} disabled={pending}>
          Add line
        </Button>
        <Button type="submit" disabled={pending}>
          Save rules
        </Button>
      </div>
      {state.done ? (
        <p className={styles.status} role="status">
          Rules saved
        </p>
      ) : null}
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={
            state.reload ? (
              <LinkButton
                variant="secondary"
                href={`/settings/posting-rules?set=${ruleSet.id}&event=${encodeURIComponent(eventType)}`}
              >
                Reload
              </LinkButton>
            ) : null
          }
        >
          {state.error}
        </Alert>
      ) : null}
    </form>
  );
}
