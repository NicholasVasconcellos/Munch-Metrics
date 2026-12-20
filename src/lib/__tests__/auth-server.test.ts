import { describe, it, expect, vi, beforeEach } from 'vitest'

// Issue #2 (IDOR): per-user server actions must take the user from the
// verified server-side session, never from a client argument.

const state = vi.hoisted(() => ({
  cookie: null as string | null,
  // access token -> user id, as Supabase would resolve it
  tokens: { 'token-a': 'user-a', 'token-b': 'user-b' } as Record<string, string>,
  prefs: [
    { userId: 'user-a', accentColor: 'red' },
    { userId: 'user-b', accentColor: 'blue' },
  ],
  views: [
    { id: 'view-a', userId: 'user-a', name: 'A view' },
    { id: 'view-b', userId: 'user-b', name: 'B view' },
  ],
  deleted: [] as { id: string; userId: string }[],
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'sb-testref-auth-token' && state.cookie
        ? { value: state.cookie }
        : undefined,
  }),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getUser: async (jwt?: string) => {
        const id = jwt ? state.tokens[jwt] : undefined
        return { data: { user: id ? { id } : null }, error: null }
      },
    },
  }),
}))

vi.mock('@/lib/db/schema', () => ({
  userPreferences: { __table: 'prefs', userId: 'prefs.userId' },
  savedViews: { __table: 'views', userId: 'views.userId', id: 'views.id' },
}))

vi.mock('drizzle-orm', () => ({
  eq: (col: string, val: string) => ({ [col]: val }),
  and: (...conds: Record<string, string>[]) => Object.assign({}, ...conds),
}))

vi.mock('@/lib/db', () => ({
  db: {
    select: () => ({
      from: (table: { __table: string }) => ({
        where: async (cond: Record<string, string>) => {
          const uid = cond[`${table.__table}.userId`]
          const rows = table.__table === 'prefs' ? state.prefs : state.views
          return rows.filter((r) => r.userId === uid)
        },
      }),
    }),
    delete: () => ({
      where: async (cond: Record<string, string>) => {
        state.deleted.push({ id: cond['views.id'], userId: cond['views.userId'] })
      },
    }),
  },
}))

import { getUserPreferences, getSavedViews, deleteView } from '@/lib/auth/server'

function signInAs(token: string | null) {
  state.cookie = token ? JSON.stringify({ access_token: token }) : null
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://testref.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-key'
  state.deleted.length = 0
  signInAs(null)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('per-user server actions use the session user (issue #2)', () => {
  it('signed out: getUserPreferences returns nothing', async () => {
    const result = await getUserPreferences()
    expect(result).toEqual({ success: false, error: 'Not authenticated' })
  })

  it('signed out: getSavedViews returns nothing', async () => {
    const result = await getSavedViews()
    expect(result).toEqual({ success: false, error: 'Not authenticated' })
  })

  it('invalid token is treated as signed out', async () => {
    signInAs('forged-token')
    expect(await getUserPreferences()).toEqual({
      success: false,
      error: 'Not authenticated',
    })
  })

  it('user A gets only their own preferences', async () => {
    signInAs('token-a')
    const result = await getUserPreferences()
    expect(result).toEqual({
      success: true,
      data: { userId: 'user-a', accentColor: 'red' },
    })
  })

  it('user A cannot read user B data by passing a user id', async () => {
    signInAs('token-a')
    // Old signature took a userId; a hostile client may still send one.
    const prefs = await (
      getUserPreferences as unknown as (id: string) => ReturnType<typeof getUserPreferences>
    )('user-b')
    const views = await (
      getSavedViews as unknown as (id: string) => ReturnType<typeof getSavedViews>
    )('user-b')

    expect(prefs.success && prefs.data?.userId).toBe('user-a')
    expect(views.success && views.data.map((v) => v.userId)).toEqual(['user-a'])
  })

  it('user B gets only their own saved views', async () => {
    signInAs('token-b')
    const result = await getSavedViews()
    expect(result.success && result.data.map((v) => v.id)).toEqual(['view-b'])
  })

  it('deleteView is scoped to the session user', async () => {
    signInAs('token-a')
    await deleteView('view-b')
    expect(state.deleted).toEqual([{ id: 'view-b', userId: 'user-a' }])
  })

  it('signed out: deleteView does nothing', async () => {
    const result = await deleteView('view-a')
    expect(result).toEqual({ success: false, error: 'Not authenticated' })
    expect(state.deleted).toEqual([])
  })
})
