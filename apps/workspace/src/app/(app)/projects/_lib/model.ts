import {
  ProjectDtoSchema,
  type ProjectBusinessCategory,
  type ProjectStatus,
  type ProjectDto,
} from '@bos/contracts';
import { z } from 'zod';

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  draft: 'Draft',
  planned: 'Planned',
  active: 'Active',
  on_hold: 'On Hold',
  awaiting_customer: 'Awaiting Customer',
  uat: 'UAT',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
export const STATUS_TONE = {
  draft: 'neutral',
  planned: 'info',
  active: 'success',
  on_hold: 'warning',
  awaiting_customer: 'warning',
  uat: 'info',
  completed: 'success',
  cancelled: 'error',
} as const;
export const BUSINESS_CATEGORY_LABEL: Record<ProjectBusinessCategory, string> = {
  custom_software: 'Custom software',
  website: 'Website',
  mobile_app: 'Mobile app',
  erp: 'ERP',
  ai_automation: 'AI automation',
  consulting: 'Consulting',
  support_amc: 'Support and AMC',
  hardware_supply: 'Hardware supply',
};
export const label = (value: string) =>
  value.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
export const canCreateProject = (roles: readonly string[], granted: boolean) =>
  granted && roles.some((role) => ['founder', 'management', 'pmo'].includes(role));
export const canEditPlan = (project: ProjectDto, granted: boolean) =>
  granted && (project.status === 'draft' || project.status === 'planned');
export async function projectCommand(
  path: string,
  method: 'POST' | 'PATCH',
  body: unknown,
  key?: string,
): Promise<ProjectDto> {
  const response = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(data);
    throw new Error(error.data?.error.message ?? 'The project could not be saved.');
  }
  return ProjectDtoSchema.parse(data);
}
