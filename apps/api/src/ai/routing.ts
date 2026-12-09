import type { ModelTier, RouteReason } from '@companyai/shared';

/** Thresholds are deliberately simple and visible: an admin can read this file and predict every choice. */
export const SHORT_MESSAGE_CHARS = 200;
export const LONG_MESSAGE_CHARS = 1500;

/**
 * The tier a message asks for, from signals we already have. No model reads the message, so nothing leaves the server for routing.
 * Short question with no document context -> LIGHT. Very long message -> ADVANCED. Everything else -> STANDARD.
 */
export function wantedTier(signal: { chars: number; sources: number }): { tier: ModelTier; reason: Extract<RouteReason, 'short' | 'long' | 'default'> } {
  if (signal.chars > LONG_MESSAGE_CHARS) return { tier: 'ADVANCED', reason: 'long' };
  if (signal.chars <= SHORT_MESSAGE_CHARS && signal.sources === 0) return { tier: 'LIGHT', reason: 'short' };
  return { tier: 'STANDARD', reason: 'default' };
}

/**
 * Picks among `usable` (already filtered by role, project approval and capability, ordered default-first).
 * Prefers the wanted tier, then STANDARD, then the first usable model, so with no tiers set it behaves exactly like "use the default".
 * The reason is reported only when the tier actually made a difference.
 */
export function pickByTier<T extends { tier: ModelTier }>(usable: T[], signal: { chars: number; sources: number }): { model: T; reason: RouteReason } | null {
  if (!usable.length) return null;
  const { tier, reason } = wantedTier(signal);
  const exact = usable.find((m) => m.tier === tier);
  if (exact) return { model: exact, reason: tier === 'STANDARD' ? 'default' : reason };
  return { model: usable.find((m) => m.tier === 'STANDARD') ?? usable[0], reason: 'default' };
}
