import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line px-6 py-5 md:px-8">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-[13px] text-muted">{description}</p>}
      </div>
      {actions}
    </header>
  );
}

/** Honest placeholder for a section that a later phase builds. No fake data. */
export function ComingSoon({ icon: Icon, title, phase, points }: { icon: LucideIcon; title: string; phase: number; points: string[] }) {
  return (
    <div className="mx-auto mt-16 max-w-md px-6 text-center">
      <div className="mx-auto grid size-11 place-items-center rounded-xl border border-line bg-surface">
        <Icon className="size-5 text-accent" aria-hidden />
      </div>
      <h2 className="mt-4 text-base font-semibold">{title}</h2>
      <p className="mt-1 text-[13px] text-muted">Arrives in Phase {phase}. Nothing here is live yet.</p>
      <ul className="mt-5 space-y-1.5 text-left text-[13px] text-muted">
        {points.map((p) => (
          <li key={p} className="flex gap-2">
            <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-muted" />
            {p}
          </li>
        ))}
      </ul>
    </div>
  );
}
