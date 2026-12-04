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
})
