// A P7 browser test may not skip, because a skipped test makes QA pass without checking anything.
// This reporter fails the run when one did.

/** P7 tests are the spec files under e2e/p7/ of the workspace or the portal. */
export const P7_FOLDER = '/e2e/p7/';

/**
 * One message per skipped P7 test.
 * @param {readonly { file: string; title: string; outcome: string }[]} tests
 * @returns {string[]}
 */
export function p7SkipProblems(tests) {
  const problems = [];
  for (const test of tests) {
    const file = test.file.replaceAll('\\', '/');
    if (!file.includes(P7_FOLDER) || test.outcome !== 'skipped') continue;
    problems.push(
      `p7 skip guard: ${file.slice(file.indexOf('e2e/p7/'))} "${test.title}" was skipped. A P7 browser test may not skip: make its records with p7Api, or add a need row to .github/qa/export-ids.sh and its rows to .github/qa/demo-data-p7.sql.`,
    );
  }
  return problems;
}

/** Playwright reporter: fails the run when a test under e2e/p7/ was skipped. */
export default class P7SkipGuard {
  onBegin(config, suite) {
    this.suite = suite;
  }

  onEnd() {
    // A listing run (playwright test --list) loads reporters too; its tests have no results and read as skipped.
    const ran = (this.suite?.allTests() ?? []).filter((t) => t.results.length > 0);
    const tests = ran.map((t) => ({
      file: t.location.file,
      title: t.titlePath().filter(Boolean).join(' > '),
      outcome: t.outcome(),
    }));
    const p7 = tests.filter((t) => t.file.replaceAll('\\', '/').includes(P7_FOLDER)).length;
    const problems = p7SkipProblems(tests);
    // The problem text names a file and a test title. A QA run records its log as evidence, so withhold it there but
    // keep the numeric summary and the failed status: the count alone shows a skip happened.
    if (process.env.BOS_E2E_RECORD !== '1') {
      for (const problem of problems) console.error(problem);
    }
    console.log(`p7 skip guard: ${p7} P7 tests, ${problems.length} skipped`);
    if (problems.length > 0) return { status: 'failed' };
    return undefined;
  }

  printsToStdio() {
    return false;
  }
}
