import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import {
  getLocalMediaPath,
  getMedia,
  getMediaDriver,
  inferContentType,
  normalizeMediaKey,
} from '@/lib/media-storage';

export const runtime = 'nodejs';

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

interface RouteContext {
  params: Promise<{ path: string[] }>;
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return null;
  const startRaw = match[1] ?? '';
  const endRaw = match[2] ?? '';
  if (!startRaw && !endRaw) return null;

  let start: number;
  let end: number;

  if (!startRaw) {
    const suffixLength = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startRaw, 10);
    end = endRaw ? Number.parseInt(endRaw, 10) : totalSize - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return null;
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

function buildHeaders(contentType: string, contentLength: number): Headers {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Content-Length', String(contentLength));
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', IMMUTABLE_CACHE);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (contentType === 'image/svg+xml') {
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  }
  return headers;
}

async function handleMediaRequest(
  req: Request,
  context: RouteContext,
  isHead: boolean,
): Promise<Response> {
  const { path: segments } = await context.params;
  if (!segments || segments.length === 0) {
    return NextResponse.json({ error: 'Media key is required' }, { status: 400 });
  }

  let key: string;
  try {
    key = normalizeMediaKey(segments.map((s) => decodeURIComponent(s)).join('/'));
  } catch {
    return NextResponse.json({ error: 'Invalid media path' }, { status: 400 });
  }

  const rangeHeader = req.headers.get('range');

  if (getMediaDriver() === 'local') {
    let filePath: string;
    try {
      filePath = getLocalMediaPath(key);
    } catch {
      return NextResponse.json({ error: 'Invalid media path' }, { status: 400 });
    }

    let info;
    try {
      info = await stat(filePath);
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: unknown }).code === 'ENOENT'
      ) {
        return NextResponse.json({ error: 'Media not found' }, { status: 404 });
      }
      throw err;
    }

    if (!info.isFile()) {
      return NextResponse.json({ error: 'Media not found' }, { status: 404 });
    }

    const contentType = inferContentType(key);

    if (rangeHeader) {
      const range = parseByteRange(rangeHeader, info.size);
      if (!range) {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${info.size}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }
      const chunkLength = range.end - range.start + 1;
      const headers = buildHeaders(contentType, chunkLength);
      headers.set('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`);
      if (isHead) {
        return new Response(null, { status: 206, headers });
      }
      const stream = Readable.toWeb(
        createReadStream(filePath, { start: range.start, end: range.end }),
      ) as ReadableStream<Uint8Array>;
      return new Response(stream, { status: 206, headers });
    }

    const headers = buildHeaders(contentType, info.size);
    if (isHead) {
      return new Response(null, { status: 200, headers });
    }
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: 200, headers });
  }

  // S3 fallback proxy when DOCS_S3_PUBLIC_BASE_URL is not configured.
  const obj = await getMedia(key);
  if (!obj) {
    return NextResponse.json({ error: 'Media not found' }, { status: 404 });
  }

  if (rangeHeader) {
    const range = parseByteRange(rangeHeader, obj.size);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${obj.size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }
    const slice = obj.body.subarray(range.start, range.end + 1);
    const headers = buildHeaders(obj.contentType, slice.byteLength);
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${obj.size}`);
    if (obj.etag) headers.set('ETag', obj.etag);
    return new Response(isHead ? null : new Uint8Array(slice), { status: 206, headers });
  }

  const headers = buildHeaders(obj.contentType, obj.size);
  if (obj.etag) headers.set('ETag', obj.etag);
  return new Response(isHead ? null : new Uint8Array(obj.body), { status: 200, headers });
}

export async function GET(req: Request, context: RouteContext): Promise<Response> {
  return handleMediaRequest(req, context, false);
}

export async function HEAD(req: Request, context: RouteContext): Promise<Response> {
  return handleMediaRequest(req, context, true);
}
