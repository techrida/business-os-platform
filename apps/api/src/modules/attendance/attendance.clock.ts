/** The time attendance code treats as "now". Tests pass a fixed clock; production uses the default. */
export const ATTENDANCE_CLOCK = Symbol('ATTENDANCE_CLOCK');
export type AttendanceClock = () => Date;
export const systemClock: AttendanceClock = () => new Date();
