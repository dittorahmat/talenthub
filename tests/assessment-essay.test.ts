import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import app from '../src/server'
import { db } from '../src/db'
import {
  organizations,
  jobs,
  applicants,
  assessments,
  assessmentQuestions,
  assessmentAttempts,
  creditWallets,
  creditTransactions,
} from '../src/db/schema'
import { eq } from 'drizzle-orm'
import { sessionHeadersFor } from './helpers/auth'
import { setActiveLLMProvider, type LLMProvider } from '../src/services/aiScreeningService'

describe('Short Essay Assessment & AI Grading with Credit Ledger (Issue #4)', () => {
  beforeEach(() => {
    setActiveLLMProvider(null)
  })

  afterEach(() => {
    setActiveLLMProvider(null)
  })

  test('saves and serves short_essay questions in job assessment and public endpoint', async () => {
    const headers = await sessionHeadersFor(1)
    const orgId = 1
    const now = new Date().toISOString()

    const [job] = await db
      .insert(jobs)
      .values({
        organizationId: orgId,
        title: 'Backend Engineer',
        dept: 'Engineering',
        location: 'Jakarta',
        remote: 'Hybrid',
        type: 'Full-time',
        summary: 'Backend role',
        postedAt: now,
        createdAt: now,
      })
      .returning()

    const putRes = await app.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({
        title: 'Backend Technical Assessment',
        durationMinutes: 45,
        questions: [
          {
            prompt: 'Apa kepanjangan REST?',
            type: 'multiple_choice',
            options: ['Representational State Transfer', 'Remote Execution State'],
            correctOptionIndex: 0,
            weight: 40,
          },
          {
            prompt: 'Jelaskan bagaimana Anda menangani race condition pada transaksi database.',
            type: 'short_essay',
            options: [],
            weight: 60,
          },
        ],
      }),
    }))

    expect(putRes.status).toBe(200)
    const putData = (await putRes.json()) as {
      assessment: { id: number }
      questions: Array<{ id: number; type: string; prompt: string; weight: number }>
    }
    expect(putData.questions).toHaveLength(2)
    expect(putData.questions[0].type).toBe('multiple_choice')
    expect(putData.questions[1].type).toBe('short_essay')
    expect(putData.questions[1].weight).toBe(60)
  })

  test('reserves 1 credit, grades short_essay with AI, commits credit, and combines weighted score', async () => {
    const now = new Date().toISOString()
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Essay Org 2', slug: `essay-org-2-${Date.now()}`, createdAt: now })
      .returning()
    const orgId = org.id

    await db.insert(creditWallets).values({
      organizationId: orgId,
      balance: 5,
      updatedAt: now,
    })

    const [job] = await db
      .insert(jobs)
      .values({
        organizationId: orgId,
        title: 'Frontend Engineer',
        dept: 'Engineering',
        location: 'Remote',
        remote: 'Yes',
        type: 'Full-time',
        summary: 'Frontend role',
        postedAt: now,
        createdAt: now,
      })
      .returning()

    const [applicant] = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId: job.id,
        name: 'Budi Santoso',
        email: 'budi@example.com',
        phone: '08123456789',
        stage: 'Screening',
        updatedAt: now,
        createdAt: now,
      })
      .returning()

    const [assessment] = await db
      .insert(assessments)
      .values({
        organizationId: orgId,
        jobId: job.id,
        title: 'Frontend Skill Test',
        durationMinutes: 30,
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const [mcQ] = await db
      .insert(assessmentQuestions)
      .values({
        assessmentId: assessment.id,
        organizationId: orgId,
        prompt: 'Hook untuk state di React?',
        type: 'multiple_choice',
        optionsJson: JSON.stringify(['useState', 'useFetch']),
        correctOptionIndex: 0,
        weight: 40,
        sortOrder: 0,
        createdAt: now,
      })
      .returning()

    const [essayQ] = await db
      .insert(assessmentQuestions)
      .values({
        assessmentId: assessment.id,
        organizationId: orgId,
        prompt: 'Jelaskan perbedaan useMemo dan useCallback.',
        type: 'short_essay',
        optionsJson: JSON.stringify([]),
        correctOptionIndex: 0,
        weight: 60,
        sortOrder: 1,
        createdAt: now,
      })
      .returning()

    const token = `essay-token-success-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    await db.insert(assessmentAttempts).values({
      organizationId: orgId,
      assessmentId: assessment.id,
      applicantId: applicant.id,
      token,
      status: 'IN_PROGRESS',
      startedAt: now,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      createdAt: now,
    })

    const mockProvider: LLMProvider = {
      name: 'mock-essay-grader',
      async generateCompletion<T>() {
        return {
          scores: [{ questionId: essayQ.id, score: 80 }],
          summary: 'Penjelasan useMemo dan useCallback cukup tepat dan terstruktur.',
        } as unknown as T
      },
    }
    setActiveLLMProvider(mockProvider)

    const submitRes = await app.fetch(new Request(`http://localhost:3001/api/assessments/public/${token}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          [String(mcQ.id)]: 0, // 40/40
          [String(essayQ.id)]: 'useMemo menyimpan hasil komputasi nilai, sedangkan useCallback menyimpan referensi fungsi.', // 80% of 60 = 48
        },
      }),
    }))

    expect(submitRes.status).toBe(200)
    const submitData = (await submitRes.json()) as {
      status: string
      score: number
      aiSummary?: string | null
    }
    expect(submitData.status).toBe('SUBMITTED')
    // (40 + 48) / 100 = 88
    expect(submitData.score).toBe(88)
    expect(submitData.aiSummary).toContain('useMemo')

    const [wallet] = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, orgId))
    expect(wallet.balance).toBe(4)

    const txs = await db
      .select()
      .from(creditTransactions)
      .where(eq(creditTransactions.organizationId, orgId))
    const types = txs.map((t) => t.type)
    expect(types).toContain('RESERVED')
    expect(types).toContain('SETTLED')
  })

  test('refunds credit when AI essay grading fails', async () => {
    const now = new Date().toISOString()
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Essay Org 3', slug: `essay-org-3-${Date.now()}`, createdAt: now })
      .returning()
    const orgId = org.id

    await db.insert(creditWallets).values({
      organizationId: orgId,
      balance: 3,
      updatedAt: now,
    })

    const [job] = await db
      .insert(jobs)
      .values({
        organizationId: orgId,
        title: 'QA Engineer',
        dept: 'Engineering',
        location: 'Jakarta',
        remote: 'No',
        type: 'Full-time',
        summary: 'QA role',
        postedAt: now,
        createdAt: now,
      })
      .returning()

    const [applicant] = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId: job.id,
        name: 'Siti Aminah',
        email: 'siti@example.com',
        phone: '08199988877',
        stage: 'Screening',
        updatedAt: now,
        createdAt: now,
      })
      .returning()

    const [assessment] = await db
      .insert(assessments)
      .values({
        organizationId: orgId,
        jobId: job.id,
        title: 'QA Test',
        durationMinutes: 30,
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const [essayQ] = await db
      .insert(assessmentQuestions)
      .values({
        assessmentId: assessment.id,
        organizationId: orgId,
        prompt: 'Jelaskan perbedaan regression test dan smoke test.',
        type: 'short_essay',
        optionsJson: JSON.stringify([]),
        correctOptionIndex: 0,
        weight: 100,
        sortOrder: 0,
        createdAt: now,
      })
      .returning()

    const token = `essay-token-fail-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    await db.insert(assessmentAttempts).values({
      organizationId: orgId,
      assessmentId: assessment.id,
      applicantId: applicant.id,
      token,
      status: 'IN_PROGRESS',
      startedAt: now,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      createdAt: now,
    })

    const failingProvider: LLMProvider = {
      name: 'failing-grader',
      async generateCompletion() {
        throw new Error('LLM provider timeout')
      },
    }
    setActiveLLMProvider(failingProvider)

    const submitRes = await app.fetch(new Request(`http://localhost:3001/api/assessments/public/${token}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          [String(essayQ.id)]: 'Smoke test mengecek fungsi utama, regression mengecek fitur lama.',
        },
      }),
    }))

    expect(submitRes.status).toBe(500)

    const [wallet] = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, orgId))
    expect(wallet.balance).toBe(3)

    const txs = await db
      .select()
      .from(creditTransactions)
      .where(eq(creditTransactions.organizationId, orgId))
    const types = txs.map((t) => t.type)
    expect(types).toContain('RESERVED')
    expect(types).toContain('REFUND_PROCESSING_ERROR')
  })
})
