import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeGetRequest } from '@/__tests__/helpers/request';

vi.mock('@/lib/steem/client', () => ({
  getUserTags: vi.fn(),
}));

vi.mock('@/lib/cache/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/cache/rate-limit')>();
  return {
    ...actual,
    checkRateLimit: vi.fn(async () => ({ allowed: true })),
  };
});

import { GET, TOS_ACCEPTED_TAG } from '@/app/api/isTosAccepted/route';
import { getUserTags } from '@/lib/steem/client';
import { RATE_LIMITS, checkRateLimit } from '@/lib/cache/rate-limit';

const getUserTagsMock = vi.mocked(getUserTags);
const checkRateLimitMock = vi.mocked(checkRateLimit);

describe('GET /api/isTosAccepted', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkRateLimitMock.mockResolvedValue({ allowed: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('is rate limited with its own bucket', async () => {
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 42,
    });

    const res = await GET(makeGetRequest('/api/isTosAccepted', { account: 'alice' }));
    expect(res.status).toBe(429);
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      expect.anything(),
      RATE_LIMITS.tosStatus
    );
    expect(getUserTagsMock).not.toHaveBeenCalled();
  });

  it('returns 400 without an account', async () => {
    const res = await GET(makeGetRequest('/api/isTosAccepted'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Account is required' });
    expect(getUserTagsMock).not.toHaveBeenCalled();
  });

  it('returns 400 for a name that is not a Steem account', async () => {
    const res = await GET(
      makeGetRequest('/api/isTosAccepted', { account: 'not a name!' })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid account' });
    expect(getUserTagsMock).not.toHaveBeenCalled();
  });

  it('normalizes the account before asking Conveyor', async () => {
    getUserTagsMock.mockResolvedValue([]);
    await GET(makeGetRequest('/api/isTosAccepted', { account: ' @Alice ' }));
    expect(getUserTagsMock).toHaveBeenCalledWith('alice');
  });

  it('reports acceptance when the terms tag is assigned', async () => {
    getUserTagsMock.mockResolvedValue(['other', TOS_ACCEPTED_TAG]);
    const res = await GET(makeGetRequest('/api/isTosAccepted', { account: 'alice' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: true });
  });

  it('reports no acceptance when the terms tag is missing', async () => {
    getUserTagsMock.mockResolvedValue(['other']);
    const res = await GET(makeGetRequest('/api/isTosAccepted', { account: 'alice' }));
    expect(await res.json()).toEqual({ accepted: false });
  });

  it('is never cached: the status flips when the user accepts', async () => {
    getUserTagsMock.mockResolvedValue([]);
    const res = await GET(makeGetRequest('/api/isTosAccepted', { account: 'alice' }));
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers a Conveyor failure with 503 and a generic message', async () => {
    getUserTagsMock.mockRejectedValue(new Error('upstream detail'));
    const res = await GET(makeGetRequest('/api/isTosAccepted', { account: 'alice' }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ error: 'Failed to fetch terms-of-service status' });
    // An error body must never read as a verdict.
    expect(body).not.toHaveProperty('accepted');
  });
});
