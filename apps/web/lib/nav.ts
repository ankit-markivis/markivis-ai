import type { PermissionKey } from '@companyai/shared';

export interface NavItem {
  href: string;
  label: string;
  icon: 'chat' | 'projects' | 'guidelines' | 'agents' | 'studio' | 'admin-ai' | 'models' | 'console' | 'usage' | 'limits' | 'audit' | 'settings';
  /** Hidden unless the user has this permission. The API enforces it independently. */
  permission?: PermissionKey;
}

export const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Workspace',
    items: [
      { href: '/chat', label: 'Chat', icon: 'chat', permission: 'chat.use' },
      { href: '/projects', label: 'Projects', icon: 'projects' },
      { href: '/guidelines', label: 'Guidelines', icon: 'guidelines' },
      { href: '/agents', label: 'Agents', icon: 'agents' },
      { href: '/studio', label: 'Creative Studio', icon: 'studio', permission: 'creative.use' },
    ],
  },
  {
    section: 'Administration',
    items: [
      { href: '/admin/ai', label: 'Admin AI', icon: 'admin-ai', permission: 'admin_ai.use' },
      { href: '/admin/models', label: 'Models', icon: 'models', permission: 'models.manage' },
      { href: '/admin/limits', label: 'Limits', icon: 'limits', permission: 'models.manage' },
      { href: '/admin/usage', label: 'Usage', icon: 'usage', permission: 'analytics.read' },
      { href: '/admin/audit', label: 'Audit log', icon: 'audit', permission: 'audit.read' },
      { href: '/admin', label: 'Console', icon: 'console', permission: 'users.read' },
    ],
  },
];

/** Sections and items this user may see; empty sections are dropped. */
export function navFor(permissions: readonly string[]) {
  return NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || permissions.includes(i.permission)) })).filter(
    (s) => s.items.length > 0,
  );
}

/** Where to send a user after sign-in: the first page they can use. */
export const homeFor = (permissions: readonly string[]) => navFor(permissions)[0]?.items[0]?.href ?? '/settings';
