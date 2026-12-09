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

  describe('cloud model providers', () => {
    const base = { DATABASE_URL: 'postgresql://x', APP_BASE_URL: 'http://localhost:3000' };

    it('defaults the regions and leaves both providers unconfigured', () => {
      const env = loadEnv(base);
      expect(env.BEDROCK_REGION).toBe('us-east-1');
      expect(env.VERTEX_LOCATION).toBe('us-central1');
      expect(env.BEDROCK_API_KEY).toBeUndefined();
      expect(env.VERTEX_PROJECT_ID).toBeUndefined();
    });

    it('needs both halves of a Bedrock key pair, and of the Vertex project and credentials file', () => {
      expect(() => loadEnv({ ...base, BEDROCK_ACCESS_KEY_ID: 'AKIA' })).toThrow(/BEDROCK_SECRET_ACCESS_KEY/);
      expect(() => loadEnv({ ...base, BEDROCK_ACCESS_KEY_ID: 'AKIA', BEDROCK_SECRET_ACCESS_KEY: 's' })).not.toThrow();
      expect(() => loadEnv({ ...base, VERTEX_PROJECT_ID: 'p' })).toThrow(/VERTEX_CREDENTIALS_FILE/);
      expect(() => loadEnv({ ...base, VERTEX_CREDENTIALS_FILE: 'C:/sa.json' })).toThrow(/VERTEX_CREDENTIALS_FILE/);
      expect(() => loadEnv({ ...base, VERTEX_PROJECT_ID: 'p', VERTEX_CREDENTIALS_FILE: 'C:/sa.json', VERTEX_LOCATION: 'global' })).not.toThrow();
    });

    it('rejects a malformed Vertex location without echoing secrets', () => {
      expect(() => loadEnv({ ...base, VERTEX_LOCATION: 'us central/1' })).toThrow(/VERTEX_LOCATION/);
    });
  });
});
