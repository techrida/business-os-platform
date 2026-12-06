// The bell and inbox routes. Every route is @AnyAuthenticated: a notification belongs to its user, so the
// rule is "your own rows only" (enforced in NotifyService by the principal's user id), not a permission.
// Serves the Security NFR: another user's notification id answers 404, never 403, so ids stay unconfirmed.
// GET /v1/notifications/stream (X-C17) tells the caller's tab when to re-read its badge; it carries no data.
import type { NotificationDto, UnreadCountDto } from '@bos/contracts';
import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  type MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Sse,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { z } from 'zod';

import { AnyAuthenticated } from '../authz/decorators';
import { principal } from '../authz/principal';
import { BadgeStreamService } from './badge-stream.service';
import { NotifyService } from './notify.service';

// A stream ends after 4 minutes; the browser reconnects through the web app, which checks the session again.
const STREAM_PING_MS = 25_000;
const STREAM_MAX_MS = 240_000;

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.guid().optional(),
});

/** Field names only in the message: echoing values back would reflect caller-controlled text. */
function parse<S extends z.ZodType>(schema: S, value: unknown, what: string): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
    throw new BadRequestException(`Invalid ${what}: ${fields.join(', ')}`);
  }
  return parsed.data;
}

@Controller('v1/notifications')
export class NotifyController {
  constructor(
    private readonly notify: NotifyService,
    private readonly badges: BadgeStreamService,
  ) {}

  @Get()
  @AnyAuthenticated()
  list(@Query() query: unknown): Promise<NotificationDto[]> {
    const q = parse(ListQuery, query, 'query');
    return this.notify.listMine(q.limit, q.before);
  }

  @Get('unread-count')
  @AnyAuthenticated()
  async unreadCount(): Promise<UnreadCountDto> {
    return { count: await this.notify.unreadCount() };
  }

  @Sse('stream')
  @AnyAuthenticated()
  stream(): Observable<MessageEvent> {
    // Read now: the request context is bound for the handler call, not for the subscriber below.
    const { tenantId, userId } = principal();
    return new Observable<MessageEvent>((sub) => {
      // Opens the stream at once and tells the browser to wait 5 s before reconnecting.
      sub.next({ type: 'ping', data: {}, retry: 5_000 });
      const stop = this.badges.subscribe(tenantId, userId, () =>
        sub.next({ type: 'counts', data: {} }),
      );
      const ping = setInterval(() => sub.next({ type: 'ping', data: {} }), STREAM_PING_MS);
      const end = setTimeout(() => sub.complete(), STREAM_MAX_MS);
      return () => {
        stop();
        clearInterval(ping);
        clearTimeout(end);
      };
    });
  }

  @Post(':id/read')
  @HttpCode(204)
  @AnyAuthenticated()
  async markRead(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.notify.markRead(id);
  }
}
