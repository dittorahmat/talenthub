import { eq } from 'drizzle-orm'
import { db } from '../db'
import { circuitBreakerStates } from '../db/schema'

export class TimeoutError extends Error {
  readonly timeoutMs: number

  constructor(message: string, timeoutMs: number) {
    super(message)
    this.name = 'TimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export class CircuitOpenError extends Error {
  readonly serviceName: string
  readonly retryAt: string

  constructor(serviceName: string, retryAt: string) {
    super(`Circuit breaker is OPEN for ${serviceName} until ${retryAt}`)
    this.name = 'CircuitOpenError'
    this.serviceName = serviceName
    this.retryAt = retryAt
  }
}

/**
 * Wraps an async operation with a strict timeout.
 * Rejects with TimeoutError if the operation does not settle within timeoutMs.
 */
export async function withTimeout<T>(
  operation: Promise<T> | (() => Promise<T>),
  timeoutMs: number,
  label = 'External operation',
): Promise<T> {
  if (timeoutMs <= 0) {
    return typeof operation === 'function' ? operation() : operation
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(`${label} timed out after ${timeoutMs}ms`, timeoutMs))
    }, timeoutMs)
  })

  try {
    const target = typeof operation === 'function' ? operation() : operation
    return await Promise.race([target, timeoutPromise])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN'

export interface CircuitStateRecord {
  serviceName: string
  state: CircuitState
  failureCount: number
  lastFailureAt: string | null
  openedAt: string | null
  nextAttemptAt: string | null
}

export interface CircuitStateStore {
  getState(serviceName: string): Promise<CircuitStateRecord | null>
  saveState(record: CircuitStateRecord): Promise<void>
}

export class D1CircuitStateStore implements CircuitStateStore {
  async getState(serviceName: string): Promise<CircuitStateRecord | null> {
    const rows = await db
      .select()
      .from(circuitBreakerStates)
      .where(eq(circuitBreakerStates.serviceName, serviceName))
      .limit(1)

    const row = rows[0]
    if (!row) return null

    return {
      serviceName: row.serviceName,
      state: row.state as CircuitState,
      failureCount: row.failureCount,
      lastFailureAt: row.lastFailureAt,
      openedAt: row.openedAt,
      nextAttemptAt: row.nextAttemptAt,
    }
  }

  async saveState(record: CircuitStateRecord): Promise<void> {
    const existing = await this.getState(record.serviceName)
    if (existing) {
      await db
        .update(circuitBreakerStates)
        .set({
          state: record.state,
          failureCount: record.failureCount,
          lastFailureAt: record.lastFailureAt,
          openedAt: record.openedAt,
          nextAttemptAt: record.nextAttemptAt,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(circuitBreakerStates.serviceName, record.serviceName))
    } else {
      await db.insert(circuitBreakerStates).values({
        serviceName: record.serviceName,
        state: record.state,
        failureCount: record.failureCount,
        lastFailureAt: record.lastFailureAt,
        openedAt: record.openedAt,
        nextAttemptAt: record.nextAttemptAt,
        updatedAt: new Date().toISOString(),
      })
    }
  }
}

export interface CircuitBreakerOptions {
  serviceName: string
  failureThreshold?: number
  resetTimeoutMs?: number
  callTimeoutMs?: number
  store?: CircuitStateStore
}

/**
 * D1-backed Circuit Breaker for external adapters (LLM, WhatsApp, etc.).
 * Persists state in D1 so it is consistent across distributed Worker isolates.
 */
export class CircuitBreaker {
  private readonly serviceName: string
  private readonly failureThreshold: number
  private readonly resetTimeoutMs: number
  private readonly callTimeoutMs: number
  private readonly store: CircuitStateStore

  constructor(options: CircuitBreakerOptions) {
    this.serviceName = options.serviceName
    this.failureThreshold = options.failureThreshold ?? 3
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000
    this.callTimeoutMs = options.callTimeoutMs ?? 15_000
    this.store = options.store ?? new D1CircuitStateStore()
  }

  async getStatus(): Promise<CircuitStateRecord> {
    const existing = await this.store.getState(this.serviceName)
    if (existing) return existing
    return {
      serviceName: this.serviceName,
      state: 'CLOSED',
      failureCount: 0,
      lastFailureAt: null,
      openedAt: null,
      nextAttemptAt: null,
    }
  }

  async execute<T>(fn: () => Promise<T>, timeoutMs?: number): Promise<T> {
    const now = Date.now()
    const current = await this.getStatus()

    if (current.state === 'OPEN') {
      const nextAttempt = current.nextAttemptAt ? Date.parse(current.nextAttemptAt) : 0
      if (now < nextAttempt) {
        throw new CircuitOpenError(
          this.serviceName,
          current.nextAttemptAt ?? new Date(now + this.resetTimeoutMs).toISOString(),
        )
      }
      // Transition to HALF_OPEN for a probe request
      await this.store.saveState({
        ...current,
        state: 'HALF_OPEN',
      })
    }

    const effectiveTimeout = timeoutMs ?? this.callTimeoutMs
    try {
      const result = await withTimeout(fn, effectiveTimeout, this.serviceName)
      if (current.state !== 'CLOSED' || current.failureCount > 0) {
        await this.store.saveState({
          serviceName: this.serviceName,
          state: 'CLOSED',
          failureCount: 0,
          lastFailureAt: null,
          openedAt: null,
          nextAttemptAt: null,
        })
      }
      return result
    } catch (err) {
      await this.recordFailure(current)
      throw err
    }
  }

  private async recordFailure(previous: CircuitStateRecord): Promise<void> {
    const now = Date.now()
    const nowIso = new Date(now).toISOString()
    const nextFailures = previous.state === 'HALF_OPEN'
      ? this.failureThreshold
      : previous.failureCount + 1

    if (nextFailures >= this.failureThreshold) {
      const nextAttemptIso = new Date(now + this.resetTimeoutMs).toISOString()
      await this.store.saveState({
        serviceName: this.serviceName,
        state: 'OPEN',
        failureCount: nextFailures,
        lastFailureAt: nowIso,
        openedAt: previous.openedAt ?? nowIso,
        nextAttemptAt: nextAttemptIso,
      })
    } else {
      await this.store.saveState({
        serviceName: this.serviceName,
        state: 'CLOSED',
        failureCount: nextFailures,
        lastFailureAt: nowIso,
        openedAt: null,
        nextAttemptAt: null,
      })
    }
  }
}
