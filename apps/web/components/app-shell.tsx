'use client';

import type { Me } from '@companyai/shared';
import { BarChart3, BookOpenCheck, Bot, Cpu, Gauge, ScrollText, FolderKanban, LogOut, Menu, MessageSquare, Moon, Palette, Settings, ShieldCheck, Sparkles, Sun, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { navFor, type NavItem } from '@/lib/nav';
import { ROLE_LABEL } from './projects/labels';
import { cn } from '@/lib/utils';

const ICONS: Record<NavItem['icon'], typeof Bot> = {
  chat: MessageSquare,
  projects: FolderKanban,
  guidelines: BookOpenCheck,
  agents: Sparkles,
  studio: Palette,
  'admin-ai': Bot,
  models: Cpu,
  console: ShieldCheck,
  usage: BarChart3,
  limits: Gauge,
  audit: ScrollText,
  settings: Settings,
};


function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(document.documentElement.classList.contains('dark')), []);
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('theme', next ? 'dark' : 'light');
    setDark(next);
  };
  return (
    <button type="button" onClick={toggle} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

export function AppShell({ me, children }: { me: Me; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  // Longest matching href wins, so /admin/ai does not also highlight /admin.
  const all = navFor(me.permissions).flatMap((s) => s.items);
  const active = all.filter((i) => pathname === i.href || pathname.startsWith(`${i.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.href;

  async function signOut() {
    await api.logout().catch(() => undefined);
    router.replace('/login');
    router.refresh();
  }

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col gap-6 px-3 py-4">
      <Link href="/" className="flex items-center gap-2 px-2 text-[15px] font-semibold tracking-tight">
        <span className="grid size-6 place-items-center rounded-md bg-accent text-[11px] font-bold text-accent-fg">AI</span>
        Markivis AI
      </Link>
      {navFor(me.permissions).map((section) => (
        <div key={section.section}>
          <p className="px-2 pb-1.5 text-[11px] font-medium tracking-wide text-muted uppercase">{section.section}</p>
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const Icon = ICONS[item.icon];
              const isActive = item.href === active;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors',
                      isActive ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className="mt-auto space-y-2 border-t border-line pt-3">
        <div className="flex items-center gap-2.5 px-2">
          <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold">
            {me.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium">{me.name}</p>
            <p className="truncate text-[11px] text-muted">{me.roles.map((r) => ROLE_LABEL[r] ?? r).join(', ')}</p>
          </div>
          <ThemeToggle />
        </div>
        <div className="flex gap-1">
          <Link href="/settings" className="flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-muted hover:bg-surface-2 hover:text-fg">
            <Settings className="size-4" aria-hidden /> Settings
          </Link>
          <button type="button" onClick={signOut} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-muted hover:bg-surface-2 hover:text-fg">
            <LogOut className="size-4" aria-hidden /> Sign out
          </button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 border-r border-line bg-surface md:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-line bg-surface">{sidebar}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2 md:hidden">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} className="rounded-md p-1.5 hover:bg-surface-2">
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
          <span className="font-semibold">Markivis AI</span>
        </div>
        <main className="flex-1">{children}</main>
      </div>
    </div>
  );
}
