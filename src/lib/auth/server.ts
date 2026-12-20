'use server'

import { createClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { db } from '@/lib/db'
import { userPreferences, savedViews } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'

// ─── Internal: Server-side session verification ───────────────────────────────

const NOT_AUTHENTICATED = 'Not authenticated'
const GENERIC_ERROR = 'Something went wrong'

/**
 * Read the access token from the session cookie written by the browser
 * client's cookie storage adapter (src/lib/auth/client.ts).
 * The cookie holds the JSON session under supabase-js's default storage key.
 */
function readAccessToken(
  cookieStore: { get(name: string): { value: string } | undefined },
  supabaseUrl: string
): string | null {
  const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`
  const raw = cookieStore.get(storageKey)?.value
  if (!raw) return null

  // Next.js normally URI-decodes cookie values; fall back to decoding here.
  for (const candidate of [raw, safeDecode(raw)]) {
    try {
      const session: unknown = JSON.parse(candidate)
      const token = (session as { access_token?: unknown } | null)?.access_token
      if (typeof token === 'string' && token.length > 0) return token
    } catch {
      // not JSON — try the next candidate
    }
  }
  return null
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

async function getServerUser() {
  const cookieStore = await cookies()
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!

  const accessToken = readAccessToken(cookieStore, supabaseUrl)
  if (!accessToken) return null

  // Stateless server-side client: no session storage, no token refresh.
  // (With persistSession: false supabase-js ignores a custom `storage`, so the
  // token is read from the cookie above and passed in explicitly.)
  const client = createClient(
    supabaseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }
  )

  // getUser(jwt) validates the access token against Supabase — the user id
  // comes from the verified token, never from the client.
  const { data: { user } } = await client.auth.getUser(accessToken)
  return user
}

// ─── Internal: Protected action middleware ────────────────────────────────────

/**
 * Run `fn` as the signed-in user. The user id always comes from the verified
 * server-side session; actions never accept a user id from the caller.
 */
async function withAuth<T>(
  fn: (verifiedUserId: string) => Promise<T>
): Promise<{ success: true; data: T } | { success: false; error: string }> {
  let verifiedUserId: string | undefined
  try {
    verifiedUserId = (await getServerUser())?.id
  } catch (err) {
    console.error('[auth/server] session check failed:', err)
  }
  if (!verifiedUserId) {
    return { success: false, error: NOT_AUTHENTICATED }
  }
  try {
    return { success: true, data: await fn(verifiedUserId) }
  } catch (err) {
    // Log the real error server-side; never send DB error text to the client.
    console.error('[auth/server] action failed:', err)
    return { success: false, error: GENERIC_ERROR }
  }
}

// ─── User Preferences ─────────────────────────────────────────────────────────

export async function getUserPreferences() {
  return withAuth(async (uid) => {
    const [prefs] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, uid))

    return prefs ?? null
  })
}

export async function updateUserPreferences(
  prefs: {
    dietaryProfile?: Record<string, unknown>
    excludedFoods?: string[]
    defaultColumns?: string[]
    accentColor?: string
  }
) {
  return withAuth(async (uid) => {
    const [updated] = await db
      .insert(userPreferences)
      .values({
        userId: uid,
        updatedAt: new Date(),
        ...(prefs.dietaryProfile !== undefined ? { dietaryProfile: prefs.dietaryProfile } : {}),
        ...(prefs.excludedFoods !== undefined ? { excludedFoods: prefs.excludedFoods } : {}),
        ...(prefs.defaultColumns !== undefined ? { defaultColumns: prefs.defaultColumns } : {}),
        ...(prefs.accentColor !== undefined ? { accentColor: prefs.accentColor } : {}),
      })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          updatedAt: new Date(),
          ...(prefs.dietaryProfile !== undefined ? { dietaryProfile: prefs.dietaryProfile } : {}),
          ...(prefs.excludedFoods !== undefined ? { excludedFoods: prefs.excludedFoods } : {}),
          ...(prefs.defaultColumns !== undefined ? { defaultColumns: prefs.defaultColumns } : {}),
          ...(prefs.accentColor !== undefined ? { accentColor: prefs.accentColor } : {}),
        },
      })
      .returning()

    return updated!
  })
}

// ─── Saved Views ──────────────────────────────────────────────────────────────

export async function getSavedViews() {
  return withAuth(async (uid) => {
    return db
      .select()
      .from(savedViews)
      .where(eq(savedViews.userId, uid))
  })
}

export async function saveView(
  name: string,
  configJson: Record<string, unknown>
) {
  return withAuth(async (uid) => {
    const shareSlug = crypto.randomUUID().replace(/-/g, '').slice(0, 12)

    const [view] = await db
      .insert(savedViews)
      .values({ userId: uid, name, configJson, shareSlug })
      .returning()

    return view!
  })
}

export async function deleteView(viewId: string) {
  return withAuth(async (uid) => {
    await db
      .delete(savedViews)
      .where(and(eq(savedViews.id, viewId), eq(savedViews.userId, uid)))
  })
}
