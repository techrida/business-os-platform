# Third-party notices

Business OS is licensed under the GNU Affero General Public License v3.0 only (see `LICENSE`). These parts carry their own licenses.

- **ZITADEL Login V2**, MIT License, Copyright (c) 2023 ZITADEL. `infra/login` builds ZITADEL Login V2 with Business OS patches and styles; the license text is `infra/login/LICENSE`.
- **Noto Sans and Noto Sans Devanagari** (unmodified `.woff` subsets from `@fontsource`), SIL Open Font License 1.1. Files and license text: `apps/workspace/assets/fonts/` (`LICENSE-OFL.txt`).
- **Plane Community Edition v1.5.1** (commit `cefbcbc`, https://github.com/makeplane/plane), GNU AGPL v3.0 only, Copyright (c) 2023-present Plane Software, Inc. and contributors (Makeplane). `packages/pm-core` contains modified ports of Plane source. Each ported file keeps Plane's copyright header and states its Plane source paths and what Business OS changed (December 2026). Ported areas:
  - `packages/types/src` (`view-props.ts`, `state.ts`, `issues.ts`, `issues/issue.ts`, `layout/gantt.ts`, `rich-filters/**`, `utils.ts`): view, filter, state, priority and Gantt types, in `packages/pm-core/src/types`.
  - `packages/constants/src` (`issue/*`, `rich-filters/**`, `state.ts`, `gantt-chart.ts`, `views.ts`, `filter.ts`, `calendar.ts`, `spreadsheet.ts`): layout, state, priority, operator and calendar constants, in `packages/pm-core/src/constants`.
  - `packages/utils/src/rich-filters/**` and the work-item filter adapter in `packages/shared-state/src/store/work-item-filters/adapter.ts`: filter expression factories, guards, validators, traversal, manipulation, transformation, comparison and the external filter format, in `packages/pm-core/src/rich-filters`.
  - `apps/web/components/issues/issue-layouts/utils.tsx` (`handleSortOrder`): fractional `sort_order` placement, in `packages/pm-core/src/ordering`.
  - `apps/web/components/gantt-chart/views/` (`helpers.ts`, `week-view.ts`, `month-view.ts`, `quarter-view.ts`, `index.ts`), `apps/web/components/gantt-chart/helpers/` (block snapping from `blockResizables/use-gantt-resizable.ts`, add-block dates from `add-block.tsx`), `apps/web/components/gantt-chart/data/index.ts` and `apps/web/components/gantt-chart/constants.ts`: Gantt timeline and block geometry, in `packages/pm-core/src/gantt` and `packages/pm-core/src/constants/gantt.ts`.

npm dependencies keep their own licenses; they are installed from the registry and not vendored in this repository.
