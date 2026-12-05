import { createMiddleware } from 'hono/factory'
import { getMaintenanceStatus } from '../services/maintenanceService'
import type { OrgEnv } from './orgContext'

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function isExemptFromMaintenance(path: string): boolean {
  return (
    path.startsWith('/api/superadmin') ||
    path.startsWith('/api/auth')
  )
}

/**
 * Rejects mutating requests (POST, PUT, PATCH, DELETE) with HTTP 503
 * when global or per-tenant maintenance mode is active.
 * Superadmin and auth endpoints remain accessible so operators can sign in
 * and disable maintenance mode.
 */
export const maintenanceMiddleware = createMiddleware<OrgEnv>(async (c, next) => {
  if (!MUTATION_METHODS.has(c.req.method.toUpperCase())) {
    await next()
    return
  }

  if (isExemptFromMaintenance(c.req.path)) {
    await next()
    return
  }

  const orgId = c.get('orgId')
  const status = await getMaintenanceStatus(typeof orgId === 'number' ? orgId : null)

  if (status.active) {
    return c.json(
      {
        error: 'Service Unavailable: Sistem sedang dalam mode pemeliharaan (read-only).',
        maintenance: true,
        scope: status.scope,
        reason: status.reason,
      },
      503
    )
  }

  await next()
})
