import { expect, describe, it } from 'bun:test'
import server from '../src/server'
import { sessionHeadersFor } from './helpers/auth'

async function setupJobWithAssessmentAndApplicant(orgId: number) {
  const headers = await sessionHeadersFor(orgId, 'recruiter')

  const jobRes = await server.fetch(new Request('http://localhost:3001/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      title: 'Fullstack Engineer (Attempt Test)',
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
      title: 'Technical Screening Test',
      durationMinutes: 30,
      isActive: true,
      questions: [
        {
          prompt: 'What is 2 + 2?',
          type: 'multiple_choice',
          options: ['3', '4', '5', '6'],
          correctOptionIndex: 1,
          weight: 60,
        },
        {
          prompt: 'Which HTTP status code means Created?',
          type: 'multiple_choice',
          options: ['200', '201', '400', '404'],
          correctOptionIndex: 1,
          weight: 40,
        },
      ],
    }),
  }))
  expect(assessRes.status).toBe(200)

  const appRes = await server.fetch(new Request('http://localhost:3001/api/applicants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      jobId: job.id,
      name: 'Budi Santoso',
      email: 'budi@example.com',
      phone: '08123456789',
    }),
  }))
  expect(appRes.status).toBe(201)
  const applicant = await appRes.json() as { id: number }

  return { headers, job, applicant }
}

describe('Assessment Attempts & Auto-Grading (Issue #3)', () => {
  it('generates a unique assessment attempt token and reuses active pending/in-progress attempt', async () => {
    const { headers, applicant } = await setupJobWithAssessmentAndApplicant(1)
    const viewerHeaders = await sessionHeadersFor(1, 'viewer')
    const org2Headers = await sessionHeadersFor(2, 'recruiter')

    // Viewer cannot create attempt
    const viewerRes = await server.fetch(new Request(`http://localhost:3001/api/applicants/${applicant.id}/assessment-attempt`, {
      method: 'POST',
      headers: viewerHeaders,
    }))
    expect(viewerRes.status).toBe(403)

    // Cross-tenant cannot create attempt
    const org2Res = await server.fetch(new Request(`http://localhost:3001/api/applicants/${applicant.id}/assessment-attempt`, {
      method: 'POST',
      headers: org2Headers,
    }))
    expect(org2Res.status).toBe(404)

    // Recruiter creates attempt
    const createRes = await server.fetch(new Request(`http://localhost:3001/api/applicants/${applicant.id}/assessment-attempt`, {
      method: 'POST',
      headers,
    }))
    expect(createRes.status).toBe(201)
    const attempt1 = await createRes.json() as { token: string; status: string }
    expect(attempt1.token.length).toBeGreaterThanOrEqual(32)
    expect(attempt1.status).toBe('PENDING')

    // Calling again returns the same active attempt
    const createRes2 = await server.fetch(new Request(`http://localhost:3001/api/applicants/${applicant.id}/assessment-attempt`, {
      method: 'POST',
      headers,
    }))
    expect(createRes2.status).toBe(200)
    const attempt2 = await createRes2.json() as { token: string; status: string }
    expect(attempt2.token).toBe(attempt1.token)
  })

  it('starts timer on first public GET, hides correctOptionIndex, and auto-grades on submit', async () => {
    const { headers, applicant } = await setupJobWithAssessmentAndApplicant(1)

    const createRes = await server.fetch(new Request(`http://localhost:3001/api/applicants/${applicant.id}/assessment-attempt`, {
      method: 'POST',
      headers,
    }))
    expect(createRes.status).toBe(201)
    const { token } = await createRes.json() as { token: string }

    // Public GET without auth headers
    const getRes = await server.fetch(new Request(`http://localhost:3001/api/assessments/public/${token}`))
    expect(getRes.status).toBe(200)
    const payload = await getRes.json() as {
      status: string
      startedAt: string
      expiresAt: string
      assessment: { title: string; durationMinutes: number }
      questions: Array<{ id: number; prompt: string; options: string[]; correctOptionIndex?: number }>
    }

    expect(payload.status).toBe('IN_PROGRESS')
    expect(payload.startedAt).toBeTruthy()
    expect(payload.expiresAt).toBeTruthy()
    expect(payload.assessment.title).toBe('Technical Screening Test')
    expect(payload.questions.length).toBe(2)
    expect(payload.questions[0].correctOptionIndex).toBeUndefined()

    // Submit answers: Q1 correct (60%), Q2 wrong (0%) => score 60
    const q1 = payload.questions[0]
    const q2 = payload.questions[1]
    const submitRes = await server.fetch(new Request(`http://localhost:3001/api/assessments/public/${token}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          [q1.id]: 1,
          [q2.id]: 0,
        },
      }),
    }))
    expect(submitRes.status).toBe(200)
    const submitData = await submitRes.json() as { status: string; score: number }
    expect(submitData.status).toBe('SUBMITTED')
    expect(submitData.score).toBe(60)

    // One-time attempt: second submit must be rejected
    const submitAgain = await server.fetch(new Request(`http://localhost:3001/api/assessments/public/${token}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: {} }),
    }))
    expect(submitAgain.status).toBe(409)
  })
})
