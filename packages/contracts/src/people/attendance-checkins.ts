// Web check-in: consent, check-ins, today (P7 unit H18; plan names/people/api.md section 11c).
import { z } from 'zod';

import { peopleDate, peopleDateTime, peopleId } from './common.js';

export const CHECKIN_DIRECTIONS = ['in', 'out'] as const;
export const CheckinDirectionSchema = z.enum(CHECKIN_DIRECTIONS);
export type CheckinDirection = z.infer<typeof CheckinDirectionSchema>;
export const CHECKIN_LOCATION_STATUSES = [
  'captured',
  'denied',
  'unavailable',
  'not_collected',
  'purged',
] as const;
export const CheckinLocationStatusSchema = z.enum(CHECKIN_LOCATION_STATUSES);
export type CheckinLocationStatus = z.infer<typeof CheckinLocationStatusSchema>;
export const CHECKIN_PHOTO_STATUSES = [
  'pending',
  'clean',
  'missing',
  'infected',
  'not_collected',
  'purged',
] as const;
export const CheckinPhotoStatusSchema = z.enum(CHECKIN_PHOTO_STATUSES);
export type CheckinPhotoStatus = z.infer<typeof CheckinPhotoStatusSchema>;
export const CHECKIN_WORK_MODES = ['remote', 'field', 'office'] as const;
export const CheckinWorkModeSchema = z.enum(CHECKIN_WORK_MODES);
export type CheckinWorkMode = z.infer<typeof CheckinWorkModeSchema>;

export const CheckinPolicySchema = z.strictObject({
  photoRequired: z.boolean(),
  locationRequired: z.boolean(),
});
export type CheckinPolicy = z.infer<typeof CheckinPolicySchema>;

export const AttendanceConsentStateDtoSchema = z.strictObject({
  enabled: z.boolean(),
  consentVersion: z.number().int().nullable(),
  text: z.string().nullable(),
  textSha256: z.string().nullable(),
  accepted: z.boolean(),
  acceptedAt: peopleDateTime.nullable(),
});
export type AttendanceConsentStateDto = z.infer<typeof AttendanceConsentStateDtoSchema>;

export const AcceptConsentBodySchema = z.strictObject({
  consentVersion: z.number().int().min(1),
  textSha256: z.string().length(64),
});
export type AcceptConsentBody = z.infer<typeof AcceptConsentBodySchema>;

export const CheckinLocationInputSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('captured'),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).nullable(),
  }),
  z.strictObject({ status: z.enum(['denied', 'unavailable', 'not_collected']) }),
]);
/** (H18) */
export type CheckinLocationInput = z.infer<typeof CheckinLocationInputSchema>;

export const CreateCheckinBodySchema = z.strictObject({
  direction: CheckinDirectionSchema,
  clientTime: peopleDateTime,
  workMode: CheckinWorkModeSchema,
  location: CheckinLocationInputSchema,
  note: z.string().trim().max(500).nullable().optional(),
});
export type CreateCheckinBody = z.infer<typeof CreateCheckinBodySchema>;

export const AttachCheckinPhotoBodySchema = z.strictObject({ documentId: peopleId });
export type AttachCheckinPhotoBody = z.infer<typeof AttachCheckinPhotoBodySchema>;

export const AttendanceCheckinDtoSchema = z.strictObject({
  id: peopleId,
  employeeId: peopleId,
  direction: CheckinDirectionSchema,
  serverTime: peopleDateTime,
  workDate: peopleDate,
  workMode: CheckinWorkModeSchema,
  locationStatus: CheckinLocationStatusSchema,
  photoStatus: CheckinPhotoStatusSchema,
  note: z.string().nullable(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  accuracyM: z.number().nullable().optional(),
  photoDocumentId: peopleId.nullable().optional(),
});
export type AttendanceCheckinDto = z.infer<typeof AttendanceCheckinDtoSchema>;

export const AttendanceTodayDtoSchema = z.strictObject({
  workDate: peopleDate,
  state: z.enum(['not_checked_in', 'checked_in', 'checked_out']),
  lastCheckin: AttendanceCheckinDtoSchema.nullable(),
  consent: AttendanceConsentStateDtoSchema,
  policy: CheckinPolicySchema,
  collectsPhoto: z.boolean(),
  collectsLocation: z.boolean(),
});
export type AttendanceTodayDto = z.infer<typeof AttendanceTodayDtoSchema>;
