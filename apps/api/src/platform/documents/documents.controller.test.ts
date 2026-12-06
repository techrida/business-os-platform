// Small pure helpers of the two controllers. The routes themselves are covered by documents.integration.test.ts.
import 'reflect-metadata';

import { BadRequestException, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import {
  DocumentsController,
  LengthRequiredException,
  parseContentLength,
} from './documents.controller';
import type { DocumentsService } from './documents.service';
import type { ScannerWarmer } from './scanner-warmer';
import { contentDisposition } from './files.controller';

describe('parseContentLength', () => {
  it('reads a plain integer', () => {
    expect(parseContentLength('0')).toBe(0);
    expect(parseContentLength('26214400')).toBe(26_214_400);
  });

  it('is 411 when the header is missing', () => {
    expect(() => parseContentLength(undefined)).toThrow(LengthRequiredException);
    expect(new LengthRequiredException().getStatus()).toBe(411);
  });

  it('is 400 for anything that is not a plain non-negative integer', () => {
    for (const bad of ['', '-1', '1e6', '12abc', ' 12', '1.5', '9'.repeat(13)]) {
      expect(() => parseContentLength(bad)).toThrow(BadRequestException);
    }
  });
});

describe('contentDisposition', () => {
  it('is an attachment with an ASCII fallback and the exact UTF-8 name', () => {
    expect(contentDisposition('invoice.pdf')).toBe(
      `attachment; filename="invoice.pdf"; filename*=UTF-8''invoice.pdf`,
    );
    const nepali = contentDisposition('बिल 2082.pdf');
    expect(nepali).toContain('filename="___ 2082.pdf"');
    expect(nepali).toContain("filename*=UTF-8''%E0%A4%AC");
  });

  it('cannot be broken out of with quotes, semicolons or percent signs', () => {
    const header = contentDisposition('a";x=1; b%.pdf');
    expect(header.startsWith('attachment; filename="a__x=1_ b_.pdf"')).toBe(true);
    // Between the quotes there is no quote or backslash, so the value cannot end early.
    expect(/filename="([^"\\]*)"/.exec(header)?.[1]).toBe('a__x=1_ b_.pdf');
  });
});

describe('POST /v1/documents/scanner/warm (X-C11)', () => {
  it('POST scanner/warm answers 204 and warms', () => {
    const warmer = { warm: vi.fn() };
    const controller = new DocumentsController(
      {} as DocumentsService,
      {} as Db,
      warmer as unknown as ScannerWarmer,
    );
    controller.warmScanner();
    expect(warmer.warm).toHaveBeenCalledTimes(1);

    const handler = Object.getOwnPropertyDescriptor(DocumentsController.prototype, 'warmScanner')
      ?.value as object;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('scanner/warm');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(204);
  });
});
