import { describe, expect, it } from 'vitest';
import { landedOnSignIn, stateFor, type SavedLogin } from '../src/auth.ts';

describe('landing on the sign-in page', () => {
  it.each([
    ['/account', 'http://h/sign-in?next=/account', '', true],
    ['/account', 'http://h/login', '', true],
    ['/settings', 'http://h/auth/sign-in', '', true],
    ['/account', 'http://h/account', '', false],
    ['/login', 'http://h/login', '', false],
    ['/settings', 'http://h/', '', false],
    ['/blog/login-tips', 'http://h/blog/login-tips', '', false],
    ['/a', 'http://h/welcome?next=/a', '/welcome', true],
    ['/a', 'http://h/sign-in', '/welcome', false],
    ['/welcome/terms', 'http://h/welcome', '/welcome', false],
    // An app that sends signed-out visitors to its home page.
    ['/account', 'http://h/', '/', true],
    ['/', 'http://h/', '/', false],
    // Whole path segments only: /auth is not /authors.
    ['/authors/x', 'http://h/authors', '/auth', false],
    ['/a', 'http://h/auth/step-2', '/auth', true],
  ])('%s landing on %s (sign-in path %j): %s', (requested, landed, loginPath, yes) => {
    expect(landedOnSignIn(requested, landed, loginPath)).toBe(yes);
  });
});

describe('pointing a saved login at a copy', () => {
  const saved: SavedLogin = {
    loginPath: '/sign-in',
    savedAt: '2026-11-30T00:00:00Z',
    state: {
      cookies: [
        { name: 's', value: '1', domain: 'localhost', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' },
        { name: 'sb', value: '2', domain: '.supabase.co', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'None' },
      ],
      origins: [
        { origin: 'http://localhost:3000', localStorage: [{ name: 'token', value: 'a' }] },
        { origin: 'http://127.0.0.1:3000', localStorage: [{ name: 'theme', value: 'dark' }] },
        { origin: 'https://auth.example.com', localStorage: [{ name: 'x', value: 'y' }] },
      ],
    },
  };

  it("moves loopback cookies and storage to the copy's server and leaves other hosts alone", () => {
    const s = stateFor(saved, 'http://127.0.0.1:54321')!;
    expect(s.cookies.map((c) => c.domain)).toEqual(['127.0.0.1', '.supabase.co']);
    expect(s.origins).toEqual([
      { origin: 'http://127.0.0.1:54321', localStorage: [{ name: 'token', value: 'a' }, { name: 'theme', value: 'dark' }] },
      { origin: 'https://auth.example.com', localStorage: [{ name: 'x', value: 'y' }] },
    ]);
  });

  it('loads nothing without a saved login', () => {
    expect(stateFor(null, 'http://127.0.0.1:1')).toBeUndefined();
  });
});
