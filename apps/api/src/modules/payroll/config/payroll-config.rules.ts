// Pure rules of payroll configuration (P7 F28): formula fit, cycles, band validation and DTO mapping.

/** A path like ['A', 'B', 'A'] when the graph has a cycle, else null. */
export function findCycle(deps: ReadonlyMap<string, readonly string[]>): string[] | null {
  const UNSEEN = 0;
  const ON_PATH = 1;
  const DONE = 2;
  const state = new Map<string, number>();
  const path: string[] = [];
  const visit = (code: string): string[] | null => {
    const current = state.get(code) ?? UNSEEN;
    if (current === ON_PATH) {
      const start = path.indexOf(code);
      return [...path.slice(start), code];
    }
    if (current === DONE) return null;
    state.set(code, ON_PATH);
    path.push(code);
    for (const next of deps.get(code) ?? []) {
      const cycle = visit(next);
      if (cycle !== null) return cycle;
    }
    path.pop();
    state.set(code, DONE);
    return null;
  };
  for (const code of deps.keys()) {
    if ((state.get(code) ?? UNSEEN) === UNSEEN) {
      const cycle = visit(code);
      if (cycle !== null) return cycle;
    }
  }
  return null;
}
