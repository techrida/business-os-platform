// Moved from `documents.ts` so client files can read them without the zod schemas; that file re-exports them.

/** The only types the upload route accepts. Checked against the detected type, not just the declared one. */
export const ALLOWED_MIME = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv',
] as const;

/** 25 MiB. Same number as the size_bytes CHECK in migration 0004. */
export const MAX_UPLOAD_BYTES = 26_214_400;

/**
 * How long a screen waits on a generated PDF that is "being prepared" before it stops checking by itself (round 4,
 * R4c2: TR-Q4). Every render sweeper (quotation, invoice, purchase order) either stores the PDF or gives up within this
 * time, so a screen that polls this long sees the outcome; the API's retry policy (render-retry.ts) is tested against
 * it, with at least 5 minutes to spare (documents#11). 20 minutes.
 */
export const PDF_PREPARE_WITHIN_MS = 20 * 60_000;
