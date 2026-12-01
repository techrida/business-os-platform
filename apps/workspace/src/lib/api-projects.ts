import 'server-only';

import {
  ActivateProjectBodySchema,
  AwaitCustomerBodySchema,
  CompleteClosureItemBodySchema,
  CompleteProjectBodySchema,
  CreateManualProjectBodySchema,
  CreateProjectBudgetBodySchema,
  DecideHandoverBodySchema,
  HandoverDtoSchema,
  HandoverStatusSchema,
  HoldProjectBodySchema,
  MarkProjectPlannedBodySchema,
  MAX_ROWS,
  MoveProjectToUatBodySchema,
  ProjectBudgetDtoSchema,
  ProjectDtoSchema,
  ProjectStatusSchema,
  ReassignProjectManagerBodySchema,
  RequestProjectCancellationBodySchema,
  ResumeFromCustomerBodySchema,
  ResumeProjectBodySchema,
  RevertProjectFromUatBodySchema,
  SaveHandoverBodySchema,
  SubmitHandoverBodySchema,
  SubmitProjectBudgetBodySchema,
  UpdateProjectBudgetBodySchema,
  UpdateProjectPlanBodySchema,
  p5Id,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

const CreateHandoverBodySchema = z.strictObject({ salesOrderId: p5Id });
const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{8,64}$/;

function seg(id: string): string {
  if (!p5Id.safeParse(id).success) throw new ApiError(400, 'Invalid id.');
  return encodeURIComponent(id);
}

async function parse<T>(res: Response, path: string, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, `${path} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${path} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

async function get<T>(session: Session, path: string, schema: z.ZodType<T>): Promise<T> {
  return parse(await apiFetch(session, path, { method: 'GET' }), path, schema);
}

async function command<T>(
  session: Session,
  path: string,
  method: 'POST' | 'PUT' | 'PATCH',
  body: unknown,
  bodySchema: z.ZodType,
  schema: z.ZodType<T>,
  key?: string,
): Promise<T> {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'Invalid request body.', parsed.error.issues);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key !== undefined) {
    if (!IDEMPOTENCY_KEY.test(key)) throw new ApiError(400, 'Invalid Idempotency-Key.');
    headers['idempotency-key'] = key;
  }
  const res = await apiFetch(session, path, { method, headers, body: JSON.stringify(parsed.data) });
  return parse(res, path, schema);
}

const pagination = {
  limit: z.coerce.number<number | string>().int().min(1).max(MAX_ROWS).optional(),
  offset: z.coerce.number<number | string>().int().min(0).optional(),
};

export const HandoverListQuerySchema = z.strictObject({
  status: HandoverStatusSchema.optional(),
  salesOrderId: p5Id.optional(),
  ...pagination,
});

export const ProjectListQuerySchema = z.strictObject({
  status: ProjectStatusSchema.optional(),
  projectManagerUserId: p5Id.optional(),
  customerPartyId: p5Id.optional(),
  q: z.string().optional(),
  ...pagination,
});

export type HandoverListQuery = z.input<typeof HandoverListQuerySchema>;
export type ProjectListQuery = z.input<typeof ProjectListQuerySchema>;

async function listPage<T>(
  session: Session,
  path: string,
  query: unknown,
  querySchema: z.ZodType,
  schema: z.ZodType<T>,
): Promise<{ items: T[]; total: number }> {
  const parsed = querySchema.safeParse(query);
  if (!parsed.success) throw new ApiError(400, 'Invalid list query.', parsed.error.issues);
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(parsed.data as Record<string, unknown>)) {
    if (value !== undefined) params.set(name, String(value));
  }
  const search = params.toString();
  const res = await apiFetch(session, search ? `${path}?${search}` : path, { method: 'GET' });
  const items = await parse(res, path, z.array(schema));
  const header = res.headers.get('x-total-count');
  const total = header !== null && /^\d+$/.test(header) ? Number(header) : Number.NaN;
  if (!Number.isSafeInteger(total))
    throw new ApiError(502, `${path} returned no valid X-Total-Count`, header);
  return { items, total };
}

export function listHandovers(session: Session, query: HandoverListQuery = {}) {
  return listPage(session, '/v1/handovers', query, HandoverListQuerySchema, HandoverDtoSchema);
}

export function listProjects(session: Session, query: ProjectListQuery = {}) {
  return listPage(session, '/v1/projects', query, ProjectListQuerySchema, ProjectDtoSchema);
}

export function createHandover(session: Session, body: z.input<typeof CreateHandoverBodySchema>) {
  return command(
    session,
    '/v1/handovers',
    'POST',
    body,
    CreateHandoverBodySchema,
    HandoverDtoSchema,
  );
}

export async function getHandover(session: Session, id: string) {
  return get(session, `/v1/handovers/${seg(id)}`, HandoverDtoSchema);
}

export async function saveHandover(
  session: Session,
  id: string,
  body: z.input<typeof SaveHandoverBodySchema>,
) {
  return command(
    session,
    `/v1/handovers/${seg(id)}`,
    'PUT',
    body,
    SaveHandoverBodySchema,
    HandoverDtoSchema,
  );
}

export async function submitHandover(
  session: Session,
  id: string,
  body: z.input<typeof SubmitHandoverBodySchema>,
) {
  return command(
    session,
    `/v1/handovers/${seg(id)}/submit`,
    'POST',
    body,
    SubmitHandoverBodySchema,
    HandoverDtoSchema,
  );
}

export async function decideHandover(
  session: Session,
  id: string,
  body: z.input<typeof DecideHandoverBodySchema>,
  idempotencyKey: string,
) {
  return command(
    session,
    `/v1/handovers/${seg(id)}/decision`,
    'POST',
    body,
    DecideHandoverBodySchema,
    HandoverDtoSchema,
    idempotencyKey ?? '',
  );
}

export async function reassignHandoverPm(
  session: Session,
  id: string,
  body: z.input<typeof ReassignProjectManagerBodySchema>,
) {
  return command(
    session,
    `/v1/handovers/${seg(id)}/project-manager`,
    'POST',
    body,
    ReassignProjectManagerBodySchema,
    HandoverDtoSchema,
  );
}

export function createManualProject(
  session: Session,
  body: z.input<typeof CreateManualProjectBodySchema>,
  idempotencyKey: string,
) {
  return command(
    session,
    '/v1/projects',
    'POST',
    body,
    CreateManualProjectBodySchema,
    ProjectDtoSchema,
    idempotencyKey ?? '',
  );
}

export async function getProject(session: Session, id: string) {
  return get(session, `/v1/projects/${seg(id)}`, ProjectDtoSchema);
}

export async function updateProjectPlan(
  session: Session,
  id: string,
  body: z.input<typeof UpdateProjectPlanBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/plan`,
    'PATCH',
    body,
    UpdateProjectPlanBodySchema,
    ProjectDtoSchema,
  );
}

