// @vitest-environment jsdom
import { CLOSURE_CHECKLIST_ITEMS, type ProjectDto } from '@bos/contracts';
import { mountForm, click } from '@/test/form-interactions';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProjectClosure } from './project-closure';

let view: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await view?.unmount();
});
const completeButton = () =>
  [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Complete Project',
  )!;

function project(passed: number, waived = false, status: ProjectDto['status'] = 'uat'): ProjectDto {
  return {
    id: 'project-1',
    status,
    version: 1,
    closure: CLOSURE_CHECKLIST_ITEMS.map((item, index) => ({
      item,
      state: index >= passed ? 'open' : waived && item === 'uat_signed_off' ? 'waived' : 'done',
      waiverApprovalRequestId: waived && item === 'uat_signed_off' ? 'approval-1' : null,
      note: null,
      completedAt: null,
      completedByUserId: null,
    })),
  } as ProjectDto;
}

describe('Project closure', () => {
  it('blocks completion and explains missing checklist items', async () => {
    view = await mountForm(<ProjectClosure project={project(4)} canClose isAssignedPm />);
    const button = completeButton();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await click(button);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Complete all 5 closure checklist items before marking the project Completed.',
    );
  });

  it.each([false, true])(
    'enables completion with all five verified (waiver: %s)',
    async (waived) => {
      view = await mountForm(<ProjectClosure project={project(5, waived)} canClose isAssignedPm />);
      const button = completeButton();
      expect(button.getAttribute('aria-disabled')).not.toBe('true');
      expect(button.disabled).toBe(false);
      if (waived) expect(view.container.textContent).toContain('Waiver approval: approval-1');
    },
  );

  it('blocks completion outside UAT', async () => {
    view = await mountForm(
      <ProjectClosure project={project(5, false, 'active')} canClose isAssignedPm />,
    );
    const button = completeButton();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await click(button);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Project must be in UAT before it can be completed.',
    );
  });

  it.each([
    [false, true, 0],
    [true, true, 5],
    [true, false, 0],
  ] as const)(
    'restricts verification (assigned: %s, permitted: %s)',
    async (isAssignedPm, canClose, count) => {
      view = await mountForm(
        <ProjectClosure project={project(0)} canClose={canClose} isAssignedPm={isAssignedPm} />,
      );
      expect(view.container.querySelectorAll('button[aria-label^="Mark done:"]')).toHaveLength(
        count,
      );
      if (!isAssignedPm)
        expect(view.container.textContent).toContain(
          'Only the assigned Project Manager can verify closure items.',
        );
    },
  );
});
