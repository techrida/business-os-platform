// Internal diagnostics admin API (/v1/diagnostics/*).
// Blocked from MCP `bos_api_request` via validateApiPath.
// Human-only: live Founder RBAC grant re-read from the database, explicit runtime operator allowlist
// (DIAG_OPERATOR_SUBS, matched on the ZITADEL subject), and recent step-up (x-bos-id-token) for values,
// export and policy changes. Machine actors and portal callers are refused.
import {
  ActivityDetailQuerySchema,
  ActivityPolicyUpdateSchema,
  ActivitySearchQuerySchema,
  type ActivityRecord,
  type ActivitySearchResponse,
} from '@bos/contracts';
import {
  ACTIVITY_MAX_ACTIVATION_LEASE_DAYS,
  type ActivityMode,
} from '@bos/contracts/constants';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Header,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Req,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import {
  assertRecentIdToken,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
  StepUpRequiredException,
  stepUpMaxAgeFromEnv,
} from '../../platform/auth/step-up';
import { Can } from '../../platform/authz/decorators';
import { principal } from '../../platform/authz/principal';
import { ctx } from '../../platform/tenancy/request-context';
import { DiagAlertsService } from './activity-alerts.service';
import { ActivityPolicyService } from './activity-policy.service';
import { ActivityQueryService, type DiagnosticsViewerScope } from './activity-query.service';

export interface DiagnosticsAlertSummary {
  rule: string;
  severity: string;
  surface: string;
  release: string;
  summary: string;
}

export type DiagnosticsSearchResult = ActivitySearchResponse & {
  alerts: DiagnosticsAlertSummary[];
};

const forbiddenBody = { code: 'forbidden', message: 'Forbidden', reason: 'no_permission' } as const;

@Controller('v1/diagnostics')
export class ActivityAdminController {
  private readonly stepUpMaxAge: number;

