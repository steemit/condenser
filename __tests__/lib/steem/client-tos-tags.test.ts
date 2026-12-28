// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * getUserTags signs conveyor.get_tags_for_user with the service account.
 *
 * The parameters have to be a named object: the Go implementation of
 * conveyor answers a positional array with -32602 Invalid params (the
 * legacy server sent one, so its terms-of-service check failed for everyone).
 */
vi.mock('@steemit/steem-js', () => ({
  steem: {
    api: {
      setOptions: vi.fn(),
      call: vi.fn(),
      getAccountsAsync: vi.fn(),
      signedCallAsync: vi.fn(),
    },
  },
}));

vi.mock('@/lib/cache/server-cache', () => ({
  withCache: vi.fn(),
}));

vi.mock('@/lib/cache/redis', () => ({
  getCacheGeneration: vi.fn(async () => 0),
}));

import { steem } from '@steemit/steem-js';
import { getUserTags } from '@/lib/steem/client';

const signedCallAsync = vi.mocked(steem.api.signedCallAsync);

const ORIGINAL_ENV = process.env;

describe('getUserTags', () => {
  beforeEach(() => {
    process.env = {
      ...ORIGINAL_ENV,
      CONVEYOR_USERNAME: 'conveyor',
      CONVEYOR_POSTING_WIF: '5Jmock',
    };
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('calls conveyor.get_tags_for_user with named parameters', async () => {
    signedCallAsync.mockResolvedValue(['accepted_tos_20180614']);
    await expect(getUserTags('alice')).resolves.toEqual([
      'accepted_tos_20180614',
    ]);
    expect(signedCallAsync).toHaveBeenCalledTimes(1);
    expect(signedCallAsync).toHaveBeenCalledWith(
      'conveyor.get_tags_for_user',
      { uid: 'alice' },
      'conveyor',
      '5Jmock'
    );
  });

  it('keeps only the string entries of the result', async () => {
    signedCallAsync.mockResolvedValue([
      'accepted_tos_20180614',
      42,
      null,
      'other',
    ]);
    await expect(getUserTags('alice')).resolves.toEqual([
      'accepted_tos_20180614',
      'other',
    ]);
  });

  it('throws when the result is not an array', async () => {
    signedCallAsync.mockResolvedValue({ tags: [] });
    await expect(getUserTags('alice')).rejects.toThrow(/unexpected result/);
  });

  it('propagates an RPC error', async () => {
    signedCallAsync.mockRejectedValue(new Error('Unauthorized'));
    await expect(getUserTags('alice')).rejects.toThrow('Unauthorized');
  });

  it('throws without calling conveyor when the service account is not configured', async () => {
    delete process.env.CONVEYOR_POSTING_WIF;
    await expect(getUserTags('alice')).rejects.toThrow(/not configured/);
    expect(signedCallAsync).not.toHaveBeenCalled();
  });
});
