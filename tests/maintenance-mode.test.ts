import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import server from '../src/server'
import { db } from '../src/db'
import { organizations } from '../src/db/schema'
import { sessionHeadersFor } from './helpers/auth'

const superadminHeaders = await sessionHeadersFor(1, 'superadmin')
const org1AdminHeaders = await sessionHeadersFor(1, 'admin')
const org2AdminHeaders = await sessionHeadersFor(2, 'admin')

describe('Global & Per-Tenant Maintenance / Read-Only Mode', () => {
  beforeAll(async () => {
    const orgs = await db.select().from(organizations)
    const now = new Date().toISOString()
    if (!orgs.some((o) => o.id === 1)) {
      await db.insert(organizations).values({ id: 1, name: 'Org Satu', slug: 'org-satu', createdAt: now })
    }
    if (!orgs.some((o) => o.id === 2)) {
      await db.insert(organizations).values({ id: 2, name: 'Org Dua', slug: 'org-dua', createdAt: now })
    }

    // Ensure clean state before tests
    await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'global', enabled: false }),
      })
    )
    await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'tenant', organizationId: 1, enabled: false }),
      })
    )
  })

  afterAll(async () => {
    await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'global', enabled: false }),
      })
    )
    await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'tenant', organizationId: 1, enabled: false }),
      })
    )
  })

  it('allows mutations when maintenance mode is inactive', async () => {
    const statusRes = await server.fetch(new Request('http://localhost:3001/api/maintenance/status'))
    expect(statusRes.status).toBe(200)
    const statusData = (await statusRes.json()) as { active: boolean }
    expect(statusData.active).toBe(false)
  })

  it('rejects mutating requests with HTTP 503 when global maintenance mode is active, while allowing GET and Superadmin', async () => {
    const enableRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'global',
          enabled: true,
          reason: 'Pemeliharaan database darurat',
        }),
      })
    )
    expect(enableRes.status).toBe(200)

    // GET remains allowed
    const getRes = await server.fetch(
      new Request('http://localhost:3001/api/jobs', {
        headers: org1AdminHeaders,
      })
    )
    expect(getRes.status).toBe(200)

    // POST mutation is rejected with 503
    const postRes = await server.fetch(
      new Request('http://localhost:3001/api/jobs', {
        method: 'POST',
        headers: { ...org1AdminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Blocked Job', location: 'Jakarta' }),
      })
    )
    expect(postRes.status).toBe(503)
    const postBody = (await postRes.json()) as { maintenance: boolean; scope: string; reason: string }
    expect(postBody.maintenance).toBe(true)
    expect(postBody.scope).toBe('global')
    expect(postBody.reason).toBe('Pemeliharaan database darurat')

    // Superadmin can still disable global maintenance mode
    const disableRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'global', enabled: false }),
      })
    )
    expect(disableRes.status).toBe(200)
  })

  it('isolates per-tenant maintenance mode to the targeted organization', async () => {
    const enableTenantRes = await server.fetch(
      new Request('http://localhost:3001/api/superadmin/maintenance', {
        method: 'POST',
        headers: { ...superadminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'tenant',
          organizationId: 1,
          enabled: true,
          reason: 'Audit tenant 1',
        }),
      })
    )
    expect(enableTenantRes.status).toBe(200)

    // Org 1 mutation is rejected with 503
    const org1Post = await server.fetch(
      new Request('http://localhost:3001/api/jobs', {
        method: 'POST',
        headers: { ...org1AdminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Blocked Tenant 1 Job', location: 'Jakarta' }),
      })
    )
    expect(org1Post.status).toBe(503)

    // Org 2 mutation is NOT blocked by Org 1 maintenance mode
    const org2Post = await server.fetch(
      new Request('http://localhost:3001/api/jobs', {
        method: 'POST',
        headers: { ...org2AdminHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Allowed Tenant 2 Job', location: 'Bandung' }),
      })
    )
    expect(org2Post.status).not.toBe(503)
  })
})
