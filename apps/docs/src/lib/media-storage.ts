import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type MediaDriver = 'local' | 's3';

export interface MediaPutResult {
  key: string;
  url: string;
  size: number;
  contentType: string;
}

export interface MediaObject {
  body: Buffer;
  contentType: string;
  size: number;
  etag?: string;
}

export interface MediaListItem {
  key: string;
  url: string;
  size: number;
  contentType: string;
  lastModified: string;
}

const MIME_MAP: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
};

const EMPTY_SHA256 = sha256Hex('');

export function getMediaDriver(): MediaDriver {
  return process.env.DOCS_MEDIA_DRIVER?.toLowerCase() === 's3' ? 's3' : 'local';
}

export function getLocalMediaDir(): string {
  const configured = process.env.DOCS_MEDIA_DIR;
  return configured ? path.resolve(configured) : path.resolve(process.cwd(), '.data/media');
}

export function inferContentType(key: string): string {
  const ext = path.extname(key).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

export function normalizeMediaKey(rawKey: string): string {
  const cleaned = rawKey.trim().replaceAll('\\', '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error(`Invalid media key: "${rawKey}"`);
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Invalid path segment in media key: "${rawKey}"`);
    }
  }
  return segments.join('/');
}

export function getLocalMediaPath(rawKey: string): string {
  const root = getLocalMediaDir();
  const key = normalizeMediaKey(rawKey);
  const resolved = path.resolve(root, key);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error(`Media key escapes storage directory: "${rawKey}"`);
  }
  return resolved;
}

function encodeObjectKey(key: string): string {
  return key
    .split('/')
    .map((segment) => rfc3986Encode(segment))
    .join('/');
}

export function getMediaPublicUrl(rawKey: string): string {
  const key = normalizeMediaKey(rawKey);
  if (getMediaDriver() === 's3') {
    const publicBase = process.env.DOCS_S3_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    if (publicBase) {
      return `${publicBase}/${encodeObjectKey(key)}`;
    }
  }
  return `/api/docs-media/${encodeObjectKey(key)}`;
}

/* ===== Local driver ===== */

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

async function collectLocalFiles(baseDir: string, currentDir: string): Promise<MediaListItem[]> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if (isEnoent(err)) return [];
    throw err;
  }

  const items: MediaListItem[] = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      items.push(...(await collectLocalFiles(baseDir, fullPath)));
    } else if (entry.isFile()) {
      const info = await stat(fullPath);
      const relKey = path.relative(baseDir, fullPath).replaceAll('\\', '/');
      items.push({
        key: relKey,
        url: getMediaPublicUrl(relKey),
        size: info.size,
        contentType: inferContentType(relKey),
        lastModified: info.mtime.toISOString(),
      });
    }
  }
  return items;
}

/* ===== Zero-dependency AWS SigV4 S3 driver (Garage, MinIO, R2, S3) ===== */

interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
}

function getS3Config(): S3Config {
  const endpoint = process.env.DOCS_S3_ENDPOINT?.replace(/\/+$/, '');
  const bucket = process.env.DOCS_S3_BUCKET?.trim();
  const region = process.env.DOCS_S3_REGION?.trim() || 'auto';
  const accessKey = process.env.DOCS_S3_ACCESS_KEY;
  const secretKey = process.env.DOCS_S3_SECRET_KEY;

  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error(
      'Missing S3 media configuration. Required env vars: DOCS_S3_ENDPOINT, DOCS_S3_BUCKET, DOCS_S3_ACCESS_KEY, DOCS_S3_SECRET_KEY.',
    );
  }

  return { endpoint, bucket, region, accessKey, secretKey };
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

interface SignedS3Request {
  url: string;
  headers: Record<string, string>;
}

function signS3Request(params: {
  config: S3Config;
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  objectKey?: string;
  query?: Record<string, string>;
  contentType?: string;
  payloadHash: string;
}): SignedS3Request {
  const { config, method, objectKey, query, contentType, payloadHash } = params;
  const endpointUrl = new URL(config.endpoint);
  const basePath = endpointUrl.pathname.replace(/\/+$/, '');
  const keySegment = objectKey ? `/${encodeObjectKey(objectKey)}` : '';
  const canonicalUri = `${basePath}/${rfc3986Encode(config.bucket)}${keySegment}`;

  const sortedQueryEntries = Object.entries(query ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = sortedQueryEntries
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join('&');

  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const headerEntries: Array<[string, string]> = [
    ['host', endpointUrl.host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (contentType) {
    headerEntries.push(['content-type', contentType]);
  }
  headerEntries.sort(([a], [b]) => a.localeCompare(b));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v.trim()}\n`).join('');
  const signedHeaders = headerEntries.map(([k]) => k).join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${config.secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }

  const fullUrl = `${endpointUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  return { url: fullUrl, headers };
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function parseListObjectsXml(xml: string): MediaListItem[] {
  const items: MediaListItem[] = [];
  const blockRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
  for (const match of xml.matchAll(blockRegex)) {
    const block = match[1];
    if (!block) continue;
    const keyMatch = /<Key>([^<]+)<\/Key>/.exec(block);
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    const modifiedMatch = /<LastModified>([^<]+)<\/LastModified>/.exec(block);
    if (!keyMatch?.[1]) continue;

    const key = unescapeXml(keyMatch[1]);
    items.push({
      key,
      url: getMediaPublicUrl(key),
      size: sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) : 0,
      contentType: inferContentType(key),
      lastModified: modifiedMatch?.[1] ? unescapeXml(modifiedMatch[1]) : new Date(0).toISOString(),
    });
  }
  return items;
}

/* ===== Public adapter API ===== */

export async function putMedia(
  rawKey: string,
  data: Buffer | Uint8Array,
  contentType?: string,
): Promise<MediaPutResult> {
  const key = normalizeMediaKey(rawKey);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const resolvedType = contentType || inferContentType(key);

  if (getMediaDriver() === 's3') {
    const config = getS3Config();
    const signed = signS3Request({
      config,
      method: 'PUT',
      objectKey: key,
      contentType: resolvedType,
      payloadHash: sha256Hex(buffer),
    });
    const res = await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(buffer),
    });
    if (!res.ok) {
      throw new Error(`S3 putMedia failed (${res.status}) for key "${key}"`);
    }
    return {
      key,
      url: getMediaPublicUrl(key),
      size: buffer.byteLength,
      contentType: resolvedType,
    };
  }

  const filePath = getLocalMediaPath(key);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, buffer);
  return {
    key,
    url: getMediaPublicUrl(key),
    size: buffer.byteLength,
    contentType: resolvedType,
  };
}

export async function getMedia(rawKey: string): Promise<MediaObject | null> {
  const key = normalizeMediaKey(rawKey);

  if (getMediaDriver() === 's3') {
    const config = getS3Config();
    const signed = signS3Request({
      config,
      method: 'GET',
      objectKey: key,
      payloadHash: EMPTY_SHA256,
    });
    const res = await fetch(signed.url, { method: 'GET', headers: signed.headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 getMedia failed (${res.status}) for key "${key}"`);
    }
    const arrayBuf = await res.arrayBuffer();
    const body = Buffer.from(arrayBuf);
    const etag = res.headers.get('etag');
    const obj: MediaObject = {
      body,
      contentType: res.headers.get('content-type') ?? inferContentType(key),
      size: body.byteLength,
    };
    if (etag) obj.etag = etag;
    return obj;
  }

  const filePath = getLocalMediaPath(key);
  try {
    const body = await readFile(filePath);
    return {
      body,
      contentType: inferContentType(key),
      size: body.byteLength,
    };
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
}

