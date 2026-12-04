import { describe, it, expect, beforeEach } from 'bun:test'
import { randomUUID } from 'node:crypto'
import server from '../src/server'
import { db } from '../src/db'
import { applicants, jobs, session, user } from '../src/db/schema'
import { eq } from 'drizzle-orm'
import { createTestSession } from './helpers/auth'
import { SESSION_COOKIE_NAME } from '../src/api/auth'

async function createRoleCookie(orgId: number, role: 'admin' | 'owner' | 'recruiter' | 'viewer'): Promise<string> {
  if (role === 'admin') {
    const s = await createTestSession(orgId, 'admin')
    return s.cookie
  }
  const now = new Date()
  const userId = randomUUID()
  const token = randomUUID()
  await db.insert(user).values({
    id: userId,
    name: `Test ${role}`,
    email: `${role}-${userId}@example.com`,
    emailVerified: true,
    role,
    organizationId: orgId,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(session).values({
    id: randomUUID(),
    expiresAt: new Date(Date.now() + 3600_000),
    token,
    createdAt: now,
    updatedAt: now,
    userId,
  })
  return `${SESSION_COOKIE_NAME}=${token}`
}

describe('UU PDP Soft Retention & Anonymize', () => {
  const orgId = 1
  let adminCookie: string
  let recruiterCookie: string
  let viewerCookie: string
  let jobId: number

  beforeEach(async () => {
    adminCookie = await createRoleCookie(orgId, 'admin')
    recruiterCookie = await createRoleCookie(orgId, 'recruiter')
    viewerCookie = await createRoleCookie(orgId, 'viewer')

    const now = new Date().toISOString()
    const [job] = await db
      .insert(jobs)
      .values({
        organizationId: orgId,
        title: 'Backend Engineer',
        department: 'Engineering',
        location: 'Jakarta',
        remote: 'Hybrid',
        type: 'Full-time',
        status: 'Open',
        postedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    jobId = job.id
  })

  it('enforces admin/owner role guard on POST /api/applicants/:id/anonymize and scrubs PII while preserving aggregate stats', async () => {
    const oldDate = new Date(Date.now() - 370 * 24 * 60 * 60 * 1000).toISOString()
    const [applicant] = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId,
        name: 'Budi Santoso',
        email: 'budi.santoso@example.com',
        phone: '+6281234567890',
        resumeUrl: 'https://example.com/cv-budi.pdf',
        resumePath: 'cvs/budi-test.pdf',
        resumeFilename: 'cv-budi.pdf',
        source: 'LinkedIn',
        status: 'Rejected',
        screeningScore: 82,
        screeningBand: 'Strong Fit',
        screeningVerdict: 'Recommended',
        screeningExpYears: 5,
        consentGivenAt: oldDate,
        createdAt: oldDate,
        updatedAt: oldDate,
      })
      .returning()

    // Recruiter should be forbidden (403)
    const recruiterRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${applicant.id}/anonymize`, {
        method: 'POST',
        headers: { Cookie: recruiterCookie },
      }),
    )
    expect(recruiterRes.status).toBe(403)

    // Viewer should be forbidden (403)
    const viewerRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${applicant.id}/anonymize`, {
        method: 'POST',
        headers: { Cookie: viewerCookie },
      }),
    )
    expect(viewerRes.status).toBe(403)

    // Admin should succeed (200)
    const adminRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${applicant.id}/anonymize`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
      }),
    )
    expect(adminRes.status).toBe(200)
    const body = (await adminRes.json()) as {
      id: number
      name: string
      email: string
      phone: string | null
      anonymizedAt: string | null
    }
    expect(body.id).toBe(applicant.id)
    expect(body.name).not.toContain('Budi Santoso')
    expect(body.email).not.toContain('budi.santoso@example.com')
    expect(body.phone).toBeNull()
    expect(body.anonymizedAt).toBeTruthy()

    // Verify DB state: PII scrubbed, aggregate stats preserved
    const [updated] = await db.select().from(applicants).where(eq(applicants.id, applicant.id))
    expect(updated.name).not.toContain('Budi Santoso')
    expect(updated.email).not.toContain('budi.santoso@example.com')
    expect(updated.phone).toBeNull()
    expect(updated.resumeUrl).toBeNull()
    expect(updated.resumePath).toBeNull()
    expect(updated.resumeFilename).toBeNull()
    expect(updated.anonymizedAt).toBeTruthy()
    expect(updated.status).toBe('Rejected')
    expect(updated.source).toBe('LinkedIn')
    expect(updated.screeningScore).toBe(82)
    expect(updated.screeningBand).toBe('Strong Fit')
    expect(updated.screeningExpYears).toBe(5)
  })

  it('flags candidates past 12 months retention in GET /api/applicants/retention-alerts and GET /api/applicants/:id', async () => {
    const oldDate = new Date(Date.now() - 370 * 24 * 60 * 60 * 1000).toISOString()
    const recentDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()

    const [expiredApplicant] = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId,
        name: 'Siti Aminah',
        email: 'siti.aminah@example.com',
        status: 'Applied',
        consentGivenAt: oldDate,
        createdAt: oldDate,
        updatedAt: oldDate,
      })
      .returning()

    await db.insert(applicants).values({
      organizationId: orgId,
      jobId,
      name: 'Andi Wijaya',
      email: 'andi.wijaya@example.com',
      status: 'Applied',
      consentGivenAt: recentDate,
      createdAt: recentDate,
      updatedAt: recentDate,
    })

    // Retention alerts endpoint for admin
    const alertsRes = await server.fetch(
      new Request('http://localhost/api/applicants/retention-alerts', {
        headers: { Cookie: adminCookie },
      }),
    )
    expect(alertsRes.status).toBe(200)
    const alertsBody = (await alertsRes.json()) as {
      count: number
      applicants: Array<{ id: number; name: string }>
    }
    expect(alertsBody.count).toBeGreaterThanOrEqual(1)
    expect(alertsBody.applicants.some((a) => a.id === expiredApplicant.id)).toBe(true)

    // Detail endpoint includes retentionExpired: true
    const detailRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${expiredApplicant.id}`, {
        headers: { Cookie: adminCookie },
      }),
    )
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as {
      retentionExpired?: boolean
      anonymizedAt?: string | null
    }
    expect(detailBody.retentionExpired).toBe(true)
    expect(detailBody.anonymizedAt).toBeNull()
  })
})
