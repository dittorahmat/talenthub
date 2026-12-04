import { Hono } from 'hono'
import { db } from '../db'
import { assessments, assessmentQuestions, assessmentAttempts } from '../db/schema'
import { eq, and, asc } from 'drizzle-orm'
import { reserveCredit, commitCredit, refundCredit } from '../services/walletService'
import { gradeEssayAnswers } from '../services/aiScreeningService'

export const assessmentsRouter = new Hono()

assessmentsRouter.get('/public/:token', async (c) => {
  const token = c.req.param('token')
  const attemptRows = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.token, token))

  const attempt = attemptRows[0]
  if (!attempt) {
    return c.json({ error: 'Link asesmen tidak valid atau tidak ditemukan' }, 404)
  }

  const assessmentRows = await db
    .select()
    .from(assessments)
    .where(and(eq(assessments.id, attempt.assessmentId), eq(assessments.organizationId, attempt.organizationId)))

  const assessment = assessmentRows[0]
  if (!assessment) {
    return c.json({ error: 'Paket asesmen tidak ditemukan' }, 404)
  }

  let currentStatus = attempt.status
  let startedAt = attempt.startedAt
  let expiresAt = attempt.expiresAt
  const nowMs = Date.now()

  if (currentStatus === 'PENDING') {
    startedAt = new Date(nowMs).toISOString()
    expiresAt = new Date(nowMs + assessment.durationMinutes * 60_000).toISOString()
    currentStatus = 'IN_PROGRESS'
    await db
      .update(assessmentAttempts)
      .set({
        status: 'IN_PROGRESS',
        startedAt,
        expiresAt,
      })
      .where(eq(assessmentAttempts.id, attempt.id))
  } else if (currentStatus === 'IN_PROGRESS' && expiresAt && nowMs > new Date(expiresAt).getTime()) {
    currentStatus = 'EXPIRED'
    await db
      .update(assessmentAttempts)
      .set({ status: 'EXPIRED' })
      .where(eq(assessmentAttempts.id, attempt.id))
  }

  const questionRows = await db
    .select()
    .from(assessmentQuestions)
    .where(
      and(
        eq(assessmentQuestions.assessmentId, assessment.id),
        eq(assessmentQuestions.organizationId, attempt.organizationId),
      ),
    )
    .orderBy(asc(assessmentQuestions.sortOrder), asc(assessmentQuestions.id))

  const questions = questionRows.map((q) => {
    let options: string[] = []
    try {
      const parsed = JSON.parse(q.optionsJson)
      if (Array.isArray(parsed)) options = parsed.map(String)
    } catch {
      options = []
    }
    return {
      id: q.id,
      prompt: q.prompt,
      type: q.type,
      options,
      weight: q.weight,
      sortOrder: q.sortOrder,
    }
  })

  return c.json({
    status: currentStatus,
    startedAt,
    expiresAt,
    submittedAt: attempt.submittedAt,
    score: attempt.score,
    assessment: {
      id: assessment.id,
      title: assessment.title,
      durationMinutes: assessment.durationMinutes,
    },
    questions,
  })
})

assessmentsRouter.post('/public/:token/submit', async (c) => {
  const token = c.req.param('token')
  const attemptRows = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.token, token))

  const attempt = attemptRows[0]
  if (!attempt) {
    return c.json({ error: 'Link asesmen tidak valid atau tidak ditemukan' }, 404)
  }

  if (attempt.status === 'SUBMITTED' || attempt.status === 'EXPIRED') {
    return c.json({ error: 'Asesmen sudah diselesaikan atau kedaluwarsa' }, 409)
  }

  const nowMs = Date.now()
  if (attempt.expiresAt && nowMs > new Date(attempt.expiresAt).getTime()) {
    await db
      .update(assessmentAttempts)
      .set({ status: 'EXPIRED' })
      .where(eq(assessmentAttempts.id, attempt.id))
    return c.json({ error: 'Waktu pengerjaan asesmen telah habis' }, 409)
  }

  const body = (await c.req.json().catch(() => ({}))) as { answers?: Record<string, number | string> }
  const answers = body.answers && typeof body.answers === 'object' ? body.answers : {}

  const questionRows = await db
    .select()
    .from(assessmentQuestions)
    .where(
      and(
        eq(assessmentQuestions.assessmentId, attempt.assessmentId),
        eq(assessmentQuestions.organizationId, attempt.organizationId),
      ),
    )

  const essayQuestions = questionRows.filter((q) => q.type === 'short_essay')
  let essayScores: Record<number, number> = {}
  let aiSummary: string | null = null

  if (essayQuestions.length > 0) {
    try {
      await reserveCredit(
        attempt.organizationId,
        1,
        `Reservasi kredit penilaian esai asesmen #${attempt.id}`,
      )
    } catch {
      return c.json({ error: 'Saldo kredit organisasi tidak mencukupi untuk penilaian AI esai' }, 402)
    }

    try {
      const essayInputs = essayQuestions.map((q) => {
        const rawAnswer = answers[String(q.id)]
        return {
          questionId: q.id,
          prompt: q.prompt,
          answer: typeof rawAnswer === 'string' ? rawAnswer : '',
          weight: q.weight || 0,
        }
      })
      const gradingResult = await gradeEssayAnswers(essayInputs)
      essayScores = gradingResult.scoresByQuestionId
      aiSummary = gradingResult.summary

      await commitCredit(
        attempt.organizationId,
        `assessment-${attempt.id}`,
        `Penilaian esai asesmen #${attempt.id} selesai`,
      )
    } catch {
      await refundCredit(
        attempt.organizationId,
        1,
        'REFUND_PROCESSING_ERROR',
        `Refund kredit: gagal menilai esai asesmen #${attempt.id}`,
      )
      return c.json({ error: 'Gagal melakukan penilaian AI pada jawaban esai' }, 500)
    }
  }

  const totalWeight = questionRows.reduce((sum, q) => sum + (q.weight || 0), 0)
  const earnedWeight = questionRows.reduce((sum, q) => {
    if (q.type === 'short_essay') {
      const essayScore = essayScores[q.id] ?? 0
      return sum + (essayScore / 100) * (q.weight || 0)
    }
    const selected = answers[String(q.id)]
    if (typeof selected === 'number' && selected === q.correctOptionIndex) {
      return sum + (q.weight || 0)
    }
    return sum
  }, 0)

  const score = totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0
  const submittedAt = new Date(nowMs).toISOString()

  await db
    .update(assessmentAttempts)
    .set({
      status: 'SUBMITTED',
      submittedAt,
      answersJson: JSON.stringify(answers),
      score,
      aiSummary,
    })
    .where(eq(assessmentAttempts.id, attempt.id))

  return c.json({
    status: 'SUBMITTED',
    score,
    aiSummary,
    submittedAt,
  })
})
