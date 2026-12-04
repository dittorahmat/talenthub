import { db } from '../db'
import { dataAccessAuditLogs } from '../db/schema'

export type AuditActorType = 'USER' | 'PUBLIC_SHARE' | 'SYSTEM'

export type AuditAction =
  | 'CONSENT_RECORDED'
  | 'VIEW_DETAIL'
  | 'VIEW_RESUME'
  | 'EXPORT_SUMMARY'
  | 'SHARE_LINK_CREATED'
  | 'SHARE_LINK_ACCESSED'
  | 'ANONYMIZED'

export interface RecordAuditLogInput {
  organizationId: number
  applicantId: number
  actorType: AuditActorType
  actorId?: string | null
  action: AuditAction
  metadata?: string | null
}

/**
 * Records a UU PDP data access or consent audit event asynchronously to D1.
 */
export async function recordDataAccessAuditLog(input: RecordAuditLogInput): Promise<void> {
  await db.insert(dataAccessAuditLogs).values({
    organizationId: input.organizationId,
    applicantId: input.applicantId,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    action: input.action,
    metadata: input.metadata ?? null,
    createdAt: new Date().toISOString(),
  })
}
