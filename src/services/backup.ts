import { db } from '../db'
import {
  organizations,
  jobs,
  applicants,
  notes,
  activities,
  inboxItems,
  jobKnockouts,
  creditWallets,
  creditTransactions,
  paymentInvoices,
  outreachTemplates,
  candidateScorecards,
  candidateNotes,
  dataAccessAuditLogs,
  assessments,
  assessmentQuestions,
  assessmentAttempts,
} from '../db/schema'

export const BACKUP_PREFIX = 'backups/'
export const BACKUP_RETENTION_DAYS = 30

export interface BackupPayload {
  version: 1
  createdAt: string
  datePrefix: string
  tables: Record<string, unknown[]>
}

export interface BackupResult {
  key: string
  datePrefix: string
  tableCounts: Record<string, number>
  deletedKeys: string[]
}

const DATE_KEY_PATTERN = /^backups\/(\d{4}-\d{2}-\d{2})\//

/**
 * Formats a Date into a UTC YYYY-MM-DD date prefix.
 */
export function formatBackupDatePrefix(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * Exports core D1 tables asynchronously and returns a structured backup payload.
 */
export async function exportCoreTables(now: Date = new Date()): Promise<BackupPayload> {
  const [
    orgRows,
    jobRows,
    applicantRows,
    noteRows,
    activityRows,
    inboxRows,
    knockoutRows,
    walletRows,
    transactionRows,
    invoiceRows,
    templateRows,
    scorecardRows,
    candidateNoteRows,
    auditLogRows,
    assessmentRows,
    questionRows,
    attemptRows,
  ] = await Promise.all([
    db.select().from(organizations),
    db.select().from(jobs),
    db.select().from(applicants),
    db.select().from(notes),
    db.select().from(activities),
    db.select().from(inboxItems),
    db.select().from(jobKnockouts),
    db.select().from(creditWallets),
    db.select().from(creditTransactions),
    db.select().from(paymentInvoices),
    db.select().from(outreachTemplates),
    db.select().from(candidateScorecards),
    db.select().from(candidateNotes),
    db.select().from(dataAccessAuditLogs),
    db.select().from(assessments),
    db.select().from(assessmentQuestions),
    db.select().from(assessmentAttempts),
  ])

  return {
    version: 1,
    createdAt: now.toISOString(),
    datePrefix: formatBackupDatePrefix(now),
    tables: {
      organizations: orgRows,
      jobs: jobRows,
      applicants: applicantRows,
      notes: noteRows,
      activities: activityRows,
      inbox_items: inboxRows,
      job_knockouts: knockoutRows,
      credit_wallets: walletRows,
      credit_transactions: transactionRows,
      payment_invoices: invoiceRows,
      outreach_templates: templateRows,
      candidate_scorecards: scorecardRows,
      candidate_notes: candidateNoteRows,
      data_access_audit_logs: auditLogRows,
      assessments: assessmentRows,
      assessment_questions: questionRows,
      assessment_attempts: attemptRows,
    },
  }
}

/**
 * Determines whether a backup object is older than the retention window.
 */
export function isBackupExpired(key: string, uploaded: Date | undefined, cutoffDate: Date): boolean {
  const match = DATE_KEY_PATTERN.exec(key)
  if (match) {
    const keyDate = new Date(`${match[1]}T00:00:00.000Z`)
    if (!Number.isNaN(keyDate.getTime())) {
      return keyDate < cutoffDate
    }
  }
  if (uploaded) {
    return uploaded < cutoffDate
  }
  return false
}

/**
 * Deletes backup objects in R2 older than `retentionDays` (default 30 days).
 */
export async function pruneExpiredBackups(
  bucket: R2Bucket,
  now: Date = new Date(),
  retentionDays: number = BACKUP_RETENTION_DAYS,
): Promise<string[]> {
  const cutoffDate = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  const expiredKeys: string[] = []
  let cursor: string | undefined

  do {
    const listed = await bucket.list({ prefix: BACKUP_PREFIX, cursor })
    for (const obj of listed.objects) {
      if (isBackupExpired(obj.key, obj.uploaded, cutoffDate)) {
        expiredKeys.push(obj.key)
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined
  } while (cursor)

  if (expiredKeys.length > 0) {
    await bucket.delete(expiredKeys)
  }

  return expiredKeys
}

/**
 * Runs the daily D1 backup to the isolated R2 backup bucket and prunes backups older than 30 days.
 */
export async function runDailyD1Backup(
  bucket: R2Bucket,
  now: Date = new Date(),
): Promise<BackupResult> {
  const payload = await exportCoreTables(now)
  const key = `${BACKUP_PREFIX}${payload.datePrefix}/d1-backup.json`

  await bucket.put(key, JSON.stringify(payload), {
    httpMetadata: {
      contentType: 'application/json',
    },
    customMetadata: {
      datePrefix: payload.datePrefix,
      createdAt: payload.createdAt,
    },
  })

  const deletedKeys = await pruneExpiredBackups(bucket, now, BACKUP_RETENTION_DAYS)

  const tableCounts: Record<string, number> = {}
  for (const [tableName, rows] of Object.entries(payload.tables)) {
    tableCounts[tableName] = rows.length
  }

  return {
    key,
    datePrefix: payload.datePrefix,
    tableCounts,
    deletedKeys,
  }
}
