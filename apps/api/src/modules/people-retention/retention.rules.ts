// Pure rules of the retention run (P7 unit H05).

/** runDate minus `months` calendar months, AD, YYYY-MM-DD. The day is clamped to the last day of the target month. */
export function retentionCutOff(runDate: string, months: number): string {
  void runDate;
  void months;
  throw new Error('not implemented');
}
