// Moved from `departments-admin.ts` so client files can read them without the zod schemas; that file re-exports them.

export const DEPARTMENT_STATUSES = ['active', 'retired'] as const;

export const DEPARTMENT_NAME_MIN = 2;

export const DEPARTMENT_NAME_MAX = 60;

export const DEPARTMENT_JOB_TITLE_MAX = 80;