export async function markProjectPlanned(
  session: Session,
  id: string,
  body: z.input<typeof MarkProjectPlannedBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/plan`,
    'POST',
    body,
    MarkProjectPlannedBodySchema,
    ProjectDtoSchema,
  );
}

export async function activateProject(
  session: Session,
  id: string,
  body: z.input<typeof ActivateProjectBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/activate`,
    'POST',
    body,
    ActivateProjectBodySchema,
    ProjectDtoSchema,
  );
}

export async function holdProject(
  session: Session,
  id: string,
  body: z.input<typeof HoldProjectBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/hold`,
    'POST',
    body,
    HoldProjectBodySchema,
    ProjectDtoSchema,
  );
}

export async function resumeProject(
  session: Session,
  id: string,
  body: z.input<typeof ResumeProjectBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/resume`,
    'POST',
    body,
    ResumeProjectBodySchema,
    ProjectDtoSchema,
  );
}

export async function awaitCustomerProject(
  session: Session,
  id: string,
  body: z.input<typeof AwaitCustomerBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/await-customer`,
    'POST',
    body,
    AwaitCustomerBodySchema,
    ProjectDtoSchema,
  );
}

export async function resumeFromCustomerProject(
  session: Session,
  id: string,
  body: z.input<typeof ResumeFromCustomerBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/resume-from-customer`,
    'POST',
    body,
    ResumeFromCustomerBodySchema,
    ProjectDtoSchema,
  );
}

export async function moveProjectToUat(
  session: Session,
  id: string,
  body: z.input<typeof MoveProjectToUatBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/uat`,
    'POST',
    body,
    MoveProjectToUatBodySchema,
    ProjectDtoSchema,
  );
}

export async function revertProjectFromUat(
  session: Session,
  id: string,
  body: z.input<typeof RevertProjectFromUatBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/uat/revert`,
    'POST',
    body,
    RevertProjectFromUatBodySchema,
    ProjectDtoSchema,
  );
}

export async function completeProject(
  session: Session,
  id: string,
  body: z.input<typeof CompleteProjectBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/complete`,
    'POST',
    body,
    CompleteProjectBodySchema,
    ProjectDtoSchema,
  );
}

export async function completeClosureItem(
  session: Session,
  id: string,
  body: z.input<typeof CompleteClosureItemBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/closure-items`,
    'POST',
    body,
    CompleteClosureItemBodySchema,
    ProjectDtoSchema,
  );
}

export async function reassignProjectPm(
  session: Session,
  id: string,
  body: z.input<typeof ReassignProjectManagerBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/project-manager`,
    'POST',
    body,
    ReassignProjectManagerBodySchema,
    ProjectDtoSchema,
  );
}

export async function requestProjectCancellation(
  session: Session,
  id: string,
  body: z.input<typeof RequestProjectCancellationBodySchema>,
  idempotencyKey: string,
) {
  return command(
    session,
    `/v1/projects/${seg(id)}/cancellation-request`,
    'POST',
    body,
    RequestProjectCancellationBodySchema,
    ProjectDtoSchema,
    idempotencyKey ?? '',
  );
}

export async function listProjectBudgets(session: Session, projectId: string) {
  return get(session, `/v1/projects/${seg(projectId)}/budgets`, z.array(ProjectBudgetDtoSchema));
}

export async function createProjectBudget(
  session: Session,
  projectId: string,
  body: z.input<typeof CreateProjectBudgetBodySchema>,
) {
  return command(
    session,
    `/v1/projects/${seg(projectId)}/budgets`,
    'POST',
    body,
    CreateProjectBudgetBodySchema,
    ProjectBudgetDtoSchema,
  );
}

export async function getProjectBudget(session: Session, budgetId: string) {
  return get(session, `/v1/project-budgets/${seg(budgetId)}`, ProjectBudgetDtoSchema);
}

export async function updateProjectBudget(
  session: Session,
  budgetId: string,
  body: z.input<typeof UpdateProjectBudgetBodySchema>,
) {
  return command(
    session,
    `/v1/project-budgets/${seg(budgetId)}`,
    'PUT',
    body,
    UpdateProjectBudgetBodySchema,
    ProjectBudgetDtoSchema,
  );
}

export async function submitProjectBudget(
  session: Session,
  budgetId: string,
  body: z.input<typeof SubmitProjectBudgetBodySchema>,
  idempotencyKey: string,
) {
  return command(
    session,
    `/v1/project-budgets/${seg(budgetId)}/submit`,
    'POST',
    body,
    SubmitProjectBudgetBodySchema,
    ProjectBudgetDtoSchema,
    idempotencyKey ?? '',
  );
}
