/** An error the BFF raised for a failed API call; safe to import from client components. */
export class ApiError extends Error {
  readonly status: number;
  readonly body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (body !== undefined) this.body = body;
  }
}
