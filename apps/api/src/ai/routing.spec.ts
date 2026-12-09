import { LONG_MESSAGE_CHARS, SHORT_MESSAGE_CHARS, pickByTier, wantedTier } from './routing';

const m = (id: string, tier: 'LIGHT' | 'STANDARD' | 'ADVANCED') => ({ id, tier });
const all = [m('std', 'STANDARD'), m('fast', 'LIGHT'), m('big', 'ADVANCED')]; // default-first, as the service orders them

describe('wantedTier', () => {
  it('short questions without documents want LIGHT', () => expect(wantedTier({ chars: 20, sources: 0 })).toEqual({ tier: 'LIGHT', reason: 'short' }));
  it('the short limit is inclusive and documents lift it to STANDARD', () => {
    expect(wantedTier({ chars: SHORT_MESSAGE_CHARS, sources: 0 }).tier).toBe('LIGHT');
    expect(wantedTier({ chars: SHORT_MESSAGE_CHARS + 1, sources: 0 }).tier).toBe('STANDARD');
    expect(wantedTier({ chars: 20, sources: 3 }).tier).toBe('STANDARD');
  });
  it('very long messages want ADVANCED, even with no documents', () => {
    expect(wantedTier({ chars: LONG_MESSAGE_CHARS, sources: 0 }).tier).toBe('STANDARD');
    expect(wantedTier({ chars: LONG_MESSAGE_CHARS + 1, sources: 0 })).toEqual({ tier: 'ADVANCED', reason: 'long' });
  });
});

describe('pickByTier', () => {
  it('uses the model of the wanted tier and says why', () => {
    expect(pickByTier(all, { chars: 10, sources: 0 })).toEqual({ model: all[1], reason: 'short' });
    expect(pickByTier(all, { chars: 5000, sources: 0 })).toEqual({ model: all[2], reason: 'long' });
  });
  it('STANDARD requests take the default without a special reason', () => {
    expect(pickByTier(all, { chars: 500, sources: 0 })).toEqual({ model: all[0], reason: 'default' });
  });
  it('with no tiers set, every request gets the first (default) model: nothing changes for existing setups', () => {
    const plain = [m('a', 'STANDARD'), m('b', 'STANDARD')];
    for (const chars of [5, 500, 5000]) expect(pickByTier(plain, { chars, sources: 0 })).toEqual({ model: plain[0], reason: 'default' });
  });
  it('falls back to STANDARD, then to the first model, when the wanted tier is missing', () => {
    expect(pickByTier([m('std', 'STANDARD'), m('big', 'ADVANCED')], { chars: 5, sources: 0 })).toEqual({ model: m('std', 'STANDARD'), reason: 'default' });
    expect(pickByTier([m('big', 'ADVANCED')], { chars: 5, sources: 0 })).toEqual({ model: m('big', 'ADVANCED'), reason: 'default' });
  });
  it('returns null when nothing is usable', () => expect(pickByTier([], { chars: 5, sources: 0 })).toBeNull());
});
