import { ROLE_PERMISSIONS } from '@companyai/shared';
import { describe, expect, it } from 'vitest';
import { homeFor, navFor } from './nav';

const labels = (p: readonly string[]) => navFor(p).flatMap((s) => s.items.map((i) => i.label));

describe('navFor', () => {
  it('shows everything to a Super Admin', () => {
    expect(labels(ROLE_PERMISSIONS.SUPER_ADMIN)).toEqual(['Chat', 'Projects', 'Guidelines', 'Agents', 'Creative Studio', 'Admin AI', 'Models', 'Limits', 'Usage', 'Audit log', 'Console']);
  });

  it('hides administration (and its section) from a Team Member', () => {
    const nav = navFor(ROLE_PERMISSIONS.TEAM_MEMBER);
    expect(nav.map((s) => s.section)).toEqual(['Workspace']);
    expect(labels(ROLE_PERMISSIONS.TEAM_MEMBER)).toEqual(['Chat', 'Projects', 'Guidelines', 'Agents']);
  });

  it('gives Project Admins the console but not Admin AI', () => {
    expect(labels(ROLE_PERMISSIONS.PROJECT_ADMIN)).toEqual(['Chat', 'Projects', 'Guidelines', 'Agents', 'Creative Studio', 'Console']);
  });

  it('lands users on the first page they can use', () => {
    expect(homeFor(ROLE_PERMISSIONS.TEAM_MEMBER)).toBe('/chat');
    expect(homeFor([])).toBe('/projects');
  });
});
