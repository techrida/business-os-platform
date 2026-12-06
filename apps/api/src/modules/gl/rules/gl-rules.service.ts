// Posting rule sets (P7 unit F06): create a draft (from the active set or the template), save its rules, submit it
// (active at once in setup books, else through the gl_rule_set approval), and preview a posting. A rule set is
// frozen once it leaves draft (a trigger); approval activates it, a return or rejection puts it back to draft.
import {
  type CreateRuleSetBody,
  GL_RULE_SET_DOCUMENT_TYPE,
  type PostingEventV2,
  PostingEventV2Schema,
  type PostingPreviewBody,
  type PostingPreviewDto,
  type PostingRuleInput,
  PostingRuleInputSchema,
  type PostingRuleSetDetailDto,
  type PostingRuleSetDto,
  type SaveRulesBody,
  type SubmitRuleSetBody,
} from '@bos/contracts';
import { glAccounts, glBooks, postingEvents, postingRules, postingRuleSets, scoped } from '@bos/db';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { ApprovalsService } from '../../approvals/requests.service';
import type { PostingEventRow } from '../../ledger/ledger.service';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { PostingPreviewService, type PostingPreview } from '../engine/posting-preview.service';
import { exceptionReason } from '../engine/rule-evaluator';
import { GlRulesCaller } from './gl-rules.caller';
import {
  postingRuleDto,
  postingRuleSetDto,
  validateRules,
  type PostingRuleRow,
  type PostingRuleSetRow,
} from './gl-rules.rules';

export const GL_RULE_ERROR_CODES = {
  rule_set_draft_exists: HttpStatus.CONFLICT,
  rule_set_no_active: HttpStatus.CONFLICT,
  rule_set_not_draft: HttpStatus.CONFLICT,
  rule_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  rule_set_unbalanced: HttpStatus.UNPROCESSABLE_ENTITY,
  posting_original_missing: HttpStatus.NOT_FOUND,
} as const;
export type GlRuleErrorCode = keyof typeof GL_RULE_ERROR_CODES;

export class GlRuleError extends HttpException {
  constructor(code: GlRuleErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_RULE_ERROR_CODES[code],
    );
  }
}

const AUDIT_ENTITY = 'posting_rule_sets';
const DRAFT_UNIQUE = 'posting_rule_sets_tenant_org_draft_unique';

/** Thrown inside the submit transaction, turned into the 422 outside it (payment-requests.service.ts). */
class NoEligibleApprover extends Error {
  constructor() {
    super('no eligible approver');
  }
}

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Rule set not found' });
const conflict = () =>
  new ConflictException({ code: 'conflict', message: 'This rule set changed since you opened it' });
const draftExists = () =>
  new GlRuleError('rule_set_draft_exists', 'A draft set of posting rules already exists');

/** The Postgres error behind `error`, also when drizzle wraps it (`cause`). */
function pgErrorOf(error: unknown): { code: string; constraint: string | undefined } | undefined {
  let e: unknown = error;
  for (let depth = 0; depth < 4 && typeof e === 'object' && e !== null; depth += 1) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined };
    }
    e = cause;
  }
  return undefined;
}

/** A stored rule as the save route's input: null fields left out. */
function ruleInputOf(row: PostingRuleRow): PostingRuleInput {
  const dto = postingRuleDto(row);
  return PostingRuleInputSchema.parse({
    eventType: dto.eventType,
    componentKey: dto.componentKey,
    lineNo: dto.lineNo,
    side: dto.side,
    accountSource: dto.accountSource,
    ...(dto.roleKey === null ? {} : { roleKey: dto.roleKey }),
    ...(dto.linkPurpose === null ? {} : { linkPurpose: dto.linkPurpose }),
    ...(dto.glAccountId === null ? {} : { glAccountId: dto.glAccountId }),
    ...(dto.condition === null ? {} : { condition: dto.condition }),
    carryDimensions: dto.carryDimensions,
    ...(dto.memoTemplate === null ? {} : { memoTemplate: dto.memoTemplate }),
  });
}