export async function listMedia(prefix?: string): Promise<MediaListItem[]> {
  const cleanPrefix = prefix ? normalizeMediaKey(prefix) : undefined;

  if (getMediaDriver() === 's3') {
    const config = getS3Config();
    const query: Record<string, string> = { 'list-type': '2' };
    if (cleanPrefix) {
      query.prefix = cleanPrefix;
    }
    const signed = signS3Request({
      config,
      method: 'GET',
      query,
      payloadHash: EMPTY_SHA256,
    });
    const res = await fetch(signed.url, { method: 'GET', headers: signed.headers });
    if (!res.ok) {
      throw new Error(`S3 listMedia failed (${res.status})`);
    }
    const xml = await res.text();
    return parseListObjectsXml(xml).sort((a, b) => a.key.localeCompare(b.key));
  }

  const root = getLocalMediaDir();
  const all = await collectLocalFiles(root, root);
  const filtered = cleanPrefix ? all.filter((item) => item.key.startsWith(cleanPrefix)) : all;
  return filtered.sort((a, b) => a.key.localeCompare(b.key));
}

export async function deleteMedia(rawKey: string): Promise<boolean> {
  const key = normalizeMediaKey(rawKey);

  if (getMediaDriver() === 's3') {
    const config = getS3Config();
    const signed = signS3Request({
      config,
      method: 'DELETE',
      objectKey: key,
      payloadHash: EMPTY_SHA256,
    });
    const res = await fetch(signed.url, { method: 'DELETE', headers: signed.headers });
    if (res.status === 404) return false;
    if (!res.ok && res.status !== 204) {
      throw new Error(`S3 deleteMedia failed (${res.status}) for key "${key}"`);
    }
    return true;
  }

  const filePath = getLocalMediaPath(key);
  try {
    await unlink(filePath);
    return true;
  } catch (err) {
    if (isEnoent(err)) return false;
    throw err;
  }
}
