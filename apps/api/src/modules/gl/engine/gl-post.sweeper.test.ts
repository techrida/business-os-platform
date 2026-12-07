// The poster's queue wiring (P7 unit F06): the sweep is registered every 60 seconds, and a job nobody handles fails.
import type { Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { fakeTenantRunner } from '../../../platform/db/test/fake-tenant-runner';
import { GlPostScheduler, GlPostSweeper } from './gl-post.sweeper';

describe('the sweep is scheduled every minute', () => {
  it('the scheduler registers gl.post.sweep every 60 seconds; unknown jobs fail', async () => {
    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    await new GlPostScheduler({ upsertJobScheduler } as unknown as Queue).onApplicationBootstrap();
    expect(upsertJobScheduler).toHaveBeenCalledTimes(1);
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'gl.post.sweep',
      { every: 60000 },
      expect.objectContaining({ name: 'gl.post.sweep' }),
    );

    const postOne = vi.fn();
    const sweeper = new GlPostSweeper(fakeTenantRunner().runner, { postOne } as never);
    await expect(sweeper.process({ name: 'x' } as never)).rejects.toThrow('Unknown gl post job');
    expect(postOne).not.toHaveBeenCalled();
  });
});
