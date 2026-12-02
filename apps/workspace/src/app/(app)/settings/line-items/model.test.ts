import {expect,it} from 'vitest';
import { newestFirst, modeFor, requiredFor, conflictKind } from './model';
it('orders new entries first',()=>expect(newestFirst([{createdAt:'2026-01-01'},{createdAt:'2026-12-01'}])[0]?.createdAt).toBe('2026-12-01'));
