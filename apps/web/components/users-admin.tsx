'use client';

import { ROLE_KEYS, type RoleKey, type UserSummary } from '@companyai/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Alert, Field, Select } from './ui/field';

const ROLE_LABEL: Record<RoleKey, string> = { SUPER_ADMIN: 'Super Admin', PROJECT_ADMIN: 'Project Admin', TEAM_MEMBER: 'Team Member' };
type Dept = { id: string; name: string };

export function UsersAdmin({ meId, canManage }: { meId: string; canManage: boolean }) {
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [depts, setDepts] = useState<Dept[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const [u, d] = await Promise.all([api.users(), api.departments()]);
      setUsers(u);
      setDepts(d);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, success: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(success);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-4 px-6 py-6 md:px-8">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">
          Users {users && <span className="font-normal text-muted">· {users.length}</span>}
        </h2>
        {canManage && !creating && (
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden /> Add user
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {creating && (
        <CreateUserForm
          depts={depts}
          onCancel={() => setCreating(false)}
          onCreate={(input) =>
            run(async () => {
              await api.createUser(input);
              setCreating(false);
            }, `${input.email} was created. Share the initial password with them securely.`)
          }
        />
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-line text-xs text-muted">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">Name</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Role</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Departments</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
              <th scope="col" className="px-4 py-2.5 font-medium">Last sign-in</th>
            </tr>
          </thead>
          <tbody>
            {!users && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-muted">Loading…</td>
              </tr>
            )}
            {users?.map((u) => {
              const self = u.id === meId;
              return (
                <tr key={u.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5">
                    <p className="font-medium">
                      {u.name} {self && <span className="text-xs font-normal text-muted">(you)</span>}
                    </p>
                    <p className="text-xs text-muted">{u.email}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    {canManage && !self ? (
                      <Select
                        aria-label={`Role for ${u.email}`}
                        value={u.roles[0]}
                        onChange={(e) => run(() => api.updateUser(u.id, { roles: [e.target.value as RoleKey] }), `Role updated for ${u.email}. They must sign in again.`)}
                        className="h-8"
                      >
                        {ROLE_KEYS.map((r) => (
                          <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                        ))}
                      </Select>
                    ) : (
                      u.roles.map((r) => ROLE_LABEL[r]).join(', ')
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-muted">{u.departments.map((d) => d.name).join(', ') || '—'}</td>
                  <td className="px-4 py-2.5">
                    <span className={cn('inline-flex items-center gap-1.5 text-xs', u.status === 'ACTIVE' ? 'text-fg' : 'text-muted')}>
                      <span aria-hidden className={cn('size-1.5 rounded-full', u.status === 'ACTIVE' ? 'bg-emerald-500' : 'bg-muted')} />
                      {u.status === 'ACTIVE' ? 'Active' : 'Disabled'}
                    </span>
                    {canManage && !self && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-2"
                        onClick={() =>
                          run(
                            () => api.updateUser(u.id, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }),
                            `${u.email} ${u.status === 'ACTIVE' ? 'disabled and signed out' : 'enabled'}.`,
                          )
                        }
                      >
                        {u.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                      </Button>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-muted">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Never'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CreateUserForm({
  depts,
  onCancel,
  onCreate,
}: {
  depts: Dept[];
  onCancel: () => void;
  onCreate: (input: { email: string; name: string; password: string; roles: RoleKey[]; departmentIds: string[] }) => void;
}) {
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    onCreate({
      email: String(f.get('email')),
      name: String(f.get('name')),
      password: String(f.get('password')),
      roles: [f.get('role') as RoleKey],
      departmentIds: f.getAll('departments').map(String),
    });
  }
  return (
    <form onSubmit={submit} aria-label="Add user" className="grid gap-4 rounded-xl border border-line bg-surface p-5 md:grid-cols-2">
      <Field label="Full name" name="name" required maxLength={120} />
      <Field label="Email" name="email" type="email" required />
      <Field label="Initial password" name="password" type="password" required minLength={12} autoComplete="new-password" hint="At least 12 characters. Ask them to change it after signing in." />
      <div className="grid content-start gap-1.5">
        <label htmlFor="new-user-role" className="text-[13px] font-medium">Role</label>
        <Select id="new-user-role" name="role" defaultValue="TEAM_MEMBER" className="w-full">
          {ROLE_KEYS.map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]}</option>
          ))}
        </Select>
      </div>
      <fieldset className="md:col-span-2">
        <legend className="mb-2 text-[13px] font-medium">Departments</legend>
        <div className="flex flex-wrap gap-2">
          {depts.map((d) => (
            <label key={d.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-[13px] has-[:checked]:border-accent has-[:checked]:bg-accent/10">
              <input type="checkbox" name="departments" value={d.id} className="accent-[var(--accent)]" />
              {d.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2 md:col-span-2">
        <Button type="submit">Create user</Button>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
