import { describe, it, expect, beforeAll } from 'bun:test'
import server from '../src/server'
import { db } from '../src/db'
import { organizations, jobs, applicants } from '../src/db/schema'
import { eq } from 'drizzle-orm'
import { sessionHeadersFor } from './helpers/auth'

const org1Headers = await sessionHeadersFor(1)
const org2Headers = await sessionHeadersFor(2)

describe('UU PDP Consent & Data Access Audit Logs', () => {
  const orgId = 1
  let testJobId: number
  let testCandidateId: number

  beforeAll(async () => {
    const existingOrg = await db.select().from(organizations).where(eq(organizations.id, orgId))
    if (existingOrg.length === 0) {
      await db.insert(organizations).values({
        id: orgId,
        name: 'Tech Satu Solusi',
        slug: 'tech-satu-solusi',
        createdAt: new Date().toISOString(),
      })
    }

    const now = new Date().toISOString()
    const insertedJobs = await db
      .insert(jobs)
      .values({
        organizationId: orgId,
        title: 'Backend Engineer UU PDP',
        location: 'Jakarta',
        remote: 'Yes',
        postedAt: now,
      })
      .returning()
    testJobId = insertedJobs[0].id

    const insertedApplicants = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId: testJobId,
        name: 'Dewi Lestari',
        email: 'dewi.lestari@example.com',
        phone: '081234567891',
        status: 'Applied',
        createdAt: now,
        updatedAt: now,
        consentGivenAt: now,
      })
      .returning()
    testCandidateId = insertedApplicants[0].id
  })

  it('records SHARE_LINK_CREATED and SHARE_LINK_ACCESSED audit logs when sharing and accessing a public share link', async () => {
    const shareRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}/share-token`, {
        method: 'POST',
        headers: org1Headers,
      })
    )
    expect(shareRes.status).toBe(200)
    const shareBody = (await shareRes.json()) as { token: string }
    expect(shareBody.token).toBeTruthy()

    const publicRes = await server.fetch(
      new Request(`http://localhost/api/applicants/public/share/${shareBody.token}`)
    )
    expect(publicRes.status).toBe(200)

    const auditRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}/audit-logs`, {
        headers: org1Headers,
      })
    )
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as {
      logs: Array<{ action: string; actorType: string; applicantId: number }>
    }
    const actions = auditBody.logs.map((l) => l.action)
    expect(actions).toContain('SHARE_LINK_CREATED')
    expect(actions).toContain('SHARE_LINK_ACCESSED')

    // Cross-tenant isolation: org2 cannot read org1's audit logs
    const crossTenantRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}/audit-logs`, {
        headers: org2Headers,
      })
    )
    expect(crossTenantRes.status).toBe(404)
  })

  it('records VIEW_DETAIL and EXPORT_SUMMARY when viewing candidate detail and summary, and returns consentGivenAt', async () => {
    const detailRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}`, {
        headers: org1Headers,
      })
    )
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as { consentGivenAt: string | null }
    expect(detailBody.consentGivenAt).toBeTruthy()

    const summaryRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}/summary`, {
        headers: org1Headers,
      })
    )
    expect(summaryRes.status).toBe(200)

    const auditRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${testCandidateId}/audit-logs`, {
        headers: org1Headers,
      })
    )
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as {
      logs: Array<{ action: string }>
    }
    const actions = auditBody.logs.map((l) => l.action)
    expect(actions).toContain('VIEW_DETAIL')
    expect(actions).toContain('EXPORT_SUMMARY')
  })

  it('records consent_given_at and CONSENT_RECORDED audit log when creating a candidate via POST /api/applicants', async () => {
    const createRes = await server.fetch(
      new Request('http://localhost/api/applicants', {
        method: 'POST',
        headers: {
          ...org1Headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jobId: testJobId,
          name: 'Budi Santoso',
          email: 'budi.santoso@example.com',
          phone: '081234567892',
          consentGiven: true,
        }),
      })
    )
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as { id: number; consentGivenAt: string | null }
    expect(created.consentGivenAt).toBeTruthy()

    const auditRes = await server.fetch(
      new Request(`http://localhost/api/applicants/${created.id}/audit-logs`, {
        headers: org1Headers,
      })
    )
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as {
      logs: Array<{ action: string }>
    }
    expect(auditBody.logs.map((l) => l.action)).toContain('CONSENT_RECORDED')
  })
})
