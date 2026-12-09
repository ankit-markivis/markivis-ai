import { RateLimiter } from './rate-limit';

describe('RateLimiter', () => {
  it('allows up to the limit per key within the window, then recovers', () => {
    const rl = new RateLimiter(2, 1000);
    expect(rl.allow('a', 0)).toBe(true);
    expect(rl.allow('a', 10)).toBe(true);
    expect(rl.allow('a', 20)).toBe(false);
    expect(rl.allow('b', 20)).toBe(true); // keys are independent
    expect(rl.allow('a', 1001)).toBe(true); // first hit left the window
  });
});
