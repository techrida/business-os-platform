// Internal diagnostics admin API (/v1/diagnostics/*).
// Blocked from MCP `bos_api_request` via validateApiPath.
// Requires live Founder RBAC permission + explicit runtime operator allowlist (DIAG_OPERATOR_SUBS).
import {
  ActivityPolicyUpdateSchema,
  ActivitySearchQuerySchema,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  Post,
} from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { principal } from '../../platform/authz/principal';
import { ctx } from '../../platform/tenancy/request-context';
import { ActivityPolicyService } from './activity-policy.service';
import { ActivityQueryService } from './activity-query.service';

@Controller('v1/diagnostics')
export class ActivityAdminController {
  constructor(
    private readonly query: ActivityQueryService,
    private readonly policy: ActivityPolicyService,
  ) {}

  @Post('search')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Can('diagnostics.read')
  async search(@Body() body: unknown) {
    const c = ctx();
    const p = principal();
    const parsed = ActivitySearchQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics search query');
    return this.query.search(
      {
        tenantId: c.tenantId,
        organizationId: c.organizationId,
        userId: p.userId,
        subject: c.userId,
        allowPortal: p.grants.has('diagnostics.portal.read'),
        allowValues: p.grants.has('diagnostics.values.read'),
      },
      parsed.data,
    );
  }

  @Post('export')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Header('content-type', 'application/x-ndjson; charset=utf-8')
  @Can('diagnostics.export')
  async export(@Body() body: unknown) {
    const c = ctx();
    const p = principal();
    const parsed = ActivitySearchQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics export query');
    const out = await this.query.exportJsonl(
      {
        tenantId: c.tenantId,
        organizationId: c.organizationId,
        userId: p.userId,
        subject: c.userId,
        allowPortal: p.grants.has('diagnostics.portal.read'),
        allowValues: p.grants.has('diagnostics.values.read'),
      },
      parsed.data,
    );
    return out.content;
  }

  @Post('policy')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Can('diagnostics.manage')
  async updatePolicy(@Body() body: unknown) {
    const c = ctx();
    this.query.assertOperator(c.userId);
    const parsed = ActivityPolicyUpdateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid diagnostics policy update');
    const nextPolicy = {
      mode: parsed.data.mode,
      policy: Math.floor(Date.now() / 1000),
      expiresAtMs: parsed.data.expiresAtMs,
      disabled: parsed.data.disabled === true,
    };
    await this.policy.publishPolicy(parsed.data.surface, nextPolicy, parsed.data.disabled);
    return { ok: true, policy: nextPolicy };
  }
}
