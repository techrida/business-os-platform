export interface ReviewFormState {
  errors: Record<string, string>;
  error?: string;
  saved?: string;
  count: number;
}
export const initialReviewFormState: ReviewFormState = { errors: {}, count: 0 };
