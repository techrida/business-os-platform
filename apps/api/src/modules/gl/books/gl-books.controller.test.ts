import 'reflect-metadata';

import { OPEN_BOOKS_CONFIRM_TEXT } from '@bos/contracts';
import { UnauthorizedException } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedRequest } from '../../../platform/auth/claims';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { GlBooksController } from './gl-books.controller';

describe('GlBooksController', () => {
  it('K1 refuses open without a fresh sign-in before calling the service', async () => {
    const open = vi.fn();
    const controller = new GlBooksController(
      { open } as never,
      {} as never,
      {} as never,
      { verifyIdToken: vi.fn(() => Promise.resolve({})) } as never,
    );
    const request = { auth: { userId: 'user-id' } } as AuthenticatedRequest;
    await expect(
      controller.open(
        'open-books-idempotency',
        { expectedVersion: 1, confirmText: OPEN_BOOKS_CONFIRM_TEXT },
        request,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.open(
        'open-books-idempotency',
        { expectedVersion: 1, confirmText: OPEN_BOOKS_CONFIRM_TEXT },
        request,
      ),
    ).rejects.toMatchObject({ response: { code: 'step_up_required' } });
    expect(open).not.toHaveBeenCalled();
  });

  it('K2 routes carry the permissions from the books route table', () => {
    const routes: [keyof GlBooksController, string][] = [
      ['getBooks', 'gl.account.read'],
      ['updateBooks', 'gl.books.manage'],
      ['startTrial', 'gl.books.manage'],
      ['rebuild', 'gl.books.manage'],
      ['open', 'gl.books.open'],
      ['listRuns', 'gl.books.manage'],
      ['getRun', 'gl.books.manage'],
      ['exportRun', 'gl.books.manage'],
      ['listExceptions', 'gl.account.read'],
      ['retryException', 'gl.exception.resolve'],
      ['ignoreException', 'gl.exception.resolve'],
      ['listSignoffs', 'gl.account.read'],
      ['recordSignoff', 'gl.books.manage'],
      ['tieOuts', 'gl.books.manage'],
    ];
    for (const [method, permission] of routes) {
      expect(Reflect.getMetadata(CAN_KEY, GlBooksController.prototype[method])).toBe(permission);
    }
  });

  it('POSTs audited run export with status 200', () => {
    const handler = GlBooksController.prototype.exportRun;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('posting-runs/:id/export');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
  });
});
