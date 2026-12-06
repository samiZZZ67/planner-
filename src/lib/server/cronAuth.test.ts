import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthorizedCronRequest } from './cronAuth';

describe('internal cron authentication', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('accepts either Bearer authorization or X-Cron-Secret using a timing-safe comparison', () => {
    vi.stubEnv('CRON_SECRET', 'a-long-test-cron-secret-value');

    expect(isAuthorizedCronRequest(new Request('https://planner.example/api/internal/cron/tick', {
      method: 'POST',
      headers: { authorization: 'Bearer a-long-test-cron-secret-value' },
    }))).toBe(true);

    expect(isAuthorizedCronRequest(new Request('https://planner.example/api/internal/cron/tick', {
      method: 'POST',
      headers: { 'x-cron-secret': 'a-long-test-cron-secret-value' },
    }))).toBe(true);

    expect(isAuthorizedCronRequest(new Request('https://planner.example/api/internal/cron/tick', {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong-secret',
        'x-cron-secret': 'a-long-test-cron-secret-value',
      },
    }))).toBe(true);
  });

  it('fails closed when no secret is configured or provided', () => {
    vi.stubEnv('CRON_SECRET', '');
    expect(isAuthorizedCronRequest(new Request('https://planner.example/api/internal/cron/tick', { method: 'POST' }))).toBe(false);

    vi.stubEnv('CRON_SECRET', 'configured-secret');
    expect(isAuthorizedCronRequest(new Request('https://planner.example/api/internal/cron/tick', { method: 'POST' }))).toBe(false);
  });
});
