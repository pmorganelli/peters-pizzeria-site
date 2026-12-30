import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnv } from '../../tests/helpers/env.js';

// The storage logic runs against the in-memory fallback everywhere else. This
// covers the one thing only a configured client can show: parallel reads leave
// as a single HTTP request.
describe('shared Redis client', () => {
  beforeEach(() => {
    resetEnv();
    vi.resetModules();
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'token';
  });
  afterEach(() => { vi.unstubAllGlobals(); resetEnv(); });

  it('looks up several photos in one request, not one each', async () => {
    const fetchSpy = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      const results = Array.isArray(body[0]) ? body.map(() => ({ result: null })) : { result: null };
      return new Response(JSON.stringify(results), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { getSlice } = await import('./slices.js');

    expect(await Promise.all(['a', 'b', 'c'].map((id) => getSlice(id)))).toEqual([null, null, null]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('reads a long list of keys in one request and keeps their order', async () => {
    const fetchSpy = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      const answer = ([, ...keys]) => ({ result: keys });
      return new Response(JSON.stringify(Array.isArray(body[0]) ? body.map(answer) : answer(body)), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { mgetAll } = await import('./redis.js');
    const keys = Array.from({ length: 250 }, (_, i) => `k${i}`);

    expect(await mgetAll(keys)).toEqual(keys);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
