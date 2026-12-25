'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  PROJECT_BUSINESS_CATEGORIES,
  PROJECT_TYPES,
  ProjectTeamMemberSchema,
  type ProjectDto,
  type ProjectTeamMember,
  type UpdateProjectPlanBody,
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
import { BUSINESS_CATEGORY_LABEL, canEditPlan, label, projectCommand } from '../../_lib/model';
import styles from '../../_components/projects.module.css';

type PlanFields = {
  name: string;
  scope: string;
  type: ProjectDto['type'];
  businessCategory: ProjectDto['businessCategory'];
  plannedStart: string | null;
  plannedEnd: string | null;
};
type PlanPatch = Omit<UpdateProjectPlanBody, 'expectedVersion'>;
type TextField = 'name' | 'scope';
const TEXT_FIELDS: readonly TextField[] = ['name', 'scope'];
const AUTOSAVE_DELAY_MS = 600;

function planFieldsOf(project: ProjectDto): PlanFields {
  return {
    name: project.name,
    scope: project.scope,
    type: project.type,
    businessCategory: project.businessCategory,
    plannedStart: project.plannedStart,
    plannedEnd: project.plannedEnd,
  };
}

function samePlan(a: PlanFields, b: PlanFields): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.scope === b.scope &&
    a.type === b.type &&
    a.businessCategory === b.businessCategory &&
    a.plannedStart === b.plannedStart &&
    a.plannedEnd === b.plannedEnd
  );
}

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
  const [fields, setFields] = useState<PlanFields>(() => planFieldsOf(project));
  const fieldsRef = useRef(fields);
  const savedFieldsRef = useRef<PlanFields>(planFieldsOf(project));
  const queuedFieldsRef = useRef<PlanFields>(planFieldsOf(project));
  const versionRef = useRef(project.version);
  const [team, setTeam] = useState(project.team);
  const teamRef = useRef(project.team);
  const savedTeamRef = useRef(project.team);
  const [member, setMember] = useState<ProjectTeamMember | null>(null);
  const [editing, setEditing] = useState(false);
  const [remove, setRemove] = useState<ProjectTeamMember | null>(null);
  const [memberError, setMemberError] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState('');
  const queueRef = useRef<PlanPatch[]>([]);
  const runningRef = useRef(false);
  const aliveRef = useRef(true);
  const timersRef = useRef<Record<TextField, number | undefined>>({
    name: undefined,
    scope: undefined,
  });
  const dateError =
    fields.plannedStart && fields.plannedEnd && fields.plannedStart > fields.plannedEnd
      ? 'The planned end cannot be before the planned start'
      : '';
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? 'Name unavailable';

  function clearDebounceTimers() {
    for (const field of TEXT_FIELDS) {
      const timer = timersRef.current[field];
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timersRef.current[field] = undefined;
      }
    }
  }

  function hasPendingTimers() {
    return TEXT_FIELDS.some((field) => timersRef.current[field] !== undefined);
  }

  function baselineFields(): PlanFields {
    return runningRef.current || queueRef.current.length > 0
      ? queuedFieldsRef.current
      : savedFieldsRef.current;
  }

  function applyPlan(next: PlanFields) {
    fieldsRef.current = next;
    setFields(next);
  }

  async function runQueue() {
    if (runningRef.current) return;
    runningRef.current = true;
    let savedAny = false;
    try {
      while (aliveRef.current && queueRef.current.length > 0) {
        const patch = queueRef.current.shift();
        if (patch === undefined) break;
        setSaveStatus('saving');
        setSaveError('');
        try {
          const updated = await projectCommand(`/api/projects/${project.id}/plan`, 'PATCH', {
            expectedVersion: versionRef.current,
            ...patch,
          });
          savedAny = true;
          versionRef.current = updated.version;
          savedFieldsRef.current = planFieldsOf(updated);
          if (queueRef.current.length === 0) queuedFieldsRef.current = planFieldsOf(updated);
          savedTeamRef.current = updated.team;
          if (patch.team !== undefined && !queueRef.current.some((p) => p.team !== undefined)) {
            teamRef.current = updated.team;
            setTeam(updated.team);
          }
          if (aliveRef.current) {
            setSaveStatus('saved');
            setSaveError('');
          }
        } catch (error) {
          const hadTeamChange =
            patch.team !== undefined || queueRef.current.some((p) => p.team !== undefined);
          queueRef.current = [];
          queuedFieldsRef.current = { ...savedFieldsRef.current };
          if (hadTeamChange) {
            teamRef.current = savedTeamRef.current;
            setTeam(savedTeamRef.current);
          }
          if (aliveRef.current) {
            setSaveStatus('error');
            setSaveError(error instanceof Error ? error.message : 'Could not save the plan.');
          }
          break;
        }
      }
    } finally {
      runningRef.current = false;
      if (aliveRef.current && queueRef.current.length > 0 && editable) {
        void runQueue();
      } else if (aliveRef.current && savedAny && !hasPendingTimers()) {
        router.refresh();
      }
    }
  }

  function enqueuePlan(patch: PlanPatch) {
    if (!editable) return;
    if (Object.keys(patch).length === 0) return;
    const base = baselineFields();
    queuedFieldsRef.current = {
      ...base,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      ...(patch.businessCategory !== undefined ? { businessCategory: patch.businessCategory } : {}),
      ...(patch.plannedStart !== undefined ? { plannedStart: patch.plannedStart } : {}),
      ...(patch.plannedEnd !== undefined ? { plannedEnd: patch.plannedEnd } : {}),
    };
    queueRef.current.push(patch);
    if (!runningRef.current) void runQueue();
    else setSaveStatus('saving');
  }

  function flushField(field: TextField) {
    const timer = timersRef.current[field];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current[field] = undefined;
    }
    if (!editable) return;
    const current = fieldsRef.current;
    const base = baselineFields();
    if (field === 'name') {
      const name = current.name.trim();
      if (name === '' || name === base.name) return;
      enqueuePlan({ name });
      return;
    }
    if (current.scope === base.scope) return;
    enqueuePlan({ scope: current.scope });
  }

  function scheduleField(field: TextField) {
    const existing = timersRef.current[field];
    if (existing !== undefined) window.clearTimeout(existing);
    timersRef.current[field] = window.setTimeout(() => {
      timersRef.current[field] = undefined;
      flushField(field);
    }, AUTOSAVE_DELAY_MS);
  }

  function updateDate(key: 'plannedStart' | 'plannedEnd', value: string | null) {
    const next: PlanFields =
      key === 'plannedStart'
        ? { ...fieldsRef.current, plannedStart: value }
        : { ...fieldsRef.current, plannedEnd: value };
    applyPlan(next);
    if (next.plannedStart && next.plannedEnd && next.plannedStart > next.plannedEnd) return;
    const base = baselineFields();
    const patch: PlanPatch = {};
    if (next.plannedStart !== base.plannedStart) patch.plannedStart = next.plannedStart;
    if (next.plannedEnd !== base.plannedEnd) patch.plannedEnd = next.plannedEnd;
    enqueuePlan(patch);
  }

  function saveTeam(nextTeam: ProjectTeamMember[]) {
    if (!editable) return;
    teamRef.current = nextTeam;
    setTeam(nextTeam);
    enqueuePlan({ team: nextTeam });
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      queueRef.current = [];
      clearDebounceTimers();
    };
  }, []);

  useEffect(() => {
    if (project.version <= versionRef.current) return;
    versionRef.current = project.version;
    const externalFields = planFieldsOf(project);
    const clean = samePlan(fieldsRef.current, savedFieldsRef.current);
    savedFieldsRef.current = externalFields;
    if (!runningRef.current && queueRef.current.length === 0) {
      queuedFieldsRef.current = externalFields;
    }
    if (clean) {
      fieldsRef.current = externalFields;
      setFields(externalFields);
    }
    savedTeamRef.current = project.team;
    if (!queueRef.current.some((p) => p.team !== undefined)) {
      teamRef.current = project.team;
      setTeam(project.team);
    }
  }, [project]);

  return (
    <div className={styles.stack}>
      {saveStatus !== 'idle' && (
        <span
          className={styles.muted}
          role={saveStatus === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {saveStatus === 'saving'
            ? 'Saving…'
            : saveStatus === 'saved'
              ? 'Saved'
              : saveError || 'Could not save the plan.'}
        </span>
      )}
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
          <form className={styles.stack} noValidate onSubmit={(event) => event.preventDefault()}>
            <Field label="Name">
              {(p) => (
                <Input
                  {...p}
                  name="name"
                  value={fields.name}
                  required
                  maxLength={200}
                  onChange={(e) => {
                    applyPlan({ ...fieldsRef.current, name: e.target.value });
                    scheduleField('name');
                  }}
                  onBlur={() => flushField('name')}
                />
              )}
            </Field>
            <div className={styles.grid}>
              <Field label="Type">
                {(p) => (
                  <Select
                    {...p}
                    name="type"
                    value={fields.type}
                    options={PROJECT_TYPES.map((value) => ({ value, label: label(value) }))}
                    onChange={(e) => {
                      const value = PROJECT_TYPES.find((type) => type === e.target.value);
                      if (!value) return;
                      applyPlan({ ...fieldsRef.current, type: value });
                      if (value !== baselineFields().type) enqueuePlan({ type: value });
                    }}
                  />
                )}
              </Field>
              <Field label="Business category" optional>
                {(p) => (
                  <Select
                    {...p}
                    name="businessCategory"
                    value={fields.businessCategory ?? ''}
                    placeholder="Not set"
                    options={PROJECT_BUSINESS_CATEGORIES.map((value) => ({
                      value,
                      label: BUSINESS_CATEGORY_LABEL[value],
                    }))}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const value =
                        raw === ''
                          ? null
                          : (PROJECT_BUSINESS_CATEGORIES.find((c) => c === raw) ?? null);
                      applyPlan({ ...fieldsRef.current, businessCategory: value });
                      if (value !== baselineFields().businessCategory)
                        enqueuePlan({ businessCategory: value });
                    }}
                  />
                )}
              </Field>
            </div>
            <Field label="Scope">
              {(p) => (
                <Textarea
                  {...p}
                  name="scope"
                  value={fields.scope}
                  maxLength={20000}
                  rows={5}
                  onChange={(e) => {
                    applyPlan({ ...fieldsRef.current, scope: e.target.value });
                    scheduleField('scope');
                  }}
                  onBlur={() => flushField('scope')}
                />
              )}
            </Field>
            <div className={styles.grid}>
              <Field label="Planned Start">
                {(p) => (
                  <DatePicker
                    {...p}
                    name="plannedStart"
                    value={fields.plannedStart ?? ''}
                    onChange={(value) => updateDate('plannedStart', value || null)}
                  />
                )}
              </Field>
              <Field label="Planned End" error={dateError}>
                {(p) => (
                  <DatePicker
                    {...p}
                    name="plannedEnd"
                    value={fields.plannedEnd ?? ''}
                    onChange={(value) => updateDate('plannedEnd', value || null)}
                  />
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
        description={editable ? 'Team changes are saved straight away.' : undefined}
        actions={
          editable && (
            <Button
              variant="secondary"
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
              if (!editing && teamRef.current.some((p) => p.userId === member.userId)) {
                setMemberError('This person is already on the team.');
                return;
              }
              const nextTeam = editing
                ? teamRef.current.map((p) => (p.userId === member.userId ? parsed.data : p))
                : [...teamRef.current, parsed.data];
              setMember(null);
              saveTeam(nextTeam);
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
                  name="projectRole"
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
                  name="joinedOn"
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
            const nextTeam = teamRef.current.filter((p) => p.userId !== remove.userId);
            setRemove(null);
            saveTeam(nextTeam);
          }}
        />
      )}
    </div>
  );
}
