import { describe, expect, it } from 'vitest';
import { parseSse } from './api';

describe('parseSse', () => {
  it('returns complete events and keeps a partial one for the next chunk', () => {
    const first = parseSse('data: {"type":"delta","text":"Hel"}\n\ndata: {"type":"del');
    expect(first.events).toEqual([{ type: 'delta', text: 'Hel' }]);
    const second = parseSse(first.rest + 'ta","text":"lo"}\n\n');
    expect(second).toEqual({ events: [{ type: 'delta', text: 'lo' }], rest: '' });
  });
});
