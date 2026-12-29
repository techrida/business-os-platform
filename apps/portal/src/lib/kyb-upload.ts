import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from '@bos/contracts';

export const KYB_UPLOAD_MIME: readonly string[] = ALLOWED_MIME.filter(
  (m) => m === 'application/pdf' || m.startsWith('image/'),
);

export const KYB_UPLOAD_ACCEPT = KYB_UPLOAD_MIME.join(',');

const MiB = 1024 * 1024;

export function kybFileProblem(file: { name: string; type: string; size: number }): string | null {
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (file.name.trim() === '' || /[/\\\u0000-\u001f\u007f]/.test(file.name)) {
    return 'This file has no usable name. Rename it and try again.';
  }
  if (!KYB_UPLOAD_MIME.includes(file.type)) {
    return `${file.name} is not a PDF or a picture (PNG, JPEG or WebP).`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_UPLOAD_BYTES) {
    return `${file.name} is larger than ${Math.floor(MAX_UPLOAD_BYTES / MiB)} MB.`;
  }
  return null;
}
