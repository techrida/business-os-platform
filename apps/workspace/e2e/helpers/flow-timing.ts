import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Locator, Request, Response } from '@playwright/test';

/** Polls with one single-shot `isVisible` per turn and the stop time of the first visible check.
 * Playwright's own waits (`expect`, `waitFor`) back off to 500 ms between checks, so a stop taken
 * when they pass reads up to 500 ms late; this loop checks again as soon as the last check returns.
 */
function watchVisible(result: Locator) {
  let stopped = false;
  const seenAt = (async () => {
    while (!stopped) {
      if (await result.isVisible().catch(() => false)) return performance.now();
      await sleep(0);
    }
    return undefined;
  })();
  return {
    seenAt,
    stop: () => {
      stopped = true;
    },
  };
}

/** Times the final click (after actionability checks) to the moment every `results` locator is
 * first seen visible. `expectResult` still asserts the outcome and decides success; return false
 * for an expected unsuccessful attempt that the spec will retry; thrown assertions stay thrown.
 * Only same-origin requests started and answered during that window contribute correlation IDs.
 */
export async function timeAction<T extends void | boolean>(
  name: string,
  button: Locator,
  results: Locator | readonly Locator[],
  expectResult: () => Promise<T>,
): Promise<T> {
  const targets = ([] as Locator[]).concat(results);
  await button.click({ trial: true });
  for (const target of targets) {
    if (await target.isVisible())
      throw new Error(
        `${name}: the result ${target.toString()} is already visible before the click`,
      );
  }
  const page = button.page();
  const origin = new URL(page.url()).origin;
  const requests = new Set<Request>();
  const requestIds = new Set<string>();
  const onRequest = (request: Request) => {
    if (new URL(request.url()).origin === origin) requests.add(request);
  };
  const onResponse = (response: Response) => {
    if (!requests.has(response.request())) return;
    const id = response.headers()['x-request-id'];
    if (id && /^[A-Za-z0-9-]{8,64}$/.test(id)) requestIds.add(id);
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  let ok = false;
  let shownAt: number | undefined;
  const start = performance.now();
  const watches = targets.map(watchVisible);
  try {
    await button.click();
    const result = await expectResult();
    if (result !== false) {
      // The assertions passed, so each watch sees its locator on its next check. One that still
      // has not is watching something the assertions did not wait for.
      const grace = new AbortController();
      const seen = await Promise.race([
        Promise.all(watches.map((watch) => watch.seenAt)),
        sleep(5_000, undefined, { signal: grace.signal }).catch(() => undefined),
      ]);
      grace.abort();
      if (seen === undefined || seen.includes(undefined))
        throw new Error(
          `${name}: a result locator was never seen visible after the assertions passed`,
        );
      shownAt = Math.max(...(seen as number[]));
      ok = true;
    }
    return result;
  } finally {
    const end = performance.now();
    for (const watch of watches) watch.stop();
    await Promise.all(watches.map((watch) => watch.seenAt));
    page.off('request', onRequest);
    page.off('response', onResponse);
    const pageMs = (shownAt ?? end) - start;
    const file =
      process.env.BOS_QA_FLOW_TIMINGS_FILE ??
      path.resolve(__dirname, '../../../../.dev/qa-flow-timings.jsonl');
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ name, pageMs, ok, requestIds: [...requestIds] })}\n`);
  }
}
