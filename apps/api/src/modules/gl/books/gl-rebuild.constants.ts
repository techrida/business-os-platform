// Queue and job names of the ledger rebuild (P7 unit F08; names/finance/keys.md section 11).
export const GL_REBUILD_QUEUE = 'gl.rebuild';
export const GL_REBUILD_RUN_JOB = 'gl.rebuild.run';
export const GL_REBUILD_RESUME_JOB = 'gl.rebuild.resume';
export const GL_REBUILD_RESUME_EVERY_MS = 300_000;
/** Events per catch-up transaction (design "chunks of 500"). */
export const GL_REBUILD_CHUNK = 500;
export const GL_REBUILD_ACTOR_JOB = 'gl-rebuild';
export const GL_REBUILD_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;
