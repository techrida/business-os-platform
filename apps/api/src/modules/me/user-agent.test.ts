import { describe, expect, it } from 'vitest';

import { describeUserAgent } from './user-agent.js';

describe('describeUserAgent', () => {
  it.each([
    {
      name: 'Chrome on Windows',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      browser: 'Chrome 131',
      system: 'Windows',
    },
    {
      name: 'Edge on Windows',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      browser: 'Edge 131',
      system: 'Windows',
    },
    {
      name: 'Safari on iPhone',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      browser: 'Safari 17',
      system: 'iOS',
    },
    {
      name: 'Firefox on Linux',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      browser: 'Firefox 133',
      system: 'Linux',
    },
    {
      name: 'Chrome on Android',
      userAgent:
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      browser: 'Chrome 131',
      system: 'Android',
    },
    {
      name: 'null user agent',
      userAgent: null,
      browser: 'Unknown browser',
      system: 'Unknown system',
    },
    {
      name: 'unknown user agent',
      userAgent: 'curl/8.0',
      browser: 'Unknown browser',
      system: 'Unknown system',
    },
  ])('names $name', ({ userAgent, browser, system }) => {
    expect(describeUserAgent(userAgent)).toEqual({ browser, system });
  });
});
