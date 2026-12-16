import { describe, expect, it } from 'vitest';
import { isSameOriginRequest } from './config';
import { SIGNED_OUT_BINDING, bindingMatches, formBinding } from './form-binding';

const a = { session_id: '11111111-1111-4111-8111-111111111111' };
const b = { session_id: '22222222-2222-4222-8222-222222222222' };

describe('formBinding', () => {
  it('differs by session and by purpose, and is stable for one session', () => {
    expect(formBinding(a, 'sign-out')).toBe(formBinding({ ...a }, 'sign-out'));
    expect(formBinding(a, 'sign-out')).not.toBe(formBinding(b, 'sign-out'));
    expect(formBinding(a, 'sign-out')).not.toBe(formBinding(a, 'update-password'));
    expect(formBinding(a, 'sign-out')).not.toContain(a.session_id);
  });
  it('has a fixed signed-out value and no value for a session without an id', () => {
    expect(formBinding(null, 'confirm-link')).toBe(SIGNED_OUT_BINDING);
    expect(formBinding({}, 'confirm-link')).toBeNull();
    expect(formBinding({ session_id: '' }, 'confirm-link')).toBeNull();
  });
});

describe('sign-in purpose', () => {
  it('is distinct from every other purpose and binds both rendering contexts', () => {
    const signIn = formBinding(a, 'sign-in');
    for (const other of ['sign-out', 'update-password', 'confirm-link'] as const)
      expect(signIn).not.toBe(formBinding(a, other));
    expect(bindingMatches(signIn, a, 'sign-in')).toBe(true);
    // Rendered signed in as A: refused once B (or nobody) is signed in.
    expect(bindingMatches(signIn, b, 'sign-in')).toBe(false);
    expect(bindingMatches(signIn, null, 'sign-in')).toBe(false);
    // Rendered signed out: refused once anyone has signed in.
    expect(bindingMatches(formBinding(null, 'sign-in'), a, 'sign-in')).toBe(false);
    // A form from another purpose is never accepted for sign-in.
    expect(bindingMatches(formBinding(a, 'confirm-link'), a, 'sign-in')).toBe(false);
  });
});

describe('bindingMatches', () => {
  it('accepts only the binding of the session present now', () => {
    expect(bindingMatches(formBinding(a, 'sign-out'), a, 'sign-out')).toBe(true);
    expect(bindingMatches(formBinding(a, 'sign-out'), b, 'sign-out')).toBe(false);
    expect(bindingMatches(formBinding(a, 'sign-out'), null, 'sign-out')).toBe(false);
    expect(bindingMatches(formBinding(a, 'update-password'), a, 'sign-out')).toBe(false);
  });
  it('a signed-out form is refused once someone has signed in, and vice versa', () => {
    expect(bindingMatches(SIGNED_OUT_BINDING, null, 'confirm-link')).toBe(true);
    expect(bindingMatches(SIGNED_OUT_BINDING, a, 'confirm-link')).toBe(false);
    expect(bindingMatches(formBinding(a, 'confirm-link'), null, 'confirm-link')).toBe(false);
  });
  it('refuses missing, malformed and id-less values', () => {
    expect(bindingMatches(null, a, 'sign-out')).toBe(false);
    expect(bindingMatches('', a, 'sign-out')).toBe(false);
    expect(bindingMatches(a.session_id, a, 'sign-out')).toBe(false);
    expect(bindingMatches(SIGNED_OUT_BINDING, {}, 'sign-out')).toBe(false);
    expect(bindingMatches(null, {}, 'sign-out')).toBe(false);
  });
});

describe('isSameOriginRequest', () => {
  it('requires an Origin exactly equal to the configured origin', () => {
    const app = 'https://app.example.test';
    expect(isSameOriginRequest(app, 'anything', app)).toBe(true);
    expect(isSameOriginRequest(null, 'anything', app)).toBe(false);
    expect(isSameOriginRequest('', 'anything', app)).toBe(false);
    expect(isSameOriginRequest('null', 'anything', app)).toBe(false);
    expect(isSameOriginRequest('https://evil.test', 'app.example.test', app)).toBe(false);
    expect(isSameOriginRequest(`${app}/`, 'anything', app)).toBe(false);
    expect(isSameOriginRequest('http://app.example.test', 'anything', app)).toBe(false);
    expect(isSameOriginRequest('https://app.example.test:444', 'anything', app)).toBe(false);
  });
  it('locally, matches only the loopback Host the request came to', () => {
    expect(isSameOriginRequest('http://127.0.0.1:3000', '127.0.0.1:3000', '')).toBe(true);
    expect(isSameOriginRequest('http://localhost:3000', '127.0.0.1:3000', '')).toBe(false);
    expect(isSameOriginRequest('http://evil.test', 'evil.test', '')).toBe(false);
    expect(isSameOriginRequest(null, '127.0.0.1:3000', '')).toBe(false);
  });
});
