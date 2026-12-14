import type { EmployeeDocumentVisibility } from '@bos/contracts';

// Words of the employee documents screens (P7 H07): who may see a file, and the retention class its type carries.

export const EMPLOYEE_DOCUMENT_VISIBILITY_LABELS: Readonly<
  Record<EmployeeDocumentVisibility, string>
> = {
  shared_with_employee: 'Shared with the employee',
  hr_only: 'HR only',
};

export const RETENTION_CLASS_LABELS: Readonly<
  Record<'employment_file' | 'medical' | 'identity', string>
> = {
  employment_file: 'Employment file',
  medical: 'Medical',
  identity: 'Identity',
};
