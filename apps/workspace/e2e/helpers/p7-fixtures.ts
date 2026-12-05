import type { APIRequestContext } from '@playwright/test';

export interface P7Api {
  /** GET a Workspace path (for example `/api/projects`) as the signed-in person; the parsed JSON answer. */
  get<T>(path: string): Promise<T>;
  /** POST JSON to a Workspace Route Handler as the signed-in person; the parsed JSON answer. */
  post<T>(path: string, body: unknown): Promise<T>;
}

export async function p7Api(_request: APIRequestContext, _personaKey: string): Promise<P7Api> {
  throw new Error('not implemented');
}
