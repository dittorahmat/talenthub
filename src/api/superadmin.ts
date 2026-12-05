import { Hono } from 'hono'
import { db } from '../db'
import { organizations, creditWallets, user, inboxItems, creditTransactions, session } from '../db/schema'
import { eq, desc, inArray } from 'drizzle-orm'
import { addCredit, CreditTransactionType } from '../services/walletService'
import { getSessionFromRequest } from './auth'
import {
  listMaintenanceFlags,
  setGlobalMaintenance,
  setTenantMaintenance,
} from '../services/maintenanceService'

export const superadminRouter = new Hono()

/**
 * Strict role guard: only users with role 'superadmin' can access superadmin APIs.
 */
superadminRouter.use('*', async (c, next) => {
  const auth = await getSessionFromRequest(c)
  if (!auth || auth.user.role !== 'superadmin') {
    return c.json({ error: 'Forbidden: Superadmin access required' }, 403)
  }

  await next()
})

// 1. GET /api/superadmin/overview
superadminRouter.get('/overview', async (c) => {
  try {
    const orgs = await db.select().from(organizations)
    const wallets = await db.select().from(creditWallets)
    const users = await db.select().from(user)
    const recentQueues = await db.select().from(inboxItems).orderBy(desc(inboxItems.createdAt)).limit(10)
    const recentAuditLogs = await db.select().from(creditTransactions).orderBy(desc(creditTransactions.createdAt)).limit(15)

    const enrichedOrgs = orgs.map((org) => {
      const wallet = wallets.find((w) => w.organizationId === org.id)
      const orgUsers = users.filter((u) => u.organizationId === org.id)
      return {
        ...org,
        balance: wallet ? wallet.balance : 0,
        userCount: orgUsers.length,
      }
    })

    const enrichedAudits = recentAuditLogs.map((tx) => {
      const org = orgs.find((o) => o.id === tx.organizationId)
      return {
        ...tx,
        organizationName: org ? org.name : `Org #${tx.organizationId}`
      }
    })

    return c.json({
      organizations: enrichedOrgs,
      totalTenants: orgs.length,
      totalUsers: users.length,
      recentBatches: recentQueues,
      recentAuditLogs: enrichedAudits,
    })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500)
  }
})

// 2. POST /api/superadmin/inject-credit
superadminRouter.post('/inject-credit', async (c) => {
  try {
    const body = await c.req.json()
    const { organizationId, amount, note } = body

    if (!organizationId || !amount || typeof amount !== 'number') {
      return c.json({ error: 'organizationId dan amount (number) wajib diisi' }, 400)
    }

    const orgList = await db.select().from(organizations).where(eq(organizations.id, organizationId))
    const org = orgList[0]
    if (!org) {
      return c.json({ error: 'Organization tidak ditemukan' }, 404)
    }

    // Strongly-typed domain ledger transaction (no 'as any')
    const result = await addCredit(
      organizationId,
      amount,
      'SUPERADMIN_ADJUSTMENT',
      note || `Manual credit adjustment by Superadmin (+${amount} credits)`
    )

    return c.json({
      success: true,
      message: `Berhasil menambahkan ${amount} kredit ke organisasi ${org.name}`,
      wallet: {
        organizationId,
        balance: result.newBalance,
      },
      transaction: result.transaction,
    })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500)
  }
})

// 3. GET /api/superadmin/maintenance
superadminRouter.get('/maintenance', async (c) => {
  try {
    const flags = await listMaintenanceFlags()
    const globalFlag = flags.find((f) => f.scope === 'global') ?? null
    const tenantFlags = flags.filter((f) => f.scope === 'tenant')
    return c.json({
      global: {
        enabled: Boolean(globalFlag?.enabled),
        reason: globalFlag?.reason ?? null,
        updatedAt: globalFlag?.updatedAt ?? null,
      },
      tenants: tenantFlags.map((f) => ({
        organizationId: f.organizationId,
        enabled: Boolean(f.enabled),
        reason: f.reason ?? null,
        updatedAt: f.updatedAt,
      })),
    })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500)
  }
})

