'use client';

import {
  APPROVAL_FACTS,
  DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE,
  ROLE_KEYS,
  WorkflowSpecSchema,
  type ApprovalFact,
  type RoleKey,
  type StepKind,
} from '@bos/contracts';
import {
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { MemberPicker } from '@/components/ui/member-picker';
import { DecimalInput } from '@/components/ui/number-input';
import { SuggestInput } from '@/components/ui/suggest-input';

import { IDLE, type ActionState } from '../action-state';
import adminStyles from '../admin.module.css';
import { FormStatus } from '../ui';
import { builderFacts, newLeaf, personFacts } from './condition-form';
import styles from './editor.module.css';
import { FallbackRoles } from './fallback-roles';
import { RuleBuilder } from './rule-builder';
import {
  emptyRule,
  emptySpecForm,
  emptyStep,
  formToSpec,
  headIssues,
  parseSpecJson,
  specToForm,
  type HeadField,
  type RuleForm,
  type SpecForm,
  type StepForm,
} from './spec-form';
import { memberOptions, type UserOption } from './user-field';
import { roleLabel, workflowTypeLabel } from './labels';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';

type SlaDefaults = Parameters<typeof emptySpecForm>[1];

type ServerAction = (previous: ActionState, formData: FormData) => Promise<ActionState>;

interface Initial {
  mode: 'form' | 'json';
  form: SpecForm;
  json: string;
  notes: string[];
}

// CSS-module lookups are `string | undefined` under noUncheckedIndexedAccess; Field wants a string.
const SPAN = styles.span ?? '';

/**
 * Reminder and escalation hours are whole numbers. The SLA schema sets no maximum; 9 digits matches
 * the default-times card, so a saved default always fits this box.
 */
const HOURS_DIGITS = 9;

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);

/** Opens in form mode when the spec fits the form without loss, otherwise in JSON mode with the reasons. */
function initialState(
  spec: unknown,
  documentType: string,
  sla: SlaDefaults | undefined,
  facts: Readonly<Record<string, readonly ApprovalFact[]>>,
): Initial {
  if (spec === undefined) {
    return { mode: 'form', form: emptySpecForm(documentType, sla), json: '', notes: [] };
  }
  const parsed = WorkflowSpecSchema.safeParse(spec);
  if (!parsed.success) {
    return {
      mode: 'json',
      form: emptySpecForm(documentType, sla),
      json: pretty(spec),
      notes: [
        'The saved spec does not match the current format, so it can only be edited as JSON.',
      ],
    };
  }
  const converted = specToForm(parsed.data, facts[parsed.data.documentType] ?? []);
  if (converted.ok) {
    return { mode: 'form', form: converted.form, json: pretty(parsed.data), notes: [] };
  }
  return {
    mode: 'json',
    form: emptySpecForm(parsed.data.documentType, sla),
    json: pretty(parsed.data),
    notes: converted.reasons,
  };
}

/**
 * One numbered block of the form (Figma Add forms: "01 · The basics" over the section title). The
 * number is decoration, hidden from assistive technology; the heading names the section.
 */
function Section({
  number,
  label,
  title,
  hint,
  children,
}: {
  number: number;
  label: string;
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={styles.section}>
      <div>
        <span aria-hidden="true" className={styles.sectionNumber}>
          {String(number).padStart(2, '0')} · {label}
        </span>
        <h4 id={headingId} className={styles.sectionTitle}>
          {title}
        </h4>
      </div>
      {hint ? <p className={styles.sectionHint}>{hint}</p> : null}
      {children}
    </section>
  );
}

/**
 * Edits a workflow spec as a form: steps (a role, group, person, department head, or a person named on the request,
 * with fallback roles) and rules whose conditions are built from the document type's facts.
 * Raw JSON is for anything the form cannot show. A spec the form cannot represent opens in JSON
 * mode, so nothing is dropped silently. The page decides what saving means: creating a workflow, or
 * adding the next draft version.
 */