  constructor(
    private readonly query: ActivityQueryService,
    private readonly policy: ActivityPolicyService,
    private readonly alerts: DiagAlertsService,
    @Optional()
    @Inject(JwtVerifier)
    private readonly verifier?: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    stepUpMaxAge?: number,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    this.stepUpMaxAge = stepUpMaxAge ?? stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS);
  }

  /** Human staff only: a machine API client or portal caller never reaches operator reads. */
  private requireHumanStaff(): void {
    const p = principal();
    if (p.machine !== undefined || p.orgKind !== 'staff') {
      throw new ForbiddenException(forbiddenBody);
    }
  }

  private viewerScope(): DiagnosticsViewerScope {
    const c = ctx();
    const p = principal();
    return {
      tenantId: c.tenantId,
      organizationId: c.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      userId: p.userId,
      subject: p.zitadelUserId,
      actor: {
        kind: p.machine === undefined ? 'user' : 'machine',
        id: p.userId,
        ip: c.ip,
        userAgent: c.userAgent,
        correlationId: c.correlationId,
      },
    };
  }

  private resolveVerifier(): JwtVerifier | undefined {
    if (this.verifier) return this.verifier;
    try {
      return this.moduleRef?.get(JwtVerifier, { strict: false });
    } catch {
      return undefined;
    }
  }

  /** Throws 401 step_up_required unless x-bos-id-token is a recent sign-in of the caller. */
  private async stepUp(req: AuthenticatedRequest, idToken: string | undefined): Promise<void> {
    const verifier = this.resolveVerifier();
    if (!verifier) throw new StepUpRequiredException(this.stepUpMaxAge);
    const p = principal();
    await assertRecentIdToken(
      verifier,
      idToken,
      req.auth?.userId ?? p.zitadelUserId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
  }

  private alertsFor(
    scope: DiagnosticsViewerScope,
    allowPortal: boolean,
  ): DiagnosticsAlertSummary[] {
    if (!this.alerts) return [];
    const source = this.alerts as unknown as {
      forScope?: (
        tenantId: string,
        organizationId: string,
        portal: boolean,
      ) => DiagnosticsAlertSummary[];
    };
    if (typeof source.forScope !== 'function') return [];
    try {
      const list = source.forScope(scope.tenantId, scope.organizationId, allowPortal);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  @Post('search')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Can('diagnostics.read')
  async search(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<DiagnosticsSearchResult> {
    this.requireHumanStaff();
    const scope = this.viewerScope();
    const parsed = ActivitySearchQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics search query');
    const access = await this.query.authorize(scope, 'diagnostics.read');
    if (access.hasValuesPermission) {
      await this.stepUp(req, idToken);
      access.valuesAuthorized = true;
    }
    const page = await this.query.search(scope, parsed.data, access);
    return { ...page, alerts: this.alertsFor(scope, Boolean(access.allowPortal)) };
  }

  @Post('detail')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Can('diagnostics.read')
  async detail(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<ActivityRecord> {
    this.requireHumanStaff();
    const scope = this.viewerScope();
    const parsed = ActivityDetailQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics detail query');
    const access = await this.query.authorize(scope, 'diagnostics.read');
    if (access.hasValuesPermission) {
      await this.stepUp(req, idToken);
      access.valuesAuthorized = true;
    }
    const item = await this.query.detail(scope, parsed.data, access);
    if (item === null) throw new NotFoundException('Event not found');
    return item;
  }

  @Post('export')
  @HttpCode(200)
  @Header('cache-control', 'private, no-store')
  @Header('content-type', 'application/x-ndjson; charset=utf-8')
  @Header('content-disposition', 'attachment; filename="diagnostics-export.jsonl"')
  @Header('x-content-type-options', 'nosniff')
  @Can('diagnostics.export')
  async export(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<string> {
    this.requireHumanStaff();
    const scope = this.viewerScope();
    const parsed = ActivitySearchQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics export query');
    const access = await this.query.authorize(scope, 'diagnostics.export');
    // Export always requires a recent step-up; values are included only with the live values grant.
    await this.stepUp(req, idToken);
    access.valuesAuthorized = access.hasValuesPermission;
    const out = await this.query.exportJsonl(scope, parsed.data, access);
    return out.content;
  }

  @Post('policy')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Can('diagnostics.manage')
  async updatePolicy(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<{
    ok: true;
    policy: { mode: ActivityMode; policy: number; expiresAtMs: number; disabled: boolean };
  }> {
    this.requireHumanStaff();
    const scope = this.viewerScope();
    const parsed = ActivityPolicyUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics policy update');
    const currentEnv = this.policy.environment;
    if (typeof currentEnv === 'string' && currentEnv !== '' && parsed.data.environment !== currentEnv) {
      throw new BadRequestException('Unknown diagnostics environment');
    }
    await this.query.authorize(scope, 'diagnostics.manage');
    await this.stepUp(req, idToken);
    const nowMs = Date.now();
    if (!parsed.data.disabled) {
      const hardEndMs =
        typeof this.policy.hardEndUtc === 'string' ? Date.parse(this.policy.hardEndUtc) : Number.NaN;
      const leaseCap = nowMs + ACTIVITY_MAX_ACTIVATION_LEASE_DAYS * 86_400_000;
      const ceiling = Number.isFinite(hardEndMs) ? Math.min(leaseCap, hardEndMs) : leaseCap;
      if (
        !Number.isFinite(parsed.data.expiresAtMs) ||
        parsed.data.expiresAtMs <= nowMs ||
        parsed.data.expiresAtMs > ceiling
      ) {
        throw new BadRequestException('Policy expiry is outside the allowed window');
      }
    }
    const nextPolicy = {
      mode: parsed.data.mode,
      policy: Math.floor(nowMs / 1000),
      expiresAtMs: parsed.data.expiresAtMs,
      disabled: parsed.data.disabled === true,
    };
    await this.policy.publishPolicy(parsed.data.surface, nextPolicy, parsed.data.disabled);
    await this.query.recordAudit(scope, {
      action: 'diagnostics.policy.update',
      reason: 'policy_change',
      metaAction: 'policy_update',
      count: 0,
    });
    return { ok: true, policy: nextPolicy };
  }
}
