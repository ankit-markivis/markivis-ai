import { agentAccess, agentLevel, type ShareLink, type Viewer } from './agent-access';

const viewer = (over: Partial<Viewer> = {}): Viewer => ({ userId: 'me', projectIds: new Set(), departmentIds: new Set(), canModerate: false, ...over });
const share = (s: Partial<ShareLink>): ShareLink => ({ targetType: 'USER', userId: null, projectId: null, departmentId: null, permission: 'USE', ...s });

describe('agentLevel', () => {
  it('owner beats everything', () => {
    expect(agentLevel('me', [], viewer())).toBe('OWNER');
  });

  it('a direct EDIT share gives EDIT, a USE share gives USE', () => {
    expect(agentLevel('o', [share({ userId: 'me', permission: 'EDIT' })], viewer())).toBe('EDIT');
    expect(agentLevel('o', [share({ userId: 'me' })], viewer())).toBe('USE');
  });

  it('project and department shares apply only while the viewer is in them', () => {
    const shares = [share({ targetType: 'PROJECT', projectId: 'p1' }), share({ targetType: 'DEPARTMENT', departmentId: 'd1' })];
    expect(agentLevel('o', shares, viewer({ projectIds: new Set(['p1']) }))).toBe('USE');
    expect(agentLevel('o', shares, viewer({ departmentIds: new Set(['d1']) }))).toBe('USE');
    expect(agentLevel('o', shares, viewer({ projectIds: new Set(['p2']), departmentIds: new Set(['d2']) }))).toBeNull();
  });

  it('shares for someone else do not count; moderators still see everything', () => {
    expect(agentLevel('o', [share({ userId: 'other', permission: 'EDIT' })], viewer())).toBeNull();
    expect(agentLevel('o', [], viewer({ canModerate: true }))).toBe('MODERATE');
  });
});

describe('agentAccess', () => {
  it('only owners share; editors edit; moderators delete but never edit', () => {
    expect(agentAccess('OWNER')).toEqual({ level: 'OWNER', canEdit: true, canShare: true, canDelete: true });
    expect(agentAccess('EDIT')).toEqual({ level: 'EDIT', canEdit: true, canShare: false, canDelete: false });
    expect(agentAccess('USE')).toEqual({ level: 'USE', canEdit: false, canShare: false, canDelete: false });
    expect(agentAccess('MODERATE')).toEqual({ level: 'MODERATE', canEdit: false, canShare: false, canDelete: true });
    expect(agentAccess('USE', true)).toEqual({ level: 'USE', canEdit: false, canShare: false, canDelete: true });
  });
});
