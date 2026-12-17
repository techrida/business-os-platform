'use server';

import { PutReviewGoalsBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  getPerformanceReview,
  acknowledgeReview,
  addReviewAddendum,
  finaliseReview,
  inviteProjectManager,
  moderateReview,
  putReviewGoals,
  releaseReview,
  saveReviewPart,
  submitReviewPart,
} from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';

import { reviewFailure } from './_lib/failure';
import type { ReviewFormState } from './_lib/state';

// Server Actions of a review page (P7 unit H25; section 9f). No action checks a grant itself: the API decides,
// and the page draws a form only when reviewActionsFor allows it.

const KINDS = ['self', 'manager', 'pm_feedback'] as const;
type WritableKind = (typeof KINDS)[number];

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

const isKind = (value: string): value is WritableKind =>
  (KINDS as readonly string[]).includes(value);

export async function reviewPartAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const kindRaw = text(form, 'kind');
  if (!isKind(kindRaw)) {
    return { ...prev, error: 'Reload the page.', count: prev.count + 1 };
  }
  const kind = kindRaw;
  const intent = text(form, 'intent') === 'submit' ? 'submit' : 'save';
  const expectedVersionRaw = text(form, 'expectedVersion');
  const expectedVersion = expectedVersionRaw === '' ? undefined : Number(expectedVersionRaw);
  const projectIdRaw = text(form, 'projectId');
  const projectId = projectIdRaw === '' ? undefined : projectIdRaw;

  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;

  try {
    const review = await getPerformanceReview(session, reviewId);

    const answers: Record<string, { rating: number | null; text: string | null }> = {};
    for (const section of review.spec.sections) {
      if (!section.answeredBy.includes(kind)) continue;
      for (const q of section.questions) {
        const value = text(form, `q.${q.id}`);
        if (q.kind === 'rating') {
          answers[q.id] =
            value === '' ? { rating: null, text: null } : { rating: Number(value), text: null };
        } else {
          answers[q.id] =
            value.trim() === '' ? { rating: null, text: null } : { rating: null, text: value };
        }
      }
    }

    let managerRating: number | null = null;
    if (kind === 'manager') {
      const raw = text(form, 'managerRating');
      if (raw === '') {
        managerRating = null;
      } else {
        const parsed = Number(raw);
        if (Number.isNaN(parsed)) {
          return { errors: { managerRating: 'Enter a number.' }, count };
        }
        managerRating = parsed;
      }
    }

    const saved = await saveReviewPart(session, reviewId, kind, {
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      ...(kind === 'pm_feedback' && projectId !== undefined ? { projectId } : {}),
      answers,
      ...(kind === 'manager' ? { managerRating } : {}),
    });

    if (intent === 'submit') {
      const part = saved.parts.find(
        (p) =>
          p.partKind === kind && (kind !== 'pm_feedback' || p.projectId === (projectId ?? null)),
      );
      if (part === undefined) {
        return { errors: {}, error: 'Could not save. Try again.', count };
      }
      await submitReviewPart(session, reviewId, kind, {
        expectedVersion: part.version,
        ...(kind === 'pm_feedback' && projectId !== undefined ? { projectId } : {}),
      });
    }
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }

  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: intent === 'submit' ? 'Submitted.' : 'Saved.', count };
}

export async function saveGoalsAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  const expectedVersion = Number(text(form, 'expectedVersion'));
  let goals: unknown;
  try {
    goals = JSON.parse(text(form, 'goals'));
  } catch {
    goals = undefined;
  }
  const parsed = PutReviewGoalsBodySchema.safeParse({ expectedVersion, goals });
  if (!parsed.success) {
    return {
      errors: {},
      error: 'Check the goals: every goal needs a title, and numbers must be numbers.',
      count,
    };
  }
  try {
    await putReviewGoals(session, reviewId, parsed.data);
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  return { errors: {}, saved: 'Goals saved.', count };
}

export async function invitePmAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const projectId = text(form, 'projectId');
  const count = prev.count + 1;
  if (projectId === '') return { errors: { projectId: 'Choose a project.' }, count };
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  try {
    await inviteProjectManager(session, reviewId, { projectId });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  return { errors: {}, saved: 'Invitation sent.', count };
}

export async function moderateAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  const raw = text(form, 'finalRating').trim();
  const finalRating = raw === '' ? null : Number(raw);
  if (finalRating !== null && Number.isNaN(finalRating))
    return { errors: { finalRating: 'Enter a number.' }, count };
  const note = text(form, 'moderationNote').trim();
  try {
    await moderateReview(session, reviewId, {
      expectedVersion: Number(text(form, 'expectedVersion')),
      finalRating,
      moderationNote: note || null,
    });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: 'Moderated.', count };
}

export async function releaseAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  try {
    await releaseReview(session, reviewId, {
      expectedVersion: Number(text(form, 'expectedVersion')),
    });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: 'Released.', count };
}

export async function acknowledgeAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  const comment = text(form, 'comment').trim();
  try {
    await acknowledgeReview(session, reviewId, {
      expectedVersion: Number(text(form, 'expectedVersion')),
      comment: comment || null,
      disagrees: form.get('disagrees') !== null,
    });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: 'Acknowledged.', count };
}

export async function finaliseAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  const reason = text(form, 'reason').trim();
  try {
    await finaliseReview(session, reviewId, {
      expectedVersion: Number(text(form, 'expectedVersion')),
      ...(reason ? { reason } : {}),
    });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: 'Finalised.', count };
}

export async function addendumAction(
  prev: ReviewFormState,
  form: FormData,
): Promise<ReviewFormState> {
  const reviewId = text(form, 'reviewId');
  const session = await requireStaffSession(`/performance/reviews/${reviewId}`);
  const count = prev.count + 1;
  const note = text(form, 'note').trim();
  if (!note) return { errors: { note: 'Write a note.' }, count };
  try {
    await addReviewAddendum(session, reviewId, { answers: {}, note });
  } catch (err) {
    return { errors: {}, error: reviewFailure(err), count };
  }
  revalidatePath(`/performance/reviews/${reviewId}`);
  revalidatePath('/performance');
  return { errors: {}, saved: 'Addendum added.', count };
}
