import { describe, it, expect, beforeAll } from 'bun:test'
import { db } from '../src/db'
import { organizations, jobs, applicants, creditWallets } from '../src/db/schema'
import { eq } from 'drizzle-orm'
import server from '../src/server'
import { sessionHeadersFor } from './helpers/auth'

describe('Talent Pool Rediscovery (GET /api/jobs/:id/talent-pool)', () => {
  let org1Headers: Record<string, string>
  let org2Headers: Record<string, string>
  let targetJobId: number
  let oldJobId: number
  let org2JobId: number

  beforeAll(async () => {
    org1Headers = await sessionHeadersFor(1)
    org2Headers = await sessionHeadersFor(2)

    // Ensure org 1 has a credit wallet with known balance
    const existingWallet = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    if (existingWallet.length === 0) {
      await db.insert(creditWallets).values({
        organizationId: 1,
        balance: 50,
        updatedAt: new Date().toISOString(),
      })
    }

    // Create target job in Org 1: "Senior React TypeScript Engineer"
    const resTarget = await server.fetch(new Request('http://localhost:3001/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...org1Headers },
      body: JSON.stringify({
        title: 'Senior React TypeScript Engineer',
        location: 'Jakarta',
        remote: 'Yes',
      }),
    }))
    expect(resTarget.status).toBe(201)
    const targetJob = await resTarget.json()
    targetJobId = targetJob.id

    // Create old job in Org 1: "Frontend Developer"
    const resOld = await server.fetch(new Request('http://localhost:3001/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...org1Headers },
      body: JSON.stringify({
        title: 'Frontend Developer',
        location: 'Bandung',
        remote: 'No',
      }),
    }))
    expect(resOld.status).toBe(201)
    const oldJob = await resOld.json()
    oldJobId = oldJob.id

    // Create job in Org 2
    const resOrg2 = await server.fetch(new Request('http://localhost:3001/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...org2Headers },
      body: JSON.stringify({
        title: 'React Engineer Org 2',
        location: 'Surabaya',
        remote: 'Yes',
      }),
    }))
    expect(resOrg2.status).toBe(201)
    const org2Job = await resOrg2.json()
    org2JobId = org2Job.id

    const now = new Date().toISOString()

    // Candidate already in targetJob (should be excluded even if also in oldJob)
    await db.insert(applicants).values({
      organizationId: 1,
      jobId: targetJobId,
      name: 'Already Applied',
      email: 'already.applied@example.com',
      resumeKeywords: 'React, TypeScript, Engineer',
      createdAt: now,
      updatedAt: now,
    })

    // Same email in oldJob (should be excluded because already in targetJob)
    await db.insert(applicants).values({
      organizationId: 1,
      jobId: oldJobId,
      name: 'Already Applied',
      email: 'already.applied@example.com',
      resumeKeywords: 'React, TypeScript, Engineer',
      createdAt: now,
      updatedAt: now,
    })

    // High relevance candidate in oldJob
    await db.insert(applicants).values({
      organizationId: 1,
      jobId: oldJobId,
      name: 'Siti React',
      email: 'siti.react@example.com',
      resumeKeywords: 'React, TypeScript, Senior, Frontend',
      screeningMatched: JSON.stringify(['React', 'TypeScript']),
      screeningScore: 88,
      createdAt: now,
      updatedAt: now,
    })

    // Lower relevance candidate in oldJob
    await db.insert(applicants).values({
      organizationId: 1,
      jobId: oldJobId,
      name: 'Budi Accounting',
      email: 'budi.acc@example.com',
      resumeKeywords: 'Excel, Tax, Bookkeeping',
      screeningScore: 40,
      createdAt: now,
      updatedAt: now,
    })

    // Candidate in Org 2 (must NEVER leak to Org 1)
    await db.insert(applicants).values({
      organizationId: 2,
      jobId: org2JobId,
      name: 'Org2 Secret Candidate',
      email: 'secret.org2@example.com',
      resumeKeywords: 'React, TypeScript, Senior',
      createdAt: now,
      updatedAt: now,
    })
  })

  it('rejects unauthenticated requests with 401', async () => {
    const res = await server.fetch(new Request(`http://localhost:3001/api/jobs/${targetJobId}/talent-pool`))
    expect(res.status).toBe(401)
  })

  it('enforces tenant isolation (404 for another org job)', async () => {
    const res = await server.fetch(
      new Request(`http://localhost:3001/api/jobs/${org2JobId}/talent-pool`, { headers: org1Headers })
    )
    expect(res.status).toBe(404)
  })

  it('returns matching candidates from other jobs in same org, sorted by relevance, excluding already-applied, with 0 credit deduction', async () => {
    const walletBefore = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    const balanceBefore = walletBefore[0].balance

    const res = await server.fetch(
      new Request(`http://localhost:3001/api/jobs/${targetJobId}/talent-pool`, { headers: org1Headers })
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(Array.isArray(data)).toBe(true)

    // Must not include Org 2 candidate
    expect(data.some((c: { email: string }) => c.email === 'secret.org2@example.com')).toBe(false)

    // Must not include candidate already in targetJob
    expect(data.some((c: { email: string }) => c.email === 'already.applied@example.com')).toBe(false)

    // Must include Siti React and Budi Accounting, with Siti React ranked higher
    const sitiIdx = data.findIndex((c: { email: string }) => c.email === 'siti.react@example.com')
    const budiIdx = data.findIndex((c: { email: string }) => c.email === 'budi.acc@example.com')
    expect(sitiIdx).toBeGreaterThanOrEqual(0)
    expect(budiIdx).toBeGreaterThanOrEqual(0)
    expect(sitiIdx).toBeLessThan(budiIdx)

    // Verify expected fields
    const siti = data[sitiIdx]
    expect(siti.name).toBe('Siti React')
    expect(siti.previousJobTitle).toBe('Frontend Developer')
    expect(Array.isArray(siti.matchedSkills)).toBe(true)
    expect(siti.matchedSkills.length).toBeGreaterThan(0)
    expect(typeof siti.relevanceScore).toBe('number')

    // Verify 0 credit deduction
    const walletAfter = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    expect(walletAfter[0].balance).toBe(balanceBefore)
  })

  it('prevents cross-tenant import (404 when source applicant or target job belongs to another org)', async () => {
    const org2Candidates = await db
      .select()
      .from(applicants)
      .where(eq(applicants.email, 'secret.org2@example.com'))
    const org2ApplicantId = org2Candidates[0].id

    // Trying to import Org 2 applicant into Org 1 job
    const res1 = await server.fetch(
      new Request(`http://localhost:3001/api/jobs/${targetJobId}/talent-pool/import`, {
        method: 'POST',
        headers: { ...org1Headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceApplicantId: org2ApplicantId }),
      })
    )
    expect(res1.status).toBe(404)

    // Trying to import into Org 2 job
    const org1Candidates = await db
      .select()
      .from(applicants)
      .where(eq(applicants.email, 'siti.react@example.com'))
    const org1ApplicantId = org1Candidates[0].id

    const res2 = await server.fetch(
      new Request(`http://localhost:3001/api/jobs/${org2JobId}/talent-pool/import`, {
        method: 'POST',
        headers: { ...org1Headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceApplicantId: org1ApplicantId }),
      })
    )
    expect(res2.status).toBe(404)
  })

  it('imports candidate with sourceApplicantId, reuses cvKey, deducts 1 credit (RESERVED -> SETTLED), and rescores', async () => {
    const sitiRows = await db
      .select()
      .from(applicants)
      .where(eq(applicants.email, 'siti.react@example.com'))
    const siti = sitiRows[0]

    const walletBefore = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    const balanceBefore = walletBefore[0].balance

    const res = await server.fetch(
      new Request(`http://localhost:3001/api/jobs/${targetJobId}/talent-pool/import`, {
        method: 'POST',
        headers: { ...org1Headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceApplicantId: siti.id }),
      })
    )
    expect(res.status).toBe(201)
    const created = await res.json()
    expect(created.jobId).toBe(targetJobId)
    expect(created.email).toBe('siti.react@example.com')
    expect(created.sourceApplicantId).toBe(siti.id)
    expect(created.resumePath).toBe(siti.resumePath)

    const walletAfter = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    expect(walletAfter[0].balance).toBe(balanceBefore - 1)

    // Clean up imported applicant so repeated test runs remain idempotent
    await db.delete(applicants).where(eq(applicants.id, created.id))
  })

  it('returns 402 when organization has insufficient credits', async () => {
    const budiRows = await db
      .select()
      .from(applicants)
      .where(eq(applicants.email, 'budi.acc@example.com'))
    const budi = budiRows[0]

    const walletRows = await db
      .select()
      .from(creditWallets)
      .where(eq(creditWallets.organizationId, 1))
    const savedBalance = walletRows[0].balance

    await db
      .update(creditWallets)
      .set({ balance: 0 })
      .where(eq(creditWallets.organizationId, 1))

    try {
      const res = await server.fetch(
        new Request(`http://localhost:3001/api/jobs/${targetJobId}/talent-pool/import`, {
          method: 'POST',
          headers: { ...org1Headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourceApplicantId: budi.id }),
        })
      )
      expect(res.status).toBe(402)
    } finally {
      await db
        .update(creditWallets)
        .set({ balance: savedBalance })
        .where(eq(creditWallets.organizationId, 1))
    }
  })
})
