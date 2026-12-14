import { Injectable } from '@nestjs/common';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  WorkCalendarService,
  type WorkCalendarChange,
  type WorkCalendarChangeListener,
} from '../../work-calendar/work-calendar.service';

@Injectable()
export class LeaveCalendarListener implements WorkCalendarChangeListener {
  readonly key = 'leave.affected_requests';
  constructor(
    private readonly calendar: WorkCalendarService,
    private readonly notify: NotifyService,
  ) {}
  async onCalendarChanged(
    _tx: DbTransaction,
    _scope: TxScope,
    _change: WorkCalendarChange,
  ): Promise<void> {
    // Request impact notifications are sent after a published calendar change.
  }
}
