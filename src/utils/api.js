// Tiny fetch wrapper: JSON in/out, throws Error with .status on non-2xx.
// credentials: 'same-origin' so the HttpOnly admin cookie rides along on admin calls.
//
// Every request gives up after `timeoutMs`. fetch() has no timeout of its own,
// and on bad wifi a request can hang for minutes — the admin board sends
// hand-overs one at a time and pauses its poll while any are pending, so a
// single hung request froze the whole board. A caller passing its own `signal`
// takes over cancellation entirely.
export const DEFAULT_TIMEOUT_MS = 20_000;

const unreachable = (cause) =>
  new Error('Could not reach the server — check your connection and try again.', { cause });

export async function api(path, { method = 'GET', body, headers = {}, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
      // Optional call: Safari before 16 has no AbortSignal.timeout, and no
      // timeout there beats no request.
      signal: signal ?? AbortSignal.timeout?.(timeoutMs),
    });
  } catch (err) {
    // No response at all. Pages show `message` to the user as-is, and the
    // browser's own wording ("Failed to fetch", "Load failed") explains
    // nothing. No `.status`, so callers still see it as a blip, not a refusal.
    if (signal?.aborted) throw err;
    throw unreachable(err);
  }
  // Status first, body second. Both branches still parse — a non-2xx body
  // carries the server's `error` string, which is what the order page and the
  // admin board surface to the user — but checking `res.ok` before consuming
  // makes the failure path explicit rather than something that falls out of a
  // truthiness check further down.
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || `Request failed (${res.status})`), { status: res.status });
  }
  return res.json().catch((err) => {
    // An empty or non-JSON body reads as {}. Timing out halfway through one
    // does not: that's a failure, and {} would look like a success.
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw unreachable(err);
    return {};
  });
}
