import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { maintenanceFlags } from '../db/schema'

export type MaintenanceScope = 'global' | 'tenant'

export interface MaintenanceStatus {
  active: boolean
  scope: MaintenanceScope | null
  reason: string | null
  globalEnabled: boolean
  globalReason: string | null
  tenantEnabled: boolean
  tenantReason: string | null
}

export async function getMaintenanceStatus(organizationId?: number | null): Promise<MaintenanceStatus> {
  const rows = await db.select().from(maintenanceFlags)

  const globalRow = rows.find((r) => r.scope === 'global')
  const globalEnabled = Boolean(globalRow?.enabled)
  const globalReason = globalRow?.reason ?? null

  const tenantRow =
    organizationId && organizationId > 0
      ? rows.find((r) => r.scope === 'tenant' && r.organizationId === organizationId)
      : undefined
  const tenantEnabled = Boolean(tenantRow?.enabled)
  const tenantReason = tenantRow?.reason ?? null

  if (globalEnabled) {
    return {
      active: true,
      scope: 'global',
      reason: globalReason,
      globalEnabled,
      globalReason,
      tenantEnabled,
      tenantReason,
    }
  }

  if (tenantEnabled) {
    return {
      active: true,
      scope: 'tenant',
      reason: tenantReason,
      globalEnabled,
      globalReason,
      tenantEnabled,
      tenantReason,
    }
  }

  return {
    active: false,
    scope: null,
    reason: null,
    globalEnabled,
    globalReason,
    tenantEnabled,
    tenantReason,
  }
}

export async function listMaintenanceFlags() {
  return db.select().from(maintenanceFlags)
}

export async function setGlobalMaintenance(
  enabled: boolean,
  reason?: string | null,
  updatedBy?: string | null
) {
  const now = new Date().toISOString()
  const existing = await db
    .select()
    .from(maintenanceFlags)
    .where(eq(maintenanceFlags.scope, 'global'))

  if (existing.length > 0) {
    await db
      .update(maintenanceFlags)
      .set({
        enabled,
        reason: reason ?? null,
        updatedBy: updatedBy ?? null,
        updatedAt: now,
      })
      .where(eq(maintenanceFlags.id, existing[0].id))
  } else {
    await db.insert(maintenanceFlags).values({
      scope: 'global',
      organizationId: null,
      enabled,
      reason: reason ?? null,
      updatedBy: updatedBy ?? null,
      updatedAt: now,
    })
  }

  return getMaintenanceStatus(null)
}

export async function setTenantMaintenance(
  organizationId: number,
  enabled: boolean,
  reason?: string | null,
  updatedBy?: string | null
) {
  const now = new Date().toISOString()
  const existing = await db
    .select()
    .from(maintenanceFlags)
    .where(
      and(
        eq(maintenanceFlags.scope, 'tenant'),
        eq(maintenanceFlags.organizationId, organizationId)
      )
    )

  if (existing.length > 0) {
    await db
      .update(maintenanceFlags)
      .set({
        enabled,
        reason: reason ?? null,
        updatedBy: updatedBy ?? null,
        updatedAt: now,
      })
      .where(eq(maintenanceFlags.id, existing[0].id))
  } else {
    await db.insert(maintenanceFlags).values({
      scope: 'tenant',
      organizationId,
      enabled,
      reason: reason ?? null,
      updatedBy: updatedBy ?? null,
      updatedAt: now,
    })
  }

  return getMaintenanceStatus(organizationId)
}
