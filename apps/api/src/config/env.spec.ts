import { loadEnv } from './env';

describe('loadEnv', () => {
  it('fails listing variable names only, never values', () => {
    const secret = 'postgresql://u:SUPER-SECRET@h/db';
    expect(() => loadEnv({ DATABASE_URL: secret, APP_BASE_URL: 'not a url' })).toThrow(/APP_BASE_URL/);
    try {
      loadEnv({ DATABASE_URL: secret, APP_BASE_URL: 'not a url' });
    } catch (e) {
      expect((e as Error).message).not.toContain('SUPER-SECRET');
    }
  });

  it('applies defaults', () => {
    const env = loadEnv({ DATABASE_URL: 'postgresql://x', APP_BASE_URL: 'http://localhost:3000' });
    expect(env.API_PORT).toBe(3001);
    expect(env.LOGIN_RATE_LIMIT_PER_MINUTE).toBe(20);
  });
});
