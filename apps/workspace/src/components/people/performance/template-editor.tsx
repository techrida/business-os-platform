'use client';

import type {
  PerformanceQuestion,
  PerformanceQuestionKind,
  PerformanceSection,
  PerformanceTemplateSpec,
} from '@bos/contracts';
import { useActionState, useState } from 'react';

import { IDLE } from '@/app/(app)/settings/action-state';
import {
  createTemplateAction,
  publishVersionAction,
  saveVersionAction,
} from '@/app/(app)/settings/people/performance-templates/actions';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Select } from '@/components/ui/field';
import { DecimalInput } from '@/components/ui/number-input';

import {
  PERFORMANCE_ANSWERED_BY_LABELS,
  PERFORMANCE_QUESTION_KIND_LABELS,
} from '../labels/performance';
import { ConfirmSubmit } from './cycle-form';
import styles from './performance-admin.module.css';

// The editor of a review template's spec (P7 unit H24): rating scale, goals, sections and questions. It posts the
// spec as JSON in one hidden input; the Server Action parses it with the contract schema.

export const DEFAULT_TEMPLATE_SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 5, label: 'Exceeds expectations' },
    ],
  },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
        { id: 'q2', label: 'Highlights of the period', kind: 'text', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

export interface TemplateEditorProps {
  initial: PerformanceTemplateSpec;
  /** Name of the hidden input that carries the spec as JSON. */
  name: string;
  readOnly?: boolean | undefined;
}

type AnsweredBy = PerformanceSection['answeredBy'][number];
const ANSWERED_BY = Object.keys(PERFORMANCE_ANSWERED_BY_LABELS) as AnsweredBy[];
const QUESTION_KINDS = Object.keys(PERFORMANCE_QUESTION_KIND_LABELS) as PerformanceQuestionKind[];

/** Pure: the next free id `<prefix><n>` not in `taken`. */
export function nextSpecId(prefix: 's' | 'q', taken: ReadonlySet<string>): string {
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

function idsOf(spec: PerformanceTemplateSpec): Set<string> {
  return new Set(spec.sections.flatMap((s) => [s.id, ...s.questions.map((q) => q.id)]));
}

/** A number field's text as the spec holds it: empty is NaN, so the API refuses it rather than reading 0. */
const numberOf = (plain: string): number => (plain === '' ? Number.NaN : Number(plain));
const textOf = (value: number): string => (Number.isNaN(value) ? '' : String(value));

export function TemplateEditor({
  initial,
  name,
  readOnly,
}: TemplateEditorProps): React.JSX.Element {
  const [spec, setSpec] = useState<PerformanceTemplateSpec>(initial);
  const editable = !readOnly;

  const setScale = (patch: Partial<PerformanceTemplateSpec['ratingScale']>) =>
    setSpec((s) => ({ ...s, ratingScale: { ...s.ratingScale, ...patch } }));
  const setSection = (id: string, change: (section: PerformanceSection) => PerformanceSection) =>
    setSpec((s) => ({ ...s, sections: s.sections.map((x) => (x.id === id ? change(x) : x)) }));
  const setQuestion = (
    sectionId: string,
    questionId: string,
    patch: Partial<PerformanceQuestion>,
  ) =>
    setSection(sectionId, (section) => ({
      ...section,
      questions: section.questions.map((q) => (q.id === questionId ? { ...q, ...patch } : q)),
    }));

  const labels = spec.ratingScale.labels;

  return (
    <>
      <fieldset disabled={readOnly} className={styles.section}>
        <fieldset className={styles.section}>
          <legend>Rating scale</legend>
          <div className={styles.row}>
            <Field label="Lowest">
              {(control) => (
                <DecimalInput
                  {...control}
                  intDigits={2}
                  scale={0}
                  value={textOf(spec.ratingScale.min)}
                  onValueChange={(plain) => setScale({ min: numberOf(plain) })}
                  disabled={readOnly}
                />
              )}
            </Field>
            <Field label="Highest">
              {(control) => (
                <DecimalInput
                  {...control}
                  intDigits={2}
                  scale={0}
                  value={textOf(spec.ratingScale.max)}
                  onValueChange={(plain) => setScale({ max: numberOf(plain) })}
                  disabled={readOnly}
                />
              )}
            </Field>
          </div>
          {labels.map((label, index) => (
            <div key={index} className={styles.row}>
              <Field label="Value">
                {(control) => (
                  <DecimalInput
                    {...control}
                    intDigits={2}
                    scale={0}
                    value={textOf(label.value)}
                    onValueChange={(plain) =>
                      setScale({
                        labels: labels.map((l, i) =>
                          i === index ? { ...l, value: numberOf(plain) } : l,
                        ),
                      })
                    }
                    disabled={readOnly}
                  />
                )}
              </Field>
              <Field label="Label">
                {(control) => (
                  <Input
                    {...control}
                    maxLength={60}
                    value={label.label}
                    onChange={(event) =>
                      setScale({
                        labels: labels.map((l, i) =>
                          i === index ? { ...l, label: event.target.value } : l,
                        ),
                      })
                    }
                    disabled={readOnly}
                  />
                )}
              </Field>
              {editable ? (
                <Button
                  variant="ghost"
                  size="small"
                  aria-label={`Remove label ${textOf(label.value)}`}
                  onClick={() => setScale({ labels: labels.filter((_, i) => i !== index) })}
                >
                  Remove
                </Button>
              ) : null}
            </div>
          ))}
          {editable ? (
            <div>
              <Button
                variant="secondary"
                size="small"
                onClick={() =>
                  setScale({ labels: [...labels, { value: spec.ratingScale.max, label: '' }] })
                }
              >
                Add label
              </Button>
            </div>
          ) : null}
        </fieldset>

        <fieldset className={styles.section}>
          <legend>Goals</legend>
          <label className={styles.row}>
            <Checkbox
              checked={spec.goalsEnabled}
              onCheckedChange={(checked) => setSpec((s) => ({ ...s, goalsEnabled: checked }))}
              disabled={readOnly}
            />
            Include goals
          </label>
        </fieldset>

        {spec.sections.map((section) => (
          <fieldset key={section.id} className={styles.section}>
            <legend>{section.title.trim() || 'Section'}</legend>
            <Field label="Section title">
              {(control) => (
                <Input
                  {...control}
                  maxLength={160}
                  value={section.title}
                  onChange={(event) =>
                    setSection(section.id, (s) => ({ ...s, title: event.target.value }))
                  }
                  disabled={readOnly}
                />
              )}
            </Field>
            <fieldset className={styles.row}>
              <legend>Answered by</legend>
              {ANSWERED_BY.map((part) => (
                <label key={part} className={styles.row}>
                  <Checkbox
                    checked={section.answeredBy.includes(part)}
                    onCheckedChange={(checked) =>
                      setSection(section.id, (s) => ({
                        ...s,
                        answeredBy: checked
                          ? ANSWERED_BY.filter((p) => p === part || s.answeredBy.includes(p))
                          : s.answeredBy.filter((p) => p !== part),
                      }))
                    }
                    disabled={readOnly}
                  />
                  {PERFORMANCE_ANSWERED_BY_LABELS[part]}
                </label>
              ))}
            </fieldset>
            {section.questions.map((question) => (
              <div key={question.id} className={styles.row}>
                <Field label="Question">
                  {(control) => (
                    <Input
                      {...control}
                      maxLength={300}
                      value={question.label}
                      onChange={(event) =>
                        setQuestion(section.id, question.id, { label: event.target.value })
                      }
                      disabled={readOnly}
                    />
                  )}
                </Field>
                <Field label="Type">
                  {(control) => (
                    <Select
                      {...control}
                      value={question.kind}
                      onChange={(event) => {
                        const kind = event.target.value as PerformanceQuestionKind;
                        setQuestion(section.id, question.id, {
                          kind,
                          ...(kind === 'text' ? { weight: null } : {}),
                        });
                      }}
                      disabled={readOnly}
                    >
                      {QUESTION_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {PERFORMANCE_QUESTION_KIND_LABELS[kind]}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <label className={styles.row}>
                  <Checkbox
                    checked={question.required}
                    onCheckedChange={(checked) =>
                      setQuestion(section.id, question.id, { required: checked })
                    }
                    disabled={readOnly}
                  />
                  Required
                </label>
                <Field label="Weight" optional>
                  {(control) => (
                    <DecimalInput
                      {...control}
                      intDigits={3}
                      scale={2}
                      min="0"
                      max="100"
                      value={question.weight === null ? '' : textOf(question.weight)}
                      onValueChange={(plain) =>
                        setQuestion(section.id, question.id, {
                          weight: plain === '' ? null : Number(plain),
                        })
                      }
                      disabled={readOnly || question.kind === 'text'}
                    />
                  )}
                </Field>
                {editable ? (
                  <Button
                    variant="ghost"
                    size="small"
                    onClick={() =>
                      setSection(section.id, (s) => ({
                        ...s,
                        questions: s.questions.filter((q) => q.id !== question.id),
                      }))
                    }
                  >
                    Remove question
                  </Button>
                ) : null}
              </div>
            ))}
            {editable ? (
              <div className={styles.row}>
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() =>
                    setSpec((s) => {
                      const id = nextSpecId('q', idsOf(s));
                      return {
                        ...s,
                        sections: s.sections.map((x) =>
                          x.id === section.id
                            ? {
                                ...x,
                                questions: [
                                  ...x.questions,
                                  {
                                    id,
                                    label: 'New question',
                                    kind: 'rating',
                                    required: true,
                                    weight: null,
                                  },
                                ],
                              }
                            : x,
                        ),
                      };
                    })
                  }
                >
                  Add question
                </Button>
                <Button
                  variant="ghost"
                  size="small"
                  disabledReason={
                    spec.sections.length === 1 ? 'A template needs at least one section' : undefined
                  }
                  onClick={() =>
                    setSpec((s) => ({
                      ...s,
                      sections: s.sections.filter((x) => x.id !== section.id),
                    }))
                  }
                >
                  Remove section
                </Button>
              </div>
            ) : null}
          </fieldset>
        ))}

        {editable ? (
          <div>
            <Button
              variant="secondary"
              onClick={() =>
                setSpec((s) => ({
                  ...s,
                  sections: [
                    ...s.sections,
                    {
                      id: nextSpecId('s', idsOf(s)),
                      title: 'New section',
                      answeredBy: ['self', 'manager'],
                      questions: [],
                    },
                  ],
                }))
              }
            >
              Add section
            </Button>
          </div>
        ) : null}
      </fieldset>
      {/* Outside the fieldset: a disabled fieldset's controls are never posted. */}
      <input type="hidden" name={name} value={JSON.stringify(spec)} />
    </>
  );
}

/** The new-template form of the settings list page. */
export function NewTemplateForm(): React.JSX.Element {
  const [state, formAction, pending] = useActionState(createTemplateAction, IDLE);
  const kept = state.status === 'error' ? (state.fields ?? {}) : {};
  const errors = state.fieldErrors ?? {};
  return (
    <form noValidate aria-label="New template" action={formAction} className={styles.section}>
      <Field label="Name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            name="name"
            maxLength={120}
            autoComplete="off"
            defaultValue={kept.name ?? ''}
          />
        )}
      </Field>
      <TemplateEditor initial={DEFAULT_TEMPLATE_SPEC} name="spec" />
      <div className={styles.row}>
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        <FormStatus state={state} pending={pending} />
      </div>
    </form>
  );
}

/**
 * Saves a spec as the template's latest draft. A draft saves the editor; a published version posts its own spec
 * unchanged, which makes the next draft (`New version`).
 */
export function SaveVersionForm({
  templateId,
  expectedVersion,
  spec,
  published,
}: {
  templateId: string;
  expectedVersion: number;
  spec: PerformanceTemplateSpec;
  published: boolean;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState(saveVersionAction, IDLE);
  return (
    <form noValidate aria-label="Save version" action={formAction} className={styles.section}>
      <input type="hidden" name="id" value={templateId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <TemplateEditor initial={spec} name="spec" readOnly={published} />
      <div className={styles.row}>
        <Button type="submit" variant={published ? 'secondary' : 'primary'} disabled={pending}>
          {published ? 'New version' : 'Save'}
        </Button>
        <FormStatus state={state} pending={pending} />
      </div>
    </form>
  );
}

/** Publishes the latest draft after a confirmation. */
export function PublishVersionForm({
  templateId,
  versionId,
  versionNo,
  expectedVersion,
}: {
  templateId: string;
  versionId: string;
  versionNo: number;
  expectedVersion: number;
}): React.JSX.Element {
  const [state, formAction, pending] = useActionState(publishVersionAction, IDLE);
  return (
    <ConfirmSubmit
      action={formAction}
      fields={{ id: templateId, versionId, expectedVersion: String(expectedVersion) }}
      label="Publish"
      title={`Publish version ${versionNo}?`}
      description="A published version cannot be changed. A later change becomes a new version."
      confirmLabel="Publish"
    >
      <FormStatus state={state} pending={pending} />
    </ConfirmSubmit>
  );
}
