'use client';

import type { JSX } from 'react';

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

export function ProjectField(_props: ProjectFieldProps): JSX.Element | null {
  return null;
}
