import type { GuidelineRuleView, GuidelineScope } from '@companyai/shared';
import { checkConflicts, classify, diff, resolve, type Layer, type SourcedRule } from './guideline-engine';

const rule = (o: Partial<GuidelineRuleView> = {}): GuidelineRuleView => ({ section: 'Brand', topic: 'brand.color.primary', value: '#0055ff', strength: 'STRICT', statement: 'Primary colour is blue', ...o });
const src = (scope: GuidelineScope, o: Partial<GuidelineRuleView> = {}, guideline: string = scope): SourcedRule => ({ ...rule(o), scope, guideline, version: 1 });
const layer = (scope: GuidelineScope, rules: GuidelineRuleView[], title: string = scope): Layer => ({ guidelineId: title, title, scope, version: 1, rules });

describe('classify', () => {
  it('ignores rules without a topic, other topics and equal values (case/space-insensitive)', () => {
    expect(classify(src('PROJECT', { topic: null, value: null }), src('GLOBAL', { topic: null, value: null }))).toBeNull();
    expect(classify(src('PROJECT'), src('GLOBAL', { topic: 'brand.font' }))).toBeNull();
    expect(classify(src('PROJECT', { value: ' #0055FF ' }), src('GLOBAL'))).toBeNull();
  });

  it('strict vs strict is blocking at any layers', () => {
    expect(classify(src('PROJECT', { value: 'red' }), src('GLOBAL'))?.severity).toBe('blocking');
    expect(classify(src('DEPARTMENT', { value: 'red' }), src('DEPARTMENT'))?.severity).toBe('blocking');
  });

  it('a weaker (or equal) preference against a strict rule is a warning; a weaker strict over a stronger preference is an override', () => {
    expect(classify(src('PROJECT', { value: 'red', strength: 'PREFERENCE' }), src('GLOBAL'))?.severity).toBe('warning');
    expect(classify(src('GLOBAL', { strength: 'PREFERENCE' }), src('PROJECT', { value: 'red' }))?.severity).toBe('override');
  });

  it('preference vs preference: weaker overrides, same level is ambiguous', () => {
    expect(classify(src('PROJECT', { value: 'red', strength: 'PREFERENCE' }), src('GLOBAL', { strength: 'PREFERENCE' }))?.severity).toBe('override');
    expect(classify(src('DEPARTMENT', { value: 'red', strength: 'PREFERENCE' }), src('DEPARTMENT', { strength: 'PREFERENCE' }))?.severity).toBe('warning');
  });
});

describe('checkConflicts', () => {
  it('counts blocking conflicts inside the draft and against published rules', () => {
    const draft = [src('PROJECT', { value: 'red' }, 'Draft'), src('PROJECT', { value: 'green' }, 'Draft')];
    const report = checkConflicts(draft, [src('GLOBAL', {}, 'Company')]);
    expect(report.blocking).toBe(3); // red/green, red/blue, green/blue
    expect(report.items[1].other).toMatchObject({ guideline: 'Company', scope: 'GLOBAL', value: '#0055ff' });
  });
});

describe('resolve', () => {
  it('strict rules win; weaker preferences are dropped with a reason', () => {
    const ctx = resolve([layer('PROJECT', [rule({ value: 'red', strength: 'PREFERENCE' })]), layer('GLOBAL', [rule()])]);
    expect(ctx.rules.map((r) => [r.scope, r.value])).toEqual([['GLOBAL', '#0055ff']]);
    expect(ctx.dropped[0]).toMatchObject({ rule: { value: 'red' }, reason: expect.stringMatching(/MUST rule in GLOBAL/) });
  });

  it('a weaker layer overrides a stronger preference, and says so', () => {
    const ctx = resolve([layer('GLOBAL', [rule({ strength: 'PREFERENCE' })], 'Company'), layer('PROJECT', [rule({ value: 'red', statement: 'Use red' })], 'ABC')]);
    expect(ctx.rules).toEqual([expect.objectContaining({ value: 'red', overrides: 'Company' })]);
    expect(ctx.text).toContain('- MUST: Use red (overrides Company)');
  });

  it('orders layers by precedence, keeps free-text rules, puts platform rules first, lists versions', () => {
    const ctx = resolve([
      layer('PROJECT_DEPARTMENT', [rule({ topic: null, value: null, statement: 'Design reviews on Fridays', section: 'Process' })], 'ABC · Design'),
      layer('GLOBAL', [rule({ topic: null, value: null, strength: 'PREFERENCE', statement: 'Plain English' })], 'Company'),
    ]);
    expect(ctx.versions.map((v) => v.scope)).toEqual(['GLOBAL', 'PROJECT_DEPARTMENT']);
    expect(ctx.text.indexOf('Platform rules')).toBe(2);
    expect(ctx.text.indexOf('SHOULD: Plain English')).toBeLessThan(ctx.text.indexOf('MUST: Design reviews on Fridays'));
  });
});

describe('diff', () => {
  it('reports added, removed and changed rules', () => {
    const d = diff(1, [rule(), rule({ topic: null, value: null, statement: 'Old note' })], 2, [rule({ value: 'red' }), rule({ topic: null, value: null, statement: 'New note' })]);
    expect(d.changed).toEqual([{ before: expect.objectContaining({ value: '#0055ff' }), after: expect.objectContaining({ value: 'red' }) }]);
    expect(d.added.map((r) => r.statement)).toEqual(['New note']);
    expect(d.removed.map((r) => r.statement)).toEqual(['Old note']);
  });
});
