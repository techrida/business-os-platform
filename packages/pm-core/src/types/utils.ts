/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */
// Ported from Plane Community Edition v1.5.1 (cefbcbc): packages/types/src/utils.ts.
// Modified for Business OS, 2026-12: only the helper types the PM core uses.

export type CompleteOrEmpty<T> = T | Record<string, never>;

export type SingleOrArray<T> = T extends null | undefined ? T : T | T[];
