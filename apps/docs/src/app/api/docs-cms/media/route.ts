import path from 'node:path';
import { NextResponse } from 'next/server';

import { requireCmsApiSession } from '@/lib/cms-auth';
import {
  deleteMedia,
  getMediaPublicUrl,
  listMedia,
  putMedia,
  type MediaListItem,
} from '@/lib/media-storage';

export const dynamic = 'force-dynamic';

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_MIME_EXTENSIONS: Record<string, string> = {
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/svg+xml': '.svg',
  'video/webm': '.webm',
  'video/mp4': '.mp4',
};

const EXT_TO_MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

function isSafeMediaKey(key: string): boolean {
  if (!key || key.length > 256) return false;
  if (key.includes('..') || key.includes('\\') || key.startsWith('/') || key.endsWith('/')) {
    return false;
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(key);
}

function sanitizePrefix(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll('\\', '/')
    .split('/')
    .map((part) => part.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter((part) => part.length > 0 && part !== '.' && part !== '..');
  return cleaned.join('/');
}

function sanitizeFilename(originalName: string, contentType: string): string {
  const expectedExt = ALLOWED_MIME_EXTENSIONS[contentType] ?? '';
  const parsed = path.posix.parse(originalName.replaceAll('\\', '/'));
  const rawBase = parsed.name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  const base = rawBase.length > 0 ? rawBase : `asset-${Date.now()}`;
  const rawExt = parsed.ext.toLowerCase();
  const validExt =
    contentType === 'image/jpeg' && (rawExt === '.jpg' || rawExt === '.jpeg')
      ? rawExt
      : expectedExt;
  return `${base}${validExt}`;
}

function inferMimeFromKey(key: string): string {
  const ext = path.posix.extname(key).toLowerCase();
  return EXT_TO_MIME[ext] ?? 'application/octet-stream';
}

function normalizeMediaItem(raw: MediaListItem): MediaListItem {
  return {
    key: raw.key,
    url: raw.url || getMediaPublicUrl(raw.key),
    contentType: raw.contentType || inferMimeFromKey(raw.key),
    size: Number.isFinite(raw.size) ? raw.size : 0,
    lastModified: raw.lastModified,
  };
}

export async function GET() {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  try {
    const items = (await listMedia()).map(normalizeMediaItem);
    return NextResponse.json({ items }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[docs-cms] Failed to list media:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to load media library.' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { error: 'Expected multipart/form-data upload payload.' },
      { status: 400 },
    );
  }

  const fileEntry = formData.get('file');
  if (!(fileEntry instanceof File)) {
    return NextResponse.json({ error: 'Missing "file" field in upload.' }, { status: 400 });
  }

  const contentType = fileEntry.type.toLowerCase();
  if (!(contentType in ALLOWED_MIME_EXTENSIONS)) {
    return NextResponse.json(
      {
        error: 'Unsupported file type. Allowed formats: WebP, PNG, JPEG, SVG, WebM, and MP4.',
      },
      { status: 400 },
    );
  }

  if (fileEntry.size <= 0) {
    return NextResponse.json({ error: 'Uploaded file is empty.' }, { status: 400 });
  }

  if (fileEntry.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: 'File exceeds the 15 MB upload limit.' }, { status: 413 });
  }

  const prefixEntry = formData.get('folder') ?? formData.get('prefix');
  const prefix = typeof prefixEntry === 'string' ? sanitizePrefix(prefixEntry) : '';
  const filename = sanitizeFilename(fileEntry.name, contentType);
  const key = prefix.length > 0 ? `${prefix}/${filename}` : filename;

  if (!isSafeMediaKey(key)) {
    return NextResponse.json({ error: 'Invalid upload file key.' }, { status: 400 });
  }

  try {
    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    const stored = await putMedia(key, buffer, contentType);
    const item: MediaListItem = {
      key: stored.key,
      url: stored.url,
      contentType: stored.contentType,
      size: stored.size,
      lastModified: new Date().toISOString(),
    };
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    console.error('[docs-cms] Failed to upload media:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to store uploaded media.' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const unauthorized = await requireCmsApiSession();
  if (unauthorized) return unauthorized;

  const url = new URL(req.url);
  const key = url.searchParams.get('key')?.trim() ?? '';
  if (!isSafeMediaKey(key)) {
    return NextResponse.json({ error: 'Missing or invalid media key.' }, { status: 400 });
  }

  try {
    const deleted = await deleteMedia(key);
    if (!deleted) {
      return NextResponse.json({ error: `Media file "${key}" not found.` }, { status: 404 });
    }
    return NextResponse.json({ deleted: true, key });
  } catch (err) {
    console.error('[docs-cms] Failed to delete media:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Failed to delete media file.' }, { status: 500 });
  }
}
