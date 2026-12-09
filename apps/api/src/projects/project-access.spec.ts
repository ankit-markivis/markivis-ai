import { accessFor } from './project-access.service';

describe('accessFor', () => {
  it('Super Admins manage everything, member or not', () => {
    expect(accessFor(true, null)).toEqual({ role: null, canEdit: true, canManageMembers: true, canManageAdmins: true, canDelete: true });
  });

  it('project admins edit and manage members, but not admins or deletion', () => {
    expect(accessFor(false, 'ADMIN')).toEqual({ role: 'ADMIN', canEdit: true, canManageMembers: true, canManageAdmins: false, canDelete: false });
  });

  it('members only read', () => {
    expect(accessFor(false, 'MEMBER')).toEqual({ role: 'MEMBER', canEdit: false, canManageMembers: false, canManageAdmins: false, canDelete: false });
  });
});
