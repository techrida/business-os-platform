// Supply's posting event types. Created empty by P7 unit F01 so registry.ts compiles; unit S22 fills it.
import type { PostingEventType } from './registry.js';

export const SUPPLY_POSTING_EVENTS = [] as const satisfies readonly PostingEventType[];
