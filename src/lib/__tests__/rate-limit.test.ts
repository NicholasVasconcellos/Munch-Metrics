import { describe, it, expect, afterEach } from 'vitest'
import { createRateLimiter, envInt } from '@/lib/rate-limit'

describe('createRateLimiter', () => {
  it('allows up to the limit, then refuses', () => {
    const limiter = createRateLimiter(3, 1000, () => 0)
    expect([1, 2, 3, 4, 5].map(() => limiter.tryConsume())).toEqual([
      true, true, true, false, false,
    ])
  })

  it('opens again after the window', () => {
    let t = 0
    const limiter = createRateLimiter(1, 1000, () => t)
    expect(limiter.tryConsume()).toBe(true)
    expect(limiter.tryConsume()).toBe(false)
    t = 999
    expect(limiter.tryConsume()).toBe(false)
    t = 1000
    expect(limiter.tryConsume()).toBe(true)
  })

  it('counts each key on its own', () => {
    const limiter = createRateLimiter(1, 1000, () => 0)
    expect(limiter.tryConsume('a')).toBe(true)
    expect(limiter.tryConsume('a')).toBe(false)
    expect(limiter.tryConsume('b')).toBe(true)
  })

  it('reports seconds until the window resets', () => {
    let t = 0
    const limiter = createRateLimiter(1, 60_000, () => t)
    expect(limiter.retryAfterSeconds()).toBe(0)
    limiter.tryConsume()
    t = 15_000
    expect(limiter.retryAfterSeconds()).toBe(45)
  })

  it('a limit of 0 refuses everything', () => {
    const limiter = createRateLimiter(0, 1000, () => 0)
    expect(limiter.tryConsume()).toBe(false)
  })

  it('does not grow without bound when flooded with distinct keys', () => {
    const limiter = createRateLimiter(1, 1000, () => 0)
    for (let i = 0; i < 25_000; i++) limiter.tryConsume(`client-${i}`)
    // Oldest keys were evicted, so they are counted afresh
    expect(limiter.tryConsume('client-0')).toBe(true)
    // Newest key is still tracked
    expect(limiter.tryConsume('client-24999')).toBe(false)
  })

  it('reset forgets all counters', () => {
    const limiter = createRateLimiter(1, 1000, () => 0)
    limiter.tryConsume()
    limiter.reset()
    expect(limiter.tryConsume()).toBe(true)
  })
})

describe('envInt', () => {
  afterEach(() => {
    delete process.env.TEST_RATE_LIMIT_INT
  })

  it('returns the fallback when unset or invalid', () => {
    expect(envInt('TEST_RATE_LIMIT_INT', 45)).toBe(45)
    for (const raw of ['abc', '-1', '1.5', 'NaN']) {
      process.env.TEST_RATE_LIMIT_INT = raw
      expect(envInt('TEST_RATE_LIMIT_INT', 45)).toBe(45)
    }
  })

  it('reads non-negative integers', () => {
    process.env.TEST_RATE_LIMIT_INT = '5000'
    expect(envInt('TEST_RATE_LIMIT_INT', 45)).toBe(5000)
    process.env.TEST_RATE_LIMIT_INT = '0'
    expect(envInt('TEST_RATE_LIMIT_INT', 45)).toBe(0)
  })
})
