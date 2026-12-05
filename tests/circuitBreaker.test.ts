import { describe, it, expect, beforeEach, spyOn } from 'bun:test'
import { eq } from 'drizzle-orm'
import { db } from '../src/db'
import {
  circuitBreakerStates,
  inboxItems,
  jobs,
  organizations,
  creditTransactions,
} from '../src/db/schema'
import {
  CircuitBreaker,
  CircuitOpenError,
  TimeoutError,
  withTimeout,
} from '../src/utils/circuitBreaker'
import { GeminiProvider } from '../src/services/aiScreeningService'
import { sendWhatsAppMessage } from '../src/services/whatsappService'
import { candidateIntakeService } from '../src/services/candidateIntakeService'
import { reserveCredit, getWallet, addCredit } from '../src/services/walletService'

describe('CircuitBreaker, withTimeout, and CV Queue Auto-Refund', () => {
  const testService = 'test-external-service'

  beforeEach(async () => {
    await db.delete(circuitBreakerStates)
  })

  it('withTimeout rejects with TimeoutError when operation exceeds timeoutMs', async () => {
    const slowOp = () =>
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('late'), 200)
      })

    await expect(withTimeout(slowOp, 20, 'SlowOp')).rejects.toBeInstanceOf(TimeoutError)
  })

  it('CircuitBreaker opens after threshold failures and persists state in D1', async () => {
    const breaker = new CircuitBreaker({
      serviceName: testService,
      failureThreshold: 2,
      resetTimeoutMs: 60_000,
      callTimeoutMs: 5_000,
    })

    const failingOp = async () => {
      throw new Error('upstream 503')
    }

    await expect(breaker.execute(failingOp)).rejects.toThrow('upstream 503')
    await expect(breaker.execute(failingOp)).rejects.toThrow('upstream 503')

    const status = await breaker.getStatus()
    expect(status.state).toBe('OPEN')
    expect(status.failureCount).toBe(2)

    await expect(breaker.execute(async () => 'ok')).rejects.toBeInstanceOf(CircuitOpenError)
  })

  it('GeminiProvider and WhatsApp adapter trip circuit breaker on repeated failures', async () => {
    const geminiBreaker = new CircuitBreaker({
      serviceName: 'llm-gemini-test',
      failureThreshold: 2,
      resetTimeoutMs: 60_000,
      callTimeoutMs: 1_000,
    })

    const failingFetch = (async () =>
      new Response('Service Unavailable', { status: 503 })) as unknown as typeof fetch

    const gemini = new GeminiProvider({
      apiKey: 'test-key',
      fetchFn: failingFetch,
      circuitBreaker: geminiBreaker,
    })

    // First 2 calls fail and return null, tripping the breaker
    expect(await gemini.generateCompletion('hello')).toBeNull()
    expect(await gemini.generateCompletion('hello')).toBeNull()

    // 3rd call must throw CircuitOpenError immediately
    await expect(gemini.generateCompletion('hello')).rejects.toBeInstanceOf(CircuitOpenError)

    const waBreaker = new CircuitBreaker({
      serviceName: 'whatsapp-gateway-test',
      failureThreshold: 2,
      resetTimeoutMs: 60_000,
      callTimeoutMs: 1_000,
    })

    await sendWhatsAppMessage({
      phone: '08123456789',
      message: 'Test 1',
      gatewayUrl: 'https://wa.example.test/send',
      fetchFn: failingFetch,
      circuitBreaker: waBreaker,
    })
    await sendWhatsAppMessage({
      phone: '08123456789',
      message: 'Test 2',
      gatewayUrl: 'https://wa.example.test/send',
      fetchFn: failingFetch,
      circuitBreaker: waBreaker,
    })

    await expect(
      sendWhatsAppMessage({
        phone: '08123456789',
        message: 'Test 3',
        gatewayUrl: 'https://wa.example.test/send',
        fetchFn: failingFetch,
        circuitBreaker: waBreaker,
      }),
    ).rejects.toBeInstanceOf(CircuitOpenError)
  })

  it('processInboxItem refunds credit and marks item retryable when CircuitOpenError occurs', async () => {
    const [org] = await db
      .insert(organizations)
      .values({
        name: 'Circuit Test Org',
        slug: 'circuit-test-org-' + Date.now(),
        creditBalance: 10,
        createdAt: new Date().toISOString(),
      })
      .returning()

    const [job] = await db
      .insert(jobs)
      .values({
        organizationId: org.id,
        title: 'Backend Engineer',
        department: 'Engineering',
        location: 'Jakarta',
        remote: 'Hybrid',
        type: 'Full-time',
        status: 'Active',
        applicantsCount: 0,
        postedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      })
      .returning()

    const [item] = await db
      .insert(inboxItems)
      .values({
        organizationId: org.id,
        jobId: job.id,
        name: 'Budi Santoso',
        filename: 'budi.txt',
        filePath: '/tmp/budi.txt',
        fileUrl: '/tmp/budi.txt',
        status: 'queued',
        score: 0,
        createdAt: new Date().toISOString(),
        band: 'Weak',
        verdict: 'Pass',
        rationale: '',
        uploadedAt: new Date().toISOString(),
      })
      .returning()

    await addCredit(org.id, 10, 'TOPUP', 'test-seed')
    await reserveCredit(org.id, 1, `batch-inbox-${item.id}`, 'Reserve for test')
    expect((await getWallet(org.id)).balance).toBe(9)

    // Spy/mock evaluateResume via module-level or by triggering CircuitOpenError
    // We can test the catch behavior by passing an invalid/corrupted? No, corrupted gives 'error'.
    // Instead, let's verify via a direct CircuitOpenError thrown from evaluateResume
    const aiService = await import('../src/services/aiScreeningService')
    const spy = spyOn(aiService, 'evaluateResume').mockRejectedValueOnce(
      new CircuitOpenError('llm-gemini', new Date(Date.now() + 30_000).toISOString())
    )

    try {
      await candidateIntakeService.processInboxItem({
        orgId: org.id,
        jobId: job.id,
        itemId: item.id,
        buffer: Buffer.from('Experienced Backend Engineer with TypeScript and Node.js'),
        filename: 'budi.txt',
        filePath: '/tmp/budi.txt',
        fileUrl: '/tmp/budi.txt',
        jobTitle: 'Backend Engineer',
      })
    } finally {
      spy.mockRestore()
    }

    // Credit should be refunded back to 10
    expect((await getWallet(org.id)).balance).toBe(10)

    const [updatedItem] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, item.id))
      .limit(1)

    expect(updatedItem.status).toBe('retryable')
    expect(updatedItem.rationale).toContain('circuit breaker terbuka')

    const refunds = await db
      .select()
      .from(creditTransactions)
      .where(eq(creditTransactions.organizationId, org.id))
    expect(refunds.some((t) => t.type === 'REFUND_PROCESSING_ERROR' && t.amount === 1)).toBe(true)
  })
})
