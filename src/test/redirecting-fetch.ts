/**
 * A fetch stub with the standard redirect semantics, for unit tests (which have no network):
 * every request to `origin` is answered with `status` pointing at `target`. With
 * `redirect: 'error'` the stub rejects, as fetch does; otherwise it "follows", recording a
 * second request with the same headers. The real fetch is checked against local servers in
 * tests/profile-rpc-redirect.spec.ts.
 */
export function redirectingFetch(status: number) {
  const requests: { url: string; headers: Headers }[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    requests.push({ url, headers: new Headers(init.headers) });
    if (init.redirect === 'error' || init.redirect === 'manual')
      throw new TypeError(`fetch failed: unexpected redirect (${status})`);
    const target = 'https://redirect-target.test/elsewhere';
    requests.push({ url: target, headers: new Headers(init.headers) });
    return new Response('[{"status":"ok","revision":4}]', {
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, requests };
}
