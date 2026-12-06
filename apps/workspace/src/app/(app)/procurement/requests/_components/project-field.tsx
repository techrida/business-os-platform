'use client';

import { useState, type JSX } from 'react';

import { Combobox } from '@/components/ui/combobox';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { Field } from '@/components/ui/field';

export interface ProjectOption {
  id: string;
  code: string;
  name: string;
}

export interface ProjectFieldProps {
  name: 'projectId';
  /** '' when none. */
  defaultValue: string;
  /** Already filtered by the page. */
  options: ProjectOption[];
  /** True when the project list could not be loaded; the field then shows only the current value. */
  unavailable: boolean;
  error?: string | undefined;
}

/** The option that clears the field: choosing it posts '' (no project). */
const NONE = '__no_project__';

/**
 * The project of a purchase request, picked from the projects the person can see (unit S01). The
 * chosen id is posted through the combobox's hidden input; the API still checks the project.
 */
export function ProjectField({
  name,
  defaultValue,
  options,
  unavailable,
  error,
}: ProjectFieldProps): JSX.Element {
  const [value, setValue] = useState(defaultValue);
  const [open, setOpen] = useState(false);

  if (unavailable) {
    return (
      <Field label="Project" error={error}>
        {() => (
          <>
            <input type="hidden" name={name} value={defaultValue} />
            <p>The project list could not be loaded. The current project is kept.</p>
          </>
        )}
      </Field>
    );
  }

  const choices: ComboboxOption[] = [
    { id: NONE, label: 'No project' },
    ...options.map((p) => ({
      id: p.id,
      label: p.code === '' ? p.name : `${p.code} · ${p.name}`,
      searchText: `${p.code} ${p.name}`,
    })),
  ];
  return (
    <Field
      label="Project"
      hint="Optional. Only projects you can see are listed."
      error={error}
    >
      {(control) => (
        <Combobox
          id={control.id}
          labelledBy={control['aria-labelledby']}
          describedBy={control['aria-describedby']}
          invalid={control['aria-invalid'] === true}
          name={name}
          searchIcon
          keepOrder
          groupThreshold={Number.POSITIVE_INFINITY}
          options={choices}
          value={value}
          onChange={(id) => setValue(id === NONE ? '' : id)}
          open={open}
          onOpenChange={setOpen}
          placeholder="Search by code or name"
          emptyText="No projects to choose from."
          noMatchText="No project matches."
        />
      )}
    </Field>
  );
}
