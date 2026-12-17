// Lists stored posting events for the posting rules preview picker (P7 unit F34).
import type { PostingEventPickDto, PostingEventPickQuery } from '@bos/contracts';
import { POSTING_EVENT_PICK_LIMIT } from '@bos/contracts';
import { postingEvents } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY } from '../../../platform/db/tx';
import { escapeLike } from '../../../platform/list/search-page';
import { GlRulesCaller } from './gl-rules.caller';

@Injectable()
export class PostingEventPickerService {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly caller: GlRulesCaller,
  ) {}

  list(query: PostingEventPickQuery): Promise<PostingEventPickDto[]> {
    const { scope, actor } = this.caller.current();
    const filters: SQL[] = [
      eq(postingEvents.tenantId, scope.tenantId),
      eq(postingEvents.organizationId, scope.organizationId),
      eq(postingEvents.event, query.eventType),
    ];
    if (query.q !== undefined && query.q !== '') {
      filters.push(
        sql`coalesce(${postingEvents.payload}->>'documentNumber', ${postingEvents.payload}->>'number') ILIKE ${`%${escapeLike(query.q)}%`}`,
      );
    }

    return this.tenants.runInTenant(
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({
            id: postingEvents.id,
            eventType: postingEvents.event,
            sourceType: postingEvents.sourceType,
            sourceId: postingEvents.sourceId,
            documentNumber: sql<
              string | null
            >`coalesce(${postingEvents.payload}->>'documentNumber', ${postingEvents.payload}->>'number')`,
            accountingDate: sql<string>`coalesce(${postingEvents.accountingDate}, (${postingEvents.createdAt} AT TIME ZONE 'Asia/Kathmandu')::date)::text`,
            createdAt: postingEvents.createdAt,
          })
          .from(postingEvents)
          .where(and(...filters))
          .orderBy(desc(postingEvents.createdAt), desc(postingEvents.id))
          .limit(POSTING_EVENT_PICK_LIMIT);

        return rows.map((row) => ({
          id: row.id,
          eventType: row.eventType,
          sourceType: row.sourceType,
          sourceId: row.sourceId,
          documentNumber: row.documentNumber ?? null,
          accountingDate: row.accountingDate,
          createdAt: row.createdAt.toISOString(),
        }));
      },
      READ_ONLY,
    );
  }
}
