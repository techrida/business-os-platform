import type { NotifyService } from '../../../platform/notify/notify.service';
import type { PeopleDailyStep } from '../../employees/people-daily.service';

export const CHECKIN_PHOTOS_STEP_KEY = 'attendance.checkin_photos';
export const CHECKIN_PHOTOS_STEP_ORDER = 40;

export function checkinPhotosStep(_notify: NotifyService): PeopleDailyStep {
  throw new Error('not implemented');
}
