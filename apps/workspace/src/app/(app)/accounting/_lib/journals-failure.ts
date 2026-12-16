import { ApiError } from '@/lib/api';

export function journalsFailure(error: unknown, mode: 'load' | 'save' = 'load') {
  if (error instanceof ApiError)
    return {
      status: error.status,
      message:
        error.message ||
        (mode === 'load' ? 'Journals could not be loaded.' : 'The journal could not be reposted.'),
    };
  return {
    status: 500,
    message:
      mode === 'load' ? 'Journals could not be loaded.' : 'The journal could not be reposted.',
  };
}