export function WorkflowEditor({
  action,
  mode,
  workflowKey,
  sourceVersion,
  documentType,
  initialSpec,
  submitLabel,
  groupKeys,
  users,
  slaDefaults,
  facts = APPROVAL_FACTS,
}: {
  action: ServerAction;
  mode: 'create' | 'version';
  workflowKey?: string;
  sourceVersion?: number | undefined;
  documentType: string;
  initialSpec: unknown;
  submitLabel: string;
  groupKeys: readonly string[];
  users: readonly UserOption[] | null;
  /** The saved default reminder and escalation times a new form starts from; the built-in default when omitted. */
  slaDefaults?: SlaDefaults;
  /** The fact list per document type (GET /v1/admin/workflows/facts); the built-in list when omitted. */
  facts?: Readonly<Record<string, readonly ApprovalFact[]>>;
}) {
  const viewLabelId = useId();
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [loadedVersion, setLoadedVersion] = useState(sourceVersion);
  const [initial, setInitial] = useState(() =>
    initialState(initialSpec, documentType, slaDefaults, facts),
  );
  const [view, setView] = useState<'form' | 'json'>(initial.mode);
  const [form, setForm] = useState<SpecForm>(initial.form);
  const docFacts = facts[form.documentType] ?? [];
  const [json, setJson] = useState(initial.json);
  const [notes, setNotes] = useState<string[]>(initial.notes);
  // Until a rule builder exists, raw JSON is offered only for a saved spec the form cannot show (Kuu, U23-Q4).
  const jsonAvailable = initial.mode === 'json';
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [issues, setIssues] = useState<string[]>([]);
  const [headErrors, setHeadErrors] = useState<Partial<Record<HeadField, string>>>({});
  // A new document type the admin picked while rules exist: it waits for them to confirm removing the rules.
  const [pendingType, setPendingType] = useState<string | null>(null);
  const [confirmReload, setConfirmReload] = useState(false);
  const headError = (field: HeadField): string | undefined =>
    headErrors[field] ?? (state.status === 'error' ? state.fieldErrors?.[field] : undefined);

  const formRef = useRef<HTMLFormElement>(null);
  const issuesRef = useRef<HTMLDivElement>(null);
  // Rows are keyed by position, so after a move or a remove the focused button is a different row's
  // (or gone). The handler names the data-focus targets to try, in order, once the new rows render.
  const pendingFocus = useRef<string[] | null>(null);

  const built = view === 'form' ? formToSpec(form, docFacts) : parseSpecJson(json);
  const lockedType = mode === 'version';
  const stale = lockedType && loadedVersion !== sourceVersion;

  function matches(source: Initial) {
    return (
      view === source.mode &&
      (view === 'form'
        ? JSON.stringify(form) === JSON.stringify(source.form)
        : json === source.json)
    );
  }

  function loadVersion(next: Initial) {
    setLoadedVersion(sourceVersion);
    setInitial(next);
    setForm(next.form);
    setView(next.mode);
    setJson(next.json);
    setNotes(next.notes);
    setIssues([]);
    setHeadErrors({});
  }

  // The server can refresh the source while this editor stays mounted (save or restore).
  // Adopt the new source immediately only if there are no edits to lose.
  if (stale) {
    const next = initialState(initialSpec, documentType, slaDefaults, facts);
    if (matches(initial) || matches(next)) loadVersion(next);
  }

  const patch = (next: Partial<SpecForm>) => setForm((f) => ({ ...f, ...next }));
  const takenIds = [...form.steps.map((s) => s.id), ...form.rules.map((r) => r.step.id)];

  useEffect(() => {
    const targets = pendingFocus.current;
    if (!targets) return;
    pendingFocus.current = null;
    for (const target of targets) {
      const el = formRef.current?.querySelector<HTMLElement>(`[data-focus="${target}"]`);
      if (el && !(el as HTMLButtonElement).disabled) {
        el.focus();
        return;
      }
    }
  });

  // A failed submit or toggle moves focus to the summary, so the problems are read out even when the
  // same ones come back and the summary sits far from the button that was pressed.
  useEffect(() => {
    if (issues.length > 0) issuesRef.current?.focus();
  }, [issues]);

  const updateStep = (i: number, next: Partial<StepForm>) =>
    patch({ steps: form.steps.map((s, n) => (n === i ? { ...s, ...next } : s)) });
  const moveStep = (i: number, by: -1 | 1) => {
    const steps = [...form.steps];
    const target = steps[i + by];
    const moving = steps[i];
    if (!target || !moving) return;
    steps[i + by] = moving;
    steps[i] = target;
    pendingFocus.current =
      by < 0
        ? [`step-${i + by}-up`, `step-${i + by}-down`]
        : [`step-${i + by}-down`, `step-${i + by}-up`];
    patch({ steps });
  };
  const removeStep = (i: number) => {
    pendingFocus.current = [`step-${i}-remove`, `step-${i - 1}-remove`, 'add-step'];
    patch({ steps: form.steps.filter((_, n) => n !== i) });
  };
  const addStep = () => {
    pendingFocus.current = [`step-${form.steps.length}-id`];
    patch({ steps: [...form.steps, emptyStep(takenIds)] });
  };
  const updateRule = (i: number, next: Partial<RuleForm>) =>
    patch({ rules: form.rules.map((r, n) => (n === i ? { ...r, ...next } : r)) });
  const updateRuleStep = (i: number, next: Partial<StepForm>) =>
    patch({
      rules: form.rules.map((r, n) => (n === i ? { ...r, step: { ...r.step, ...next } } : r)),
    });
  const removeRule = (i: number) => {
    pendingFocus.current = [`rule-${i}-remove`, `rule-${i - 1}-remove`, 'add-rule'];
    patch({ rules: form.rules.filter((_, n) => n !== i) });
  };
  const addRule = () => {
    pendingFocus.current = [`rule-${form.rules.length}-id`];
    patch({ rules: [...form.rules, emptyRule(takenIds, form.rules.length, docFacts)] });
  };

  function switchToJson() {
    const out = formToSpec(form, docFacts);
    if (!out.ok) {
      setIssues(out.issues);
      return;
    }
    setIssues([]);
    setJson(pretty(out.spec));
    setView('json');
  }

  function switchToForm() {
    const out = parseSpecJson(json);
    if (!out.ok) {
      setIssues(out.issues);
      return;
    }
    const converted = specToForm(out.spec, facts[out.spec.documentType] ?? []);
    if (!converted.ok) {
      setIssues([]);
      setNotes(converted.reasons);
      return;
    }
    setIssues([]);
    setNotes([]);
    setForm(converted.form);
    setView('form');
  }

  // Catch mistakes here so the admin sees them next to the form; the Server Action checks again.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (stale) {
      event.preventDefault();
      return;
    }
    // In JSON view the spec text carries the type and there is no document type field.
    const head = headIssues({
      mode,
      name,
      key,
      documentType: view === 'form' ? form.documentType : 'json',
    });
    const prefix = 'documentType: ';
    const typeIssue =
      view === 'form' && !built.ok ? built.issues.find((i) => i.startsWith(prefix)) : undefined;
    // A type the API would refuse for another reason (too long, say) still gets its message on the field.
    if (typeIssue !== undefined && head.documentType === undefined) {
      head.documentType = typeIssue.slice(prefix.length);
    }
    const specIssues = built.ok
      ? []
      : view === 'form'
        ? built.issues.filter((i) => !i.startsWith(prefix))
        : built.issues;
    setHeadErrors(head);
    setIssues(specIssues);
    if (Object.keys(head).length > 0 || !built.ok) event.preventDefault();
    if (Object.keys(head).length > 0 && specIssues.length === 0) {
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
    }
  }

  const changeKind = (current: StepForm, kind: StepKind): Partial<StepForm> => {
    switch (kind) {
      case 'department_head':
        return {
          kind,
          target: DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE,
          fallbackRoles: undefined,
          fact: undefined,
        };
      case 'fact_user':
        return {
          kind,
          target: '',
          fact: personFacts(docFacts)[0]?.key ?? '',
          fallbackRoles: ['management'],
        };
      case 'role':
        return {
          kind,
          target: current.kind === 'role' ? current.target : ROLE_KEYS[0],
          fallbackRoles: undefined,
          fact: undefined,
        };
      case 'group':
      case 'user':
        return { kind, target: '', fallbackRoles: undefined, fact: undefined };
    }
  };

  /** The control for a step's role, group or person, depending on its kind. */
  const stepTarget = (step: StepForm, change: (n: Partial<StepForm>) => void) => {
    if (step.kind === 'department_head') {
      return (
        <FallbackRoles
          title="If there is no head, use these roles in order"
          roles={step.fallbackRoles ?? [step.target as RoleKey]}
          onChange={(roles) => change(setFallbacks(step, roles))}
        />
      );
    }
    if (step.kind === 'fact_user') {
      const personFactOptions = personFacts(docFacts);
      const fact = step.fact ?? '';
      return (
        <>
          <Field label="Approver comes from">
            {(control) => (
              <Select {...control} value={fact} onChange={(e) => change({ fact: e.target.value })}>
                {personFactOptions.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
                {fact !== '' && !personFactOptions.some((f) => f.key === fact) ? (
                  <option value={fact}>{fact} (not in the fact list)</option>
                ) : null}
              </Select>
            )}
          </Field>
          <FallbackRoles
            title="If that person cannot approve, use these roles in order"
            roles={step.fallbackRoles ?? []}
            onChange={(roles) => change({ fallbackRoles: roles })}
          />
        </>
      );
    }
    const label = step.kind === 'role' ? 'Role' : step.kind === 'group' ? 'Group' : 'Person';
    return (
      <Field label={label}>
        {(control) =>
          step.kind === 'role' ? (
            <Select
              {...control}
              value={step.target}
              onChange={(e) => change({ target: e.target.value })}
            >
              {ROLE_KEYS.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
            </Select>
          ) : step.kind === 'user' ? (
            <MemberPicker
              labelledBy={control['aria-labelledby']}
              describedBy={control['aria-describedby']}
              people={memberOptions(users ?? [])}
              value={step.target}
              onChange={(target) => change({ target })}
              current={
                step.target !== '' && !(users ?? []).some((u) => u.id === step.target)
                  ? { id: step.target, name: 'Current person (name unavailable)' }
                  : undefined
              }
              placeholder="Choose a person"
              disabled={users === null && step.target === ''}
            />
          ) : (
            <SuggestInput
              {...control}
              value={step.target}
              suggestions={groupKeys}
              autoComplete="off"
              placeholder="Group key"
              onChange={(target) => change({ target })}
            />
          )
        }
      </Field>
    );
  };

  /** Id, kind, target and reason of one approval step; shared by the steps and by a rule's added step. */
  const stepFields = (
    step: StepForm,
    change: (n: Partial<StepForm>) => void,
    focusKey?: string,
  ) => (
    <div className={styles.grid}>
      <Field label="Step id">
        {(control) => (
          <Input
            {...control}
            value={step.id}
            autoComplete="off"
            data-focus={focusKey}
            onChange={(e) => change({ id: e.target.value })}
          />
        )}
      </Field>
      <Field label="Approved by">
        {(control) => (
          <Select
            {...control}
            value={step.kind}
            onChange={(e) => change(changeKind(step, e.target.value as StepKind))}
          >
            <option value="role">A role</option>
            <option value="group">A group</option>
            <option value="user">One person</option>
            <option value="department_head">Department head</option>
            {personFacts(docFacts).length > 0 || step.kind === 'fact_user' ? (
              <option value="fact_user">A person named on the request</option>
            ) : null}
          </Select>
        )}
      </Field>
      {stepTarget(step, change)}
      <Field label="Reason shown to the approver" className={SPAN}>
        {(control) => (
          <Input
            {...control}
            value={step.reason}
            maxLength={500}
            autoComplete="off"
            onChange={(e) => change({ reason: e.target.value })}
          />
        )}
      </Field>
    </div>
  );

  const hasBasics = mode === 'create' || view === 'form';
  const basicsCount = hasBasics ? 1 : 0;

  return (
    <form
      noValidate
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      className={styles.editor}
    >
      {workflowKey ? <input type="hidden" name="key" value={workflowKey} /> : null}
      <input type="hidden" name="spec" value={built.ok ? JSON.stringify(built.spec) : ''} />

      {stale ? (
        <Alert tone="warning" role="alert" title="A newer draft is available.">
          Your unsaved edits are kept here. Load version {sourceVersion} before saving a new draft.
          <ConfirmDialog
            open={confirmReload}
            onOpenChange={setConfirmReload}
            trigger={
              <Button variant="secondary" size="small" onClick={() => setConfirmReload(true)}>
                Load latest version
              </Button>
            }
            title="Discard unsaved edits?"
            description={`Load version ${sourceVersion} instead of the edits in this form.`}
            confirmLabel="Discard edits"
            destructive
            onConfirm={() =>
              loadVersion(initialState(initialSpec, documentType, slaDefaults, facts))
            }
          />
        </Alert>
      ) : null}

      {jsonAvailable ? (
        <div className={styles.toolbar}>
          <span className={styles.toolbarLabel} id={viewLabelId}>
            Editing as
          </span>
          <span role="group" aria-labelledby={viewLabelId} className={styles.toggle}>
            <Button
              size="small"
              variant={view === 'form' ? 'secondary' : 'ghost'}
              aria-pressed={view === 'form'}
              onClick={() => (view === 'form' ? undefined : switchToForm())}
            >
              Form
            </Button>
            <Button
              size="small"
              variant={view === 'json' ? 'secondary' : 'ghost'}
              aria-pressed={view === 'json'}
              onClick={() => (view === 'json' ? undefined : switchToJson())}
            >
              JSON (advanced)
            </Button>
          </span>
        </div>
      ) : null}

      {notes.length > 0 ? (
        <Alert
          tone="info"
          title="The form cannot show this spec without losing detail, so it stays in JSON:"
        >
          <ul className={styles.messageList}>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {hasBasics ? (
        <Section number={1} label="The basics" title="Workflow">
          <div className={styles.grid}>
            {mode === 'create' ? (
              <>
                <Field label="Workflow name" error={headError('name')}>
                  {(control) => (
                    <Input
                      {...control}
                      name="name"
                      value={name}
                      required
                      autoComplete="off"
                      onChange={(e) => {
                        setName(e.target.value);
                        setHeadErrors(({ name: _drop, ...rest }) => rest);
                      }}
                    />
                  )}
                </Field>
                <Field label="Key" hint="Cannot be changed later." error={headError('key')}>
                  {(control) => (
                    <Input
                      {...control}
                      name="key"
                      value={key}
                      required
                      autoComplete="off"
                      pattern="[a-z][a-z0-9_.\-]{0,63}"
                      placeholder="invoice-approval"
                      onChange={(e) => {
                        setKey(e.target.value);
                        setHeadErrors(({ key: _drop, ...rest }) => rest);
                      }}
                    />
                  )}
                </Field>
              </>
            ) : null}
            {view === 'form' ? (
              <>
                <Field
                  label="Document type"
                  hint={lockedType ? 'Fixed for this workflow.' : undefined}
                  error={headError('documentType')}
                >
                  {(control) =>
                    mode === 'create' ? (
                      <Select
                        {...control}
                        value={form.documentType}
                        onChange={(e) => {
                          if (form.rules.length > 0) {
                            setPendingType(e.target.value);
                            return;
                          }
                          patch({ documentType: e.target.value, rules: [] });
                          setHeadErrors(({ documentType: _drop, ...rest }) => rest);
                        }}
                      >
                        <option value="">Choose a document type</option>
                        {Object.keys(facts)
                          .sort()
                          .map((type) => (
                            <option key={type} value={type}>
                              {workflowTypeLabel(type)}
                            </option>
                          ))}
                      </Select>
                    ) : (
                      <Input
                        {...control}
                        value={form.documentType}
                        readOnly={lockedType}
                        required
                        autoComplete="off"
                        onChange={(e) => {
                          patch({ documentType: e.target.value });
                          setHeadErrors(({ documentType: _drop, ...rest }) => rest);
                        }}
                      />
                    )
                  }
                </Field>
                <ConfirmDialog
                  open={pendingType !== null}
                  onOpenChange={(open) => {
                    if (!open) setPendingType(null);
                  }}
                  title="Change the document type?"
                  description="The rules use this document type's facts, so changing it removes them."
                  confirmLabel="Change and remove rules"
                  destructive
                  onConfirm={() => {
                    if (pendingType !== null) patch({ documentType: pendingType, rules: [] });
                    setHeadErrors(({ documentType: _drop, ...rest }) => rest);
                  }}
                />
                <label className={`${styles.check} ${SPAN}`}>
                  <Checkbox
                    className={styles.checkBox}
                    checked={form.distinctApprovers}
                    onCheckedChange={(nextChecked) => patch({ distinctApprovers: nextChecked })}
                  />
                  One person cannot approve two steps of the same request
                </label>
              </>
            ) : null}
          </div>
        </Section>
      ) : null}

      {view === 'json' ? (
        <Section number={basicsCount + 1} label="The spec" title="Workflow spec">
          <Field label="Workflow spec (JSON)">
            {(control) => (
              <Textarea
                {...control}
                className={styles.json}
                rows={16}
                spellCheck={false}
                value={json}
                onChange={(e) => setJson(e.target.value)}
              />
            )}
          </Field>
        </Section>
      ) : (
        <>
          <Section number={2} label="The approvals" title="Steps, in order">
            <div className={styles.rows}>
              {form.steps.map((step, i) => (
                <fieldset key={i} className={styles.row}>
                  <legend className={styles.rowLegend}>Step {i + 1}</legend>
                  <div className={styles.rowBody}>
                    {stepFields(step, (n) => updateStep(i, n), `step-${i}-id`)}
                    <div className={styles.rowActions}>
                      <Button
                        size="small"
                        variant="ghost"
                        data-focus={`step-${i}-up`}
                        disabled={i === 0}
                        onClick={() => moveStep(i, -1)}
                      >
                        Move up<span className="sr-only"> step {i + 1}</span>
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        data-focus={`step-${i}-down`}
                        disabled={i === form.steps.length - 1}
                        onClick={() => moveStep(i, 1)}
                      >
                        Move down<span className="sr-only"> step {i + 1}</span>
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        data-focus={`step-${i}-remove`}
                        className={`${adminStyles.danger} ${adminStyles.dangerOutline} ${styles.remove}`}
                        onClick={() => removeStep(i)}
                      >
                        Remove<span className="sr-only"> step {i + 1}</span>
                      </Button>
                    </div>
                  </div>
                </fieldset>
              ))}
              {form.steps.length === 0 ? (
                <p className={styles.empty}>
                  {form.rules.length > 0
                    ? 'No fixed steps. Every step comes from the rules below.'
                    : 'No steps yet. Add the first approval step.'}
                </p>
              ) : null}
            </div>
            <div className={styles.addRow}>
              <Button size="small" variant="secondary" data-focus="add-step" onClick={addStep}>
                Add step
              </Button>
            </div>
          </Section>

          <Section
            number={3}
            label="The conditions"
            title="Rules"
            hint={
              builderFacts(docFacts).length > 0
                ? 'A rule adds one more step when its condition is met. Build the condition from the facts this document type sends.'
                : 'This document type sends no facts, so a rule cannot test anything yet.'
            }
          >
            <div className={styles.rows}>
              {form.rules.length === 0 ? (
                <p className={styles.empty}>No rules. Every request follows the steps above.</p>
              ) : null}
              {form.rules.map((rule, i) => (
                <fieldset key={i} className={styles.row}>
                  <legend className={styles.rowLegend}>Rule {i + 1}</legend>
                  <div className={styles.rowBody}>
                    <div className={styles.grid}>
                      <Field label="Rule id">
                        {(control) => (
                          <Input
                            {...control}
                            value={rule.id}
                            autoComplete="off"
                            data-focus={`rule-${i}-id`}
                            onChange={(e) => updateRule(i, { id: e.target.value })}
                          />
                        )}
                      </Field>
                    </div>
                    {rule.advancedWhen === null ? (
                      <RuleBuilder
                        documentType={form.documentType}
                        facts={docFacts}
                        value={rule.when}
                        onChange={(when) => updateRule(i, { when })}
                      />
                    ) : (
                      <>
                        <Alert
                          tone="info"
                          title="Advanced: the builder cannot show this condition, so it is edited as text."
                        >
                          <p>{rule.advancedReason}</p>
                        </Alert>
                        <div className={styles.grid}>
                          <Field label="Condition (advanced)" className={SPAN}>
                            {(control) => (
                              <Textarea
                                {...control}
                                className={styles.json}
                                rows={8}
                                spellCheck={false}
                                value={rule.advancedWhen ?? ''}
                                onChange={(e) => updateRule(i, { advancedWhen: e.target.value })}
                              />
                            )}
                          </Field>
                        </div>
                        {newLeaf(docFacts) !== null ? (
                          <div className={styles.addRow}>
                            <Button
                              size="small"
                              variant="secondary"
                              onClick={() => {
                                const leaf = newLeaf(docFacts);
                                if (leaf !== null) {
                                  updateRule(i, {
                                    when: leaf,
                                    advancedWhen: null,
                                    advancedReason: '',
                                  });
                                }
                              }}
                            >
                              Replace with a builder condition
                            </Button>
                          </div>
                        ) : null}
                      </>
                    )}
                    <RuleStepGroup title="Then add this step">
                      {stepFields(rule.step, (n) => updateRuleStep(i, n))}
                    </RuleStepGroup>
                    <div className={styles.grid}>
                      <Field label="Placement">
                        {(control) => (
                          <Select
                            {...control}
                            value={rule.afterStepId}
                            onChange={(e) => updateRule(i, { afterStepId: e.target.value })}
                          >
                            <option value="">At the end</option>
                            {takenIds
                              .filter((id) => id !== rule.step.id && id !== '')
                              .map((id) => (
                                <option key={id} value={id}>
                                  After {id}
                                </option>
                              ))}
                          </Select>
                        )}
                      </Field>
                      <Field label="Why this rule exists" className={SPAN}>
                        {(control) => (
                          <Input
                            {...control}
                            value={rule.reason}
                            maxLength={500}
                            autoComplete="off"
                            onChange={(e) => updateRule(i, { reason: e.target.value })}
                          />
                        )}
                      </Field>
                    </div>
                    <div className={styles.rowActions}>
                      <Button
                        size="small"
                        variant="secondary"
                        data-focus={`rule-${i}-remove`}
                        className={`${adminStyles.danger} ${adminStyles.dangerOutline} ${styles.remove}`}
                        onClick={() => removeRule(i)}
                      >
                        Remove<span className="sr-only"> rule {i + 1}</span>
                      </Button>
                    </div>
                  </div>
                </fieldset>
              ))}
            </div>
            <div className={styles.addRow}>
              <Button
                size="small"
                variant="secondary"
                data-focus="add-rule"
                disabled={builderFacts(docFacts).length === 0}
                onClick={addRule}
              >
                Add rule
              </Button>
            </div>
          </Section>

          <Section number={4} label="The timing" title="Reminders and escalation">
            <div className={styles.grid}>
              <Field label="Remind after (hours)">
                {(control) => (
                  <DecimalInput
                    {...control}
                    intDigits={HOURS_DIGITS}
                    scale={0}
                    value={form.remindAfterHours}
                    onValueChange={(remindAfterHours) => patch({ remindAfterHours })}
                  />
                )}
              </Field>
              <Field label="Escalate after (hours)">
                {(control) => (
                  <DecimalInput
                    {...control}
                    intDigits={HOURS_DIGITS}
                    scale={0}
                    value={form.escalateAfterHours}
                    onValueChange={(escalateAfterHours) => patch({ escalateAfterHours })}
                  />
                )}
              </Field>
              <Field label="Escalate to">
                {(control) => (
                  <Select
                    {...control}
                    value={form.escalateRole}
                    onChange={(e) => patch({ escalateRole: e.target.value as RoleKey })}
                  >
                    {ROLE_KEYS.map((r) => (
                      <option key={r} value={r}>
                        {roleLabel(r)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          </Section>
        </>
      )}

      {issues.length > 0 ? (
        <Alert
          ref={issuesRef}
          tabIndex={-1}
          role="alert"
          tone="error"
          title="Fix these before saving:"
        >
          <ul className={styles.messageList}>
            {issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <div className={styles.submit}>
        <Button type="submit" disabled={pending || stale}>
          {submitLabel}
        </Button>
        <div>
          <FormStatus state={state} pending={pending} />
        </div>
      </div>
    </form>
  );
}

/**
 * The fallback change of a department_head step. A saved single `fallbackRole` stays written as `fallbackRole` until
 * the admin adds a second role.
 */
function setFallbacks(step: StepForm, roles: RoleKey[]): Partial<StepForm> {
  const [only] = roles;
  if (step.fallbackRoles === undefined && roles.length === 1 && only !== undefined) {
    return { target: only };
  }
  return { fallbackRoles: roles, target: roles[0] ?? DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE };
}

/** "Then add this step" inside a rule: a named group so its controls are announced together. */
function RuleStepGroup({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className={styles.subgroup}>
      <p id={titleId} className={styles.subgroupTitle}>
        {title}
      </p>
      {children}
    </div>
  );
}
