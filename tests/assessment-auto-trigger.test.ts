import { expect, describe, it } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import server from '../src/server'
import { db } from '../src/db'
import { assessmentAttempts } from '../src/db/schema'
import { maybeAutoTriggerAssessment } from '../src/services/assessmentService'
import { sessionHeadersFor } from './helpers/auth'

async function setupJobAndApplicant(
  orgId: number,
  options: { autoTriggerMinScore: number | null; isActive: boolean },
) {
  const headers = await sessionHeadersFor(orgId, 'recruiter')

  const jobRes = await server.fetch(new Request('http://localhost:3001/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      title: 'Backend Engineer (Auto-Trigger Test)',
      location: 'Jakarta',
      remote: 'Hybrid',
    }),
  }))
  expect(jobRes.status).toBe(201)
  const job = await jobRes.json() as { id: number }

  const assessRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      title: 'Auto-Trigger Technical Test',
      durationMinutes: 30,
      autoTriggerMinScore: options.autoTriggerMinScore,
      isActive: options.isActive,
      questions: [
        {
          prompt: 'What is 1 + 1?',
          type: 'multiple_choice',
          options: ['1', '2', '3', '4'],
          correctOptionIndex: 1,
          weight: 100,
        },
      ],
    }),
  }))
  expect(assessRes.status).toBe(200)
  const assessData = await assessRes.json() as { assessment: { id: number } }

  const appRes = await server.fetch(new Request('http://localhost:3001/api/applicants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      jobId: job.id,
      name: 'Siti Aminah',
      email: 'siti@example.com',
      phone: '08123456780',
    }),
  }))
  expect(appRes.status).toBe(201)
  const applicant = await appRes.json() as { id: number }

  return { job, assessmentId: assessData.assessment.id, applicant }
}

describe('maybeAutoTriggerAssessment', () => {
  it('creates a PENDING AssessmentAttempt with CSPRNG token when screeningScore >= autoTriggerMinScore', async () => {
    const orgId = 9001
    const { job, assessmentId, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: 75,
      isActive: true,
    })

    const attempt = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 80)

    expect(attempt).not.toBeNull()
    expect(attempt!.status).toBe('PENDING')
    expect(attempt!.assessmentId).toBe(assessmentId)
    expect(attempt!.applicantId).toBe(applicant.id)
    expect(attempt!.organizationId).toBe(orgId)
    expect(attempt!.token).toMatch(/^[a-f0-9]{32}$/)

    const rows = await db
      .select()
      .from(assessmentAttempts)
      .where(and(eq(assessmentAttempts.assessmentId, assessmentId), eq(assessmentAttempts.applicantId, applicant.id)))
    expect(rows).toHaveLength(1)
  })

  it('triggers when screeningScore equals autoTriggerMinScore', async () => {
    const orgId = 9002
    const { job, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: 75,
      isActive: true,
    })

    const attempt = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 75)
    expect(attempt).not.toBeNull()
    expect(attempt!.status).toBe('PENDING')
  })

  it('does not trigger when screeningScore < autoTriggerMinScore', async () => {
    const orgId = 9003
    const { job, assessmentId, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: 75,
      isActive: true,
    })

    const attempt = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 74)
    expect(attempt).toBeNull()

    const rows = await db
      .select()
      .from(assessmentAttempts)
      .where(and(eq(assessmentAttempts.assessmentId, assessmentId), eq(assessmentAttempts.applicantId, applicant.id)))
    expect(rows).toHaveLength(0)
  })

  it('does not trigger when autoTriggerMinScore is null', async () => {
    const orgId = 9004
    const { job, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: null,
      isActive: true,
    })

    const attempt = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 95)
    expect(attempt).toBeNull()
  })

  it('does not trigger when assessment is inactive', async () => {
    const orgId = 9005
    const { job, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: 60,
      isActive: false,
    })

    const attempt = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 95)
    expect(attempt).toBeNull()
  })

  it('is idempotent and does not create duplicate attempts for the same applicant and assessment', async () => {
    const orgId = 9006
    const { job, assessmentId, applicant } = await setupJobAndApplicant(orgId, {
      autoTriggerMinScore: 70,
      isActive: true,
    })

    const first = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 85)
    const second = await maybeAutoTriggerAssessment(orgId, job.id, applicant.id, 90)

    expect(first).not.toBeNull()
    expect(second).toBeNull()

    const rows = await db
      .select()
      .from(assessmentAttempts)
      .where(and(eq(assessmentAttempts.assessmentId, assessmentId), eq(assessmentAttempts.applicantId, applicant.id)))
    expect(rows).toHaveLength(1)
  })
})
