import { describe, it, expect, beforeAll } from 'bun:test'
import server from '../src/server'
import { db } from '../src/db'
import { organizations, session } from '../src/db/schema'
import { eq } from 'drizzle-orm'
import { sessionHeadersFor } from './helpers/auth'

let superadminHeaders: Record<string, string>
let adminHeaders: Record<string, string>

describe('Superadmin Session Revocation (Kill-Switch) Integration Tests', () => {
  beforeAll(async () => {
    const orgs = await db.select().from(organizations)
    const now = new Date().toISOString()
    if (!orgs.some((o) => o.id === 1)) {
      await db.insert(organizations).values({ id: 1, name: 'Tech Satu Solusi', slug: 'tech-satu-solusi', createdAt: now })
    }
    if (!orgs.some((o) => o.id === 2)) {
      await db.insert(organizations).values({ id: 2, name: 'Org Dua', slug: 'org-dua', createdAt: now })
    }

    superadminHeaders = await sessionHeadersFor(1, 'superadmin')
    adminHeaders = await sessionHeadersFor(2, 'admin')
  })

  it('rejects unauthenticated and non-superadmin requests with 403', async () => {
    const unauthRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/sessions/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    )
    expect(unauthRes.status).toBe(403)

    const adminRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/sessions/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...adminHeaders,
        },
        body: JSON.stringify({ organizationId: 2 }),
      })
    )
    expect(adminRes.status).toBe(403)
  })

  it('revokes sessions per-tenant without affecting other tenants', async () => {
    // Ensure both org 1 and org 2 have active sessions
    const s1 = await sessionHeadersFor(1, 'superadmin')
    const s2 = await sessionHeadersFor(2, 'admin')
    expect(Object.keys(s1).length).toBeGreaterThan(0)
    expect(Object.keys(s2).length).toBeGreaterThan(0)

    const revokeTenantRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/sessions/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...s1,
        },
        body: JSON.stringify({ organizationId: 2 }),
      })
    )
    expect(revokeTenantRes.status).toBe(200)
    const data: { success: boolean; scope: string; organizationId: number | null; revokedCount: number } =
      await revokeTenantRes.json()
    expect(data.success).toBe(true)
    expect(data.scope).toBe('tenant')
    expect(data.organizationId).toBe(2)
    expect(data.revokedCount).toBeGreaterThanOrEqual(1)

    // Org 2's session should be gone, Org 1's session should still be valid
    const org1Check = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/overview', {
        headers: s1,
      })
    )
    expect(org1Check.status).toBe(200)

    const org2Sessions = await db.select().from(session).where(eq(session.userId, 'usr_test_2_admin'))
    expect(org2Sessions.length).toBe(0)
  })

  it('revokes all sessions globally when organizationId is omitted', async () => {
    const s1 = await sessionHeadersFor(1, 'superadmin')

    const revokeGlobalRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/sessions/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...s1,
        },
        body: JSON.stringify({}),
      })
    )
    expect(revokeGlobalRes.status).toBe(200)
    const data: { success: boolean; scope: string; organizationId: number | null; revokedCount: number } =
      await revokeGlobalRes.json()
    expect(data.success).toBe(true)
    expect(data.scope).toBe('global')
    expect(data.organizationId).toBeNull()
    expect(data.revokedCount).toBeGreaterThanOrEqual(1)

    const remainingSessions = await db.select().from(session)
    expect(remainingSessions.length).toBe(0)
  })
})
