// The clock of the performance services (P7 unit H24). A token of its own keeps this module free of the attendance
// module; tests pass a fixed clock.
export const PERFORMANCE_CLOCK = Symbol('PERFORMANCE_CLOCK');
export type PerformanceClock = () => Date;
export const systemClock: PerformanceClock = () => new Date();
