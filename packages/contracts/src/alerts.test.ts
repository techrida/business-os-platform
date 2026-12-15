// The operator alert rule list (X-G04). Later units append their own rule keys; the first eight must stay.
import { describe, expect, it } from 'vitest';

import { ALERT_RULE_LABELS, ALERT_RULES, UpdateAlertSettingsBodySchema } from './alerts.js';
import { SETTING_DEFAULTS, SETTINGS } from './settings.js';

describe('ALERT_RULES', () => {
  it('lists the first eight alert rules, each once', () => {
    expect(ALERT_RULES).toEqual(
      expect.arrayContaining([
        'queue.backlog',
        'queue.failed',
        'worker.heartbeat',
        'outbox.dead',
        'outbox.oldest',
        'backup.stale',
        'database.growth',
        'storage.growth',
      ]),
    );
    expect(new Set(ALERT_RULES).size).toBe(ALERT_RULES.length);
    for (const rule of ALERT_RULES) expect(rule).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });

  it('lists restore_drill.failed once', () => {
    expect(ALERT_RULES.filter((r) => r === 'restore_drill.failed')).toHaveLength(1);
  });

  it('holds the errors.rate rule once', () => {
    expect(ALERT_RULES.filter((r) => r === 'errors.rate')).toHaveLength(1);
  });
});

describe('Alert settings contract (X-G05)', () => {
  it('labels every alert rule once, in plain words', () => {
    expect(Object.keys(ALERT_RULE_LABELS).sort()).toEqual([...ALERT_RULES].sort());
    for (const label of Object.values(ALERT_RULE_LABELS)) {
      expect(label.length).toBeGreaterThan(0);
      expect(label.length).toBeLessThanOrEqual(80);
      expect(label.endsWith('.')).toBe(false);
    }
  });

  it.each([
    [{}],
    [{ webhookUrl: null }],
    [{ webhookUrl: 'https://discord.com/api/webhooks/1/a' }],
    [{ botName: ' Ops ' }],
    [{ mutedRules: ['queue.backlog'] }],
    [{ botAvatarUrl: '' }],
    [{ botAvatarUrl: 'https://cdn.example/bot.png' }],
  ])('the settings body accepts the three fields and refuses anything else: accepts %j', (body) => {
    expect(UpdateAlertSettingsBodySchema.safeParse(body).success).toBe(true);
  });

  it('the settings body accepts the three fields and refuses anything else: trims the bot name', () => {
    expect(UpdateAlertSettingsBodySchema.parse({ botName: ' Ops ' }).botName).toBe('Ops');
  });

  it.each([
    [{ botAvatarUrl: 'x'.repeat(1001) }],
    [{ botName: '' }],
    [{ botName: 'x'.repeat(81) }],
    [{ mutedRules: ['no.such'] }],
    [{ webhookURL: 'https://x' }],
    [{ webhookUrl: 5 }],
  ])('the settings body accepts the three fields and refuses anything else: refuses %j', (body) => {
    expect(UpdateAlertSettingsBodySchema.safeParse(body).success).toBe(false);
  });

  it('the bot picture setting defaults to the logo and is tenant-wide in shape', () => {
    expect(SETTING_DEFAULTS['alerts.bot_avatar_url']).toBe('');
    expect(SETTINGS['alerts.bot_avatar_url'].safeParse('x'.repeat(2000)).success).toBe(true);
    expect(SETTINGS['alerts.bot_avatar_url'].safeParse('x'.repeat(2001)).success).toBe(false);
  });
});
