'use client';

import type { PerformanceTemplateSpec } from '@bos/contracts';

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

export function TemplateEditor(_props: TemplateEditorProps): React.JSX.Element {
  throw new Error('not implemented');
}

/** Pure: the next free id `<prefix><n>` not in `taken`. */
export function nextSpecId(_prefix: 's' | 'q', _taken: ReadonlySet<string>): string {
  throw new Error('not implemented');
}

/** The new-template form of the settings list page. */
export function NewTemplateForm(): React.JSX.Element {
  throw new Error('not implemented');
}
