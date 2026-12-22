# Docs media capture harness

Playwright + ffmpeg harness for `/docs` screenshots and workflow clips. It follows the methodology in `docs/_user-docs-prep/methodology/`:

- Clean `@2x` `.webp` crops with percentage-coordinate `AnnotationBox[]` (rings/badges stay vector overlays).
- Silent clips: VP9 `.webm` (<= 700 KB) + H.264 `.mp4` (<= 1.2 MB) + `.webp` poster (<= 60 KB).
- Amber `#d97706` cursor with smooth Bezier travel, 350 ms hover pause, 250 ms click dwell, 1200 ms end hold.
- Media written to `apps/docs/.data/media/<slug>/` and served at `/api/docs-media/<slug>/...`.

## Prerequisites

- Running compiled devtools stack (never `next dev`):
  - Workspace: `http://127.0.0.1:3000` (or `https://app.localhost`)
  - Portal: `http://127.0.0.1:3002`
- Seeded personas at `.dev/personas.json` (`pnpm seed`), including TOTP secrets.
- `ffmpeg` and `ffprobe` on `PATH`.
- Playwright from the workspace install (`apps/workspace/node_modules`).

## Wave A — hero journeys and portals

```powershell
node apps/docs/scripts/capture/wave-a-hero.mjs
node apps/docs/scripts/capture/wave-a-hero.mjs --only workspace/crm/leads/create-a-lead
node apps/docs/scripts/capture/wave-a-hero.mjs --only workspace/crm/quotations,portal/vendor/rfq-and-bids
node apps/docs/scripts/capture/wave-a-hero.mjs --base-url http://127.0.0.1:3000 --portal-url http://127.0.0.1:3002
```

Flags:

| Flag                   | Default                 | Purpose                                                        |
| ---------------------- | ----------------------- | -------------------------------------------------------------- |
| `--only <slug[,slug]>` | all Wave A slugs        | Run one or more specific docs (full slug or trailing segment). |
| `--base-url <url>`     | `http://127.0.0.1:3000` | Workspace origin.                                              |
| `--portal-url <url>`   | `http://127.0.0.1:3002` | Portal origin.                                                 |
| `--out-dir <dir>`      | `apps/docs/.data/media` | Override media output directory.                               |
| `--headed`             | off                     | Watch the browser while capturing.                             |

Wave A slugs:

- `workspace/crm/leads/create-a-lead`
- `workspace/crm/quotations`
- `workspace/sales/sales-orders`
- `workspace/sales/invoices`
- `workspace/purchasing/po-approval`
- `portal/customer/quotes-and-approvals`
- `portal/vendor/rfq-and-bids`

Each run saves its media, then patches `apps/docs/content/<slug>.json` in place (`demo`, `steps[].shot`, `anatomyShot`, `frontmatter.mediaStatus`) while preserving all other fields.

## Parallel lanes (A / B / C)

Lanes are independent scripts that import the same `capture-lib.mjs`:

- **Lane A** — `wave-a-hero.mjs` (personas: `sales`, `accountant`, `management`, `customer_admin`, `vendor`).
- **Lane B / C** — add `wave-b-*.mjs` / `wave-c-*.mjs` using `captureAnnotatedShot`, `encodeClip`, and `attachMediaToDoc` from `./capture-lib.mjs`.

Run lanes concurrently only when their slug sets are disjoint. Each lane:

- keeps its own browser (`launchBrowser()`), and its own Playwright video context per slug;
- caches signed-in storage state for 15 minutes under `.dev/media-auth/`;
- shares the TOTP window claim directory `.dev/totp-windows/` so two lanes signing in as the same persona will not submit the same one-time code.

Prefer distinct personas per lane to stay well under the dev stack's login rate limit (20 `/auth/login` per minute per IP).

## Library API (`capture-lib.mjs`)

```js
import {
  launchBrowser,
  loginDevAccount,
  injectAmberCursor,
  moveCursorAndClick,
  captureAnnotatedShot,
  encodeClip,
  attachMediaToDoc,
} from './capture-lib.mjs';
```

- `loginDevAccount(page, baseUrl, role)` — signs in through ZITADEL using `.dev/personas.json` (password + TOTP).
- `injectAmberCursor(page)` — installs the capture-only amber pointer; call before navigation in a recording context.
- `moveCursorAndClick(page, locator)` — Bezier move + 350 ms hover + 250 ms click dwell. Also exports `moveCursorTo`.
- `captureAnnotatedShot(page, { outDir, slug, stepId, targets, spotlightScrim, alt, caption })` — measures live `boundingBox()`, auto-crops to the viewport, encodes `.webp`, returns a schema-valid `ShotSpec`. Pass `fullViewport: true` for full-frame anatomy shots.
- `encodeClip({ rawWebmPath, outDir, slug, trimStartSec, durationSec, chapters, caption })` — transcodes to VP9/MP4/poster with budget retries and returns a `WorkflowDemoSpec`.
- `attachMediaToDoc(slug, { demo, stepShots, anatomyShot, mediaStatus })` — patches `apps/docs/content/<slug>.json` atomically, preserving existing fields.

## Verification

```powershell
node --check apps/docs/scripts/capture/capture-lib.mjs
node --check apps/docs/scripts/capture/wave-a-hero.mjs
node apps/docs/scripts/validate-docs.mjs
```
