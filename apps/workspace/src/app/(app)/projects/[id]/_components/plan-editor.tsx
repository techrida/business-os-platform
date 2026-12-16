'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  UpdateProjectPlanBodySchema,
  PROJECT_BUSINESS_CATEGORIES,
  PROJECT_TYPES,
  ProjectTeamMemberSchema,
  type ProjectDto,
  type ProjectTeamMember,
} from '@bos/contracts';
import { Panel, FactList } from '@/components/ui/panel';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { DatePicker } from '@/components/ui/date-picker';
import { Button } from '@/components/ui/button';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { Table, Th, Td } from '@/components/ui/table';
import { Tooltip } from '@/components/ui/tooltip';
import { Alert } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { BUSINESS_CATEGORY_LABEL, canEditPlan, label, projectCommand } from '../../_lib/model';
import styles from '../../_components/projects.module.css';

export function PlanEditor({
  project,
  mayWrite,
  people,
}: {
  project: ProjectDto;
  mayWrite: boolean;
  people: MemberOption[];
}) {
  const router = useRouter();
  const editable = canEditPlan(project, mayWrite);
  const [team, setTeam] = useState(project.team);
  const [member, setMember] = useState<ProjectTeamMember | null>(null);
  const [editing, setEditing] = useState(false);
  const [remove, setRemove] = useState<ProjectTeamMember | null>(null);
  const [error, setError] = useState('');
  const [memberError, setMemberError] = useState('');
  const [busy, setBusy] = useState(false);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'Name unavailable';
  return (
    <div className={styles.stack}>
      <Panel
        title="Scope & Plan"
        description={
          !editable
            ? project.status === 'draft' || project.status === 'planned'
              ? 'You have read-only access to this plan.'
              : 'Plan changes go through Change Requests.'
            : undefined
        }
      >
        {editable ? (
          <form
            id="project-plan"
            className={styles.stack}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const fields = Object.fromEntries(new FormData(event.currentTarget));
              const parsed = UpdateProjectPlanBodySchema.safeParse({
                expectedVersion: project.version,
                name: fields.name,
                scope: fields.scope,
                plannedStart: fields.plannedStart || null,
                plannedEnd: fields.plannedEnd || null,
                type: fields.type,
                businessCategory: fields.businessCategory || null,
                ...(team !== project.team ? { team } : {}),
              });
              if (!parsed.success) {
                setError(parsed.error.issues.map((i) => i.message).join('. '));
                return;
              }
              void (async () => {
                setBusy(true);
                setError('');
                try {
                  await projectCommand(`/api/projects/${project.id}/plan`, 'PATCH', parsed.data);
                  toast.success('Plan saved');
                  router.refresh();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not save plan.');
                  toast.error('Could not save plan');
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            {error && (
              <Alert tone="error" role="alert">
                {error}
              </Alert>
            )}
            <Field label="Name">
              {(p) => (
                <Input {...p} name="name" defaultValue={project.name} required maxLength={200} />
              )}
            </Field>
            <div className={styles.grid}>
              <Field label="Type">
                {(p) => (
                  <Select
                    {...p}
                    name="type"
                    defaultValue={project.type}
                    options={PROJECT_TYPES.map((value) => ({ value, label: label(value) }))}
                  />
                )}
              </Field>
              <Field label="Business category" optional>
                {(p) => (
                  <Select
                    {...p}
                    name="businessCategory"
                    defaultValue={project.businessCategory ?? ''}
                    placeholder="Not set"
                    options={PROJECT_BUSINESS_CATEGORIES.map((value) => ({
                      value,
                      label: BUSINESS_CATEGORY_LABEL[value],
                    }))}
                  />
                )}
              </Field>
            </div>
            <Field label="Scope">
              {(p) => (
                <Textarea
                  {...p}
                  name="scope"
                  defaultValue={project.scope}
                  maxLength={20000}
                  rows={5}
                />
              )}
            </Field>
            <div className={styles.grid}>
              <Field label="Planned Start">
                {(p) => (
                  <DatePicker
                    {...p}
                    name="plannedStart"
                    defaultValue={project.plannedStart ?? ''}
                  />
                )}
              </Field>
              <Field label="Planned End">
                {(p) => (
                  <DatePicker {...p} name="plannedEnd" defaultValue={project.plannedEnd ?? ''} />
                )}
              </Field>
            </div>
          </form>
        ) : (
          <FactList
            facts={[
              { key: 'name', label: 'Name', value: project.name },
              { key: 'type', label: 'Type', value: label(project.type) },
              {
                key: 'category',
                label: 'Business category',
                value: project.businessCategory
                  ? BUSINESS_CATEGORY_LABEL[project.businessCategory]
                  : 'Not set',
              },
              { key: 'start', label: 'Planned Start', value: project.plannedStart ?? 'Not set' },
              { key: 'end', label: 'Planned End', value: project.plannedEnd ?? 'Not set' },
              {
                key: 'scope',
                label: 'Scope',
                wide: true,
                value: <span className={styles.scope}>{project.scope || 'Not set'}</span>,
              },
            ]}
          />
        )}
      </Panel>
      <Panel
        title="Team Roster"
        description={editable ? 'Team changes are saved with the plan.' : undefined}
        actions={
          editable && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setMemberError('');
                setMember({ userId: '', projectRole: '', joinedOn: '' });
              }}
            >
              Add Team Member
            </Button>
          )
        }
      >
        {team.length ? (
          <Table caption="Project team">
            <thead>
              <tr>
                <Th>Team Member</Th>
                <Th>Project Role</Th>
                <Th>Joined On</Th>
                {editable && <Th>Actions</Th>}
              </tr>
            </thead>
            <tbody>
              {team.map((person) => (
                <tr key={person.userId}>
                  <Td>{nameOf(person.userId)}</Td>
                  <Td>{person.projectRole}</Td>
                  <Td>{person.joinedOn}</Td>
                  {editable && (
                    <Td>
                      <div className={styles.actions}>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={busy}
                          aria-label={`Edit ${nameOf(person.userId)}`}
                          onClick={() => {
                            setEditing(true);
                            setMemberError('');
                            setMember({ ...person });
                          }}
                        >
                          Edit
                        </Button>
                        <Tooltip
                          content={
                            person.userId === project.projectManagerUserId
                              ? 'The Project Manager stays on the team. Reassign the project to change its manager.'
                              : undefined
                          }
                        >
                          <Button
                            size="small"
                            variant="tertiary"
                            disabled={busy}
                            aria-disabled={
                              person.userId === project.projectManagerUserId ? true : undefined
                            }
                            aria-label={`Remove ${nameOf(person.userId)}`}
                            onClick={() => {
                              if (person.userId !== project.projectManagerUserId) setRemove(person);
                            }}
                          >
                            Remove
                          </Button>
                        </Tooltip>
                      </div>
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <p className={styles.muted}>No team members yet.</p>
        )}
        {editable && (
          <div className={styles.actions}>
            <Button type="submit" form="project-plan" disabled={busy}>
              Save Plan & Team
            </Button>
          </div>
        )}
      </Panel>
      {member && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setMember(null);
          }}
          title={editing ? 'Edit Team Member' : 'Add Team Member'}
          footer={
            <>
              <Button variant="secondary" onClick={() => setMember(null)}>
                Cancel
              </Button>
              <Button type="submit" form="team-member">
                {editing ? 'Save Member' : 'Add Member'}
              </Button>
            </>
          }
        >
          <form
            id="team-member"
            className={styles.stack}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const parsed = ProjectTeamMemberSchema.safeParse(member);
              if (!parsed.success) {
                setMemberError('Choose a member, enter a project role and joined date.');
                return;
              }
              if (!editing && team.some((p) => p.userId === member.userId)) {
                setMemberError('This person is already on the team.');
                return;
              }
              setTeam((old) =>
                editing
                  ? old.map((p) => (p.userId === member.userId ? parsed.data : p))
                  : [...old, parsed.data],
              );
              setMember(null);
            }}
          >
            {memberError && (
              <Alert tone="error" role="alert">
                {memberError}
              </Alert>
            )}
            <Field label="Team Member">
              {(p) => (
                <MemberPicker
                  labelledBy={p['aria-labelledby']}
                  people={people.filter((p) =>
                    editing ? p.id === member.userId : !team.some((t) => t.userId === p.id),
                  )}
                  value={member.userId}
                  disabled={editing}
                  onChange={(userId) => setMember({ ...member, userId })}
                  required
                />
              )}
            </Field>
            <Field label="Project Role">
              {(p) => (
                <Input
                  {...p}
                  value={member.projectRole}
                  onChange={(e) => setMember({ ...member, projectRole: e.target.value })}
                  required
                  maxLength={80}
                />
              )}
            </Field>
            <Field label="Joined On">
              {(p) => (
                <DatePicker
                  {...p}
                  value={member.joinedOn}
                  onChange={(joinedOn) => setMember({ ...member, joinedOn })}
                  required
                  readOnly={editing}
                />
              )}
            </Field>
          </form>
        </Dialog>
      )}
      {remove && (
        <ConfirmDialog
          open
          title="Remove Team Member"
          description={`Remove ${nameOf(remove.userId)} from the project team?`}
          confirmLabel="Remove"
          destructive
          onOpenChange={(open) => {
            if (!open) setRemove(null);
          }}
          onConfirm={() => {
            setTeam((old) => old.filter((p) => p.userId !== remove.userId));
            setRemove(null);
          }}
        />
      )}
    </div>
  );
}