@Injectable()
export class GlRulesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlRulesCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly preview: PostingPreviewService,
    private readonly loaders: PostingLoaderRegistry,
  ) {}

  // ===== create and save ======================================================================================

  async list(): Promise<PostingRuleSetDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const sets = await tx
          .select()
          .from(postingRuleSets)
          .where(scoped(scope).where(postingRuleSets))
          .orderBy(desc(postingRuleSets.version));
        const counts = await tx
          .select({ id: postingRules.ruleSetId, n: sql<number>`count(*)::int` })
          .from(postingRules)
          .where(scoped(scope).where(postingRules))
          .groupBy(postingRules.ruleSetId);
        const byId = new Map(counts.map((c) => [c.id, c.n]));
        return sets.map((s) => postingRuleSetDto(s, byId.get(s.id) ?? 0));
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<PostingRuleSetDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.detail(tx, scope, id), READ_ONLY);
  }

  create(body: CreateRuleSetBody, key: string): Promise<PostingRuleSetDetailDto> {
    return this.command('gl_rule_set.create', key, null, body, 201, async (tx, scope, actor) => {
      const t = postingRuleSets;
      const [open] = await tx
        .select({ id: t.id })
        .from(t)
        .where(scoped(scope).where(t, inArray(t.status, ['draft', 'pending_approval'])))
        .limit(1);
      if (open !== undefined) throw draftExists();

      let inputs: readonly PostingRuleInput[];
      let isExample: boolean;
      if (body.from === 'active') {
        const [source] = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t, eq(t.status, 'active')))
          .orderBy(desc(t.effectiveFrom), desc(t.version))
          .limit(1);
        if (source === undefined) {
          throw new GlRuleError(
            'rule_set_no_active',
            'There is no active set of posting rules to copy',
          );
        }
        const rows = await this.rulesOf(tx, scope, source.id);
        inputs = rows.map(ruleInputOf);
        isExample = source.isExample;
      } else {
        const templateRules: readonly PostingRuleInput[] = [];
        inputs = templateRules;
        isExample = true;
      }

      const [{ next }] = (
        await tx.execute<{ next: number }>(sql`
          SELECT coalesce(max(version), 0) + 1 AS next FROM app.posting_rule_sets
          WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}`)
      ).rows as [{ next: number }];
      let set: PostingRuleSetRow;
      try {
        [set] = (await tx
          .insert(t)
          .values({ ...scope, version: next, status: 'draft', isExample, createdBy: actor.id })
          .returning()) as [PostingRuleSetRow];
        await this.insertRules(tx, scope, set.id, inputs);
      } catch (error) {
        const pg = pgErrorOf(error);
        if (pg?.code === '23505' && pg.constraint === DRAFT_UNIQUE) throw draftExists();
        throw error;
      }
      await this.audit.record(tx, {
        action: 'gl.rule_set.created',
        entityType: AUDIT_ENTITY,
        entityId: set.id,
        after: { version: next, from: body.from, ruleCount: inputs.length },
      });
      return this.detail(tx, scope, set.id);
    });
  }

  saveRules(id: string, body: SaveRulesBody, key: string): Promise<PostingRuleSetDetailDto> {
    return this.command('gl_rule_set.save_rules', key, id, body, 200, async (tx, scope) => {
      const set = await this.lockSet(tx, scope, id);
      this.requireDraft(set, body.expectedVersion);

      const fixedIds = [
        ...new Set(
          body.rules.flatMap((r) =>
            r.accountSource === 'fixed' && r.glAccountId !== undefined ? [r.glAccountId] : [],
          ),
        ),
      ];
      const found =
        fixedIds.length === 0
          ? []
          : await tx
              .select({
                id: glAccounts.id,
                status: glAccounts.status,
                isPostable: glAccounts.isPostable,
              })
              .from(glAccounts)
              .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, fixedIds)));
      const accounts = new Map(
        found.map((a) => [a.id, { status: a.status, isPostable: a.isPostable }]),
      );
      const problems = validateRules(body.rules, accounts);
      if (Object.keys(problems).length > 0) {
        throw new GlRuleError('rule_invalid', 'Some posting rules are not valid', problems);
      }

      await tx
        .delete(postingRules)
        .where(scoped(scope).where(postingRules, eq(postingRules.ruleSetId, set.id)));
      await this.insertRules(tx, scope, set.id, body.rules);
      await tx
        .update(postingRuleSets)
        .set({ rowVersion: set.rowVersion + 1, updatedAt: new Date() })
        .where(scoped(scope).where(postingRuleSets, eq(postingRuleSets.id, set.id)));
      await this.audit.record(tx, {
        action: 'gl.rule_set.rules_saved',
        entityType: AUDIT_ENTITY,
        entityId: set.id,
        meta: { ruleCount: String(body.rules.length) },
      });
      return this.detail(tx, scope, set.id);
    });
  }

  // ===== submit, activate, return =============================================================================

  submit(_id: string, _body: SubmitRuleSetBody, _key: string): Promise<PostingRuleSetDto> {
    throw new Error('not implemented');
  }

  activate(_tx: DbTransaction, _id: string): Promise<void> {
    throw new Error('not implemented');
  }

  returnToDraft(_tx: DbTransaction, _id: string): Promise<void> {
    throw new Error('not implemented');
  }

  // ===== preview ==============================================================================================

  previewFor(_body: PostingPreviewBody): Promise<PostingPreviewDto> {
    throw new Error('not implemented');
  }

  // ===== helpers ==============================================================================================

  /** One write: transaction (the tenant audit chain lock first, R-77) and the Idempotency-Key replay. */
  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async lockSet(tx: DbTransaction, scope: TxScope, id: string): Promise<PostingRuleSetRow> {
    const t = postingRuleSets;
    const [row] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, id)))
      .for('update');
    if (row === undefined) throw notFound();
    return row;
  }

  /** Save and submit: only a draft changes, and only if the client saw its current version. */
  private requireDraft(set: PostingRuleSetRow, expectedVersion: number): void {
    if (set.status !== 'draft') {
      throw new GlRuleError(
        'rule_set_not_draft',
        `Rule set ${set.version} is ${set.status}; only a draft can change`,
      );
    }
    if (set.rowVersion !== expectedVersion) throw conflict();
  }

  /** Rules of a set by event type, component and line. */
  private rulesOf(tx: DbTransaction, scope: TxScope, ruleSetId: string): Promise<PostingRuleRow[]> {
    const t = postingRules;
    return tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.ruleSetId, ruleSetId)))
      .orderBy(asc(t.eventType), asc(t.componentKey), asc(t.lineNo));
  }

  private async insertRules(
    tx: DbTransaction,
    scope: TxScope,
    ruleSetId: string,
    inputs: readonly PostingRuleInput[],
  ): Promise<void> {
    if (inputs.length === 0) return;
    await tx.insert(postingRules).values(
      inputs.map((r) => ({
        ...scope,
        ruleSetId,
        eventType: r.eventType,
        componentKey: r.componentKey,
        lineNo: r.lineNo,
        side: r.side,
        accountSource: r.accountSource,
        roleKey: r.roleKey ?? null,
        linkPurpose: r.linkPurpose ?? null,
        glAccountId: r.glAccountId ?? null,
        condition: r.condition ?? null,
        carryDimensions: r.carryDimensions,
        memoTemplate: r.memoTemplate ?? null,
      })),
    );
  }

  private async summary(tx: DbTransaction, scope: TxScope, id: string): Promise<PostingRuleSetDto> {
    const { set, rules } = await this.read(tx, scope, id);
    return postingRuleSetDto(set, rules.length);
  }

  private async detail(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<PostingRuleSetDetailDto> {
    const { set, rules } = await this.read(tx, scope, id);
    return { ...postingRuleSetDto(set, rules.length), rules: rules.map(postingRuleDto) };
  }

  private async read(tx: DbTransaction, scope: TxScope, id: string) {
    const t = postingRuleSets;
    const [set] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, id)));
    if (set === undefined) throw notFound();
    return { set, rules: await this.rulesOf(tx, scope, id) };
  }

  /**
   * The v2 event of a stored posting event: its payload, or the as-built row through its loader. `'no_loader'`: an
   * as-built type nobody registered; `null`: the loader found no source row.
   */
  private async eventOf(
    tx: DbTransaction,
    scope: TxScope,
    row: PostingEventRow,
  ): Promise<PostingEventV2 | 'no_loader' | null> {
    if (row.schemaVersion === 2) return PostingEventV2Schema.parse(row.payload);
    const loader = this.loaders.loaderFor(row.event);
    if (loader === undefined) return 'no_loader';
    return loader.load(tx, scope, row);
  }
}
