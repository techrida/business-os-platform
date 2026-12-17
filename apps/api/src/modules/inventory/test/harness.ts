import type { PostingEventV2 } from '@bos/contracts';
import { HttpException } from '@nestjs/common';

import type { StockPostingPort } from '../ports/stock-posting.port';

export interface FailureDetails {
  status?: number;
  code?: string;
  message: string;
  reason?: string;
}

export function failureDetails(error: unknown): FailureDetails {
  if (error instanceof HttpException) {
    const body = error.getResponse() as { code?: string; message?: string; reason?: string };
    return {
      status: error.getStatus(),
      ...(body.code === undefined ? {} : { code: body.code }),
      message: body.message ?? '',
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

export async function failure(promise: Promise<unknown>): Promise<FailureDetails> {
  try {
    await promise;
  } catch (error) {
    return failureDetails(error);
  }
  throw new Error('expected a failure');
}

export async function codeOf(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const response = error.getResponse() as { code?: string; message?: string };
      return {
        status: error.getStatus(),
        code: response.code ?? '',
        message: response.message ?? '',
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

export interface RecordingPostingPort extends StockPostingPort {
  events: PostingEventV2[];
  failNext: Error | null;
}

export function createRecordingPostingPort(): RecordingPostingPort {
  const port: RecordingPostingPort = {
    events: [],
    failNext: null,
    post(_tx, _scope, _actor, event) {
      if (port.failNext) {
        const error = port.failNext;
        port.failNext = null;
        return Promise.reject(error);
      }
      port.events.push(event);
      return Promise.resolve({ created: true, accountingDate: event.accountingDate });
    },
  };
  return port;
}