// 4. POST /api/superadmin/sessions/revoke
superadminRouter.post('/sessions/revoke', async (c) => {
  try {
    const auth = await getSessionFromRequest(c)
    const body = (await c.req.json().catch(() => ({}))) as { organizationId?: number | null }
    const rawOrgId = body?.organizationId

    if (rawOrgId !== undefined && rawOrgId !== null) {
      if (typeof rawOrgId !== 'number' || !Number.isInteger(rawOrgId) || rawOrgId <= 0) {
        return c.json({ error: 'organizationId harus berupa bilangan bulat positif' }, 400)
      }

      const orgList = await db.select().from(organizations).where(eq(organizations.id, rawOrgId))
      const org = orgList[0]
      if (!org) {
        return c.json({ error: 'Organization tidak ditemukan' }, 404)
      }

      const orgUsers = await db.select({ id: user.id }).from(user).where(eq(user.organizationId, rawOrgId))
      const userIds = orgUsers.map((u) => u.id)

      let revokedCount = 0
      if (userIds.length > 0) {
        const deleted = await db
          .delete(session)
          .where(inArray(session.userId, userIds))
          .returning({ id: session.id })
        revokedCount = deleted.length
      }

      console.info(
        `[AUDIT] SUPERADMIN_SESSION_REVOKE scope=tenant organizationId=${rawOrgId} revokedCount=${revokedCount} actorUserId=${auth?.user.id ?? 'unknown'}`
      )

      return c.json({
        success: true,
        scope: 'tenant' as const,
        organizationId: rawOrgId,
        revokedCount,
        message: `Berhasil mencabut ${revokedCount} sesi aktif untuk organisasi ${org.name}`,
      })
    }

    const deleted = await db.delete(session).returning({ id: session.id })
    const revokedCount = deleted.length

    console.info(
      `[AUDIT] SUPERADMIN_SESSION_REVOKE scope=global organizationId=null revokedCount=${revokedCount} actorUserId=${auth?.user.id ?? 'unknown'}`
    )

    return c.json({
      success: true,
      scope: 'global' as const,
      organizationId: null,
      revokedCount,
      message: `Berhasil mencabut seluruh ${revokedCount} sesi aktif secara global`,
    })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500)
  }
})
// 5. POST /api/superadmin/maintenance
superadminRouter.post('/maintenance', async (c) => {
  try {
    const auth = await getSessionFromRequest(c)
    const body = await c.req.json()
    const { scope, organizationId, enabled, reason } = body as {
      scope?: 'global' | 'tenant'
      organizationId?: number
      enabled?: boolean
      reason?: string
    }

    if (scope !== 'global' && scope !== 'tenant') {
      return c.json({ error: 'scope harus "global" atau "tenant"' }, 400)
    }
    if (typeof enabled !== 'boolean') {
      return c.json({ error: 'enabled (boolean) wajib diisi' }, 400)
    }

    if (scope === 'global') {
      const status = await setGlobalMaintenance(enabled, reason ?? null, auth?.user.email ?? null)
      return c.json({ success: true, status })
    }

    if (!organizationId || typeof organizationId !== 'number') {
      return c.json({ error: 'organizationId (number) wajib diisi untuk scope tenant' }, 400)
    }

    const orgList = await db.select().from(organizations).where(eq(organizations.id, organizationId))
    if (orgList.length === 0) {
      return c.json({ error: 'Organization tidak ditemukan' }, 404)
    }

    const status = await setTenantMaintenance(organizationId, enabled, reason ?? null, auth?.user.email ?? null)
    return c.json({ success: true, status })
  } catch (err: unknown) {
    return c.json({ error: err instanceof Error ? err.message : 'Internal server error' }, 500)
  }
})
