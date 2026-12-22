/**
 * Tiny in-memory fixed-window rate limiter.
 *
 * Best effort only: state lives in one server process, so on serverless each
 * instance keeps its own counters and they reset on cold start. Good enough to
 * stop one crawler from draining a small third-party API quota; not a
 * replacement for a shared store (Redis, Upstash) if abuse continues.
 */

export interface RateLimiter {
  /** Count one hit for `key`. Returns false (and counts nothing) when over the limit. */
  tryConsume(key?: string): boolean
  /** Seconds until the window of `key` resets (0 when not limited). */
  retryAfterSeconds(key?: string): number
  /** Forget all counters (tests). */
  reset(): void
}

interface Window {
  count: number
  resetAt: number
}

/** Cap on tracked keys so a flood of distinct keys cannot grow memory forever. */
const MAX_TRACKED_KEYS = 10_000

export function createRateLimiter(
  limit: number,
  windowMs: number,
  now: () => number = Date.now,
): RateLimiter {
  const windows = new Map<string, Window>()

  function current(key: string): Window | undefined {
    const win = windows.get(key)
    if (win && win.resetAt <= now()) {
      windows.delete(key)
      return undefined
    }
    return win
  }

  function prune() {
    const t = now()
    for (const [key, win] of windows) {
      if (win.resetAt <= t) windows.delete(key)
    }
    // Still full of live windows: drop the oldest entries
    for (const key of windows.keys()) {
      if (windows.size < MAX_TRACKED_KEYS) break
      windows.delete(key)
    }
  }

  return {
    tryConsume(key = 'global') {
      const win = current(key)
      if (!win) {
        if (limit < 1) return false
        if (windows.size >= MAX_TRACKED_KEYS) prune()
        windows.set(key, { count: 1, resetAt: now() + windowMs })
        return true
      }
      if (win.count >= limit) return false
      win.count++
      return true
    },
    retryAfterSeconds(key = 'global') {
      const win = current(key)
      if (!win || win.count < limit) return 0
      return Math.max(1, Math.ceil((win.resetAt - now()) / 1000))
    },
    reset() {
      windows.clear()
    },
  }
}

/** Non-negative integer from an env var, or `fallback` when unset or invalid. */
export function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

// ─── Budgets for /api/images/[foodId] ─────────────────────────────────────────

const HOUR_MS = 60 * 60 * 1000

/**
 * Outbound image-search budgets. Defaults sit just under the free tiers
 * (Unsplash demo: 50 req/hour, Pexels: 200 req/hour). Set a budget to 0 to
 * switch that provider off.
 */
export const imageApiLimits = {
  /** All Unsplash calls made by this server process. */
  unsplash: createRateLimiter(envInt('UNSPLASH_HOURLY_BUDGET', 45), HOUR_MS),
  /** All Pexels calls made by this server process. */
  pexels: createRateLimiter(envInt('PEXELS_HOURLY_BUDGET', 180), HOUR_MS),
  /** Cache misses one client may turn into outbound lookups. */
  perClient: createRateLimiter(envInt('IMAGE_LOOKUPS_PER_CLIENT_HOUR', 30), HOUR_MS),
}
