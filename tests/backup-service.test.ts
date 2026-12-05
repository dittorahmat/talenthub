import { describe, it, expect } from 'bun:test'
import {
  runDailyD1Backup,
  pruneExpiredBackups,
  isBackupExpired,
  type BackupPayload,
} from '../src/services/backup'
import worker, { type Env } from '../src/worker'

interface StoredObject {
  key: string
  body: string
  uploaded: Date
}

function createMockR2Bucket(initialObjects: StoredObject[] = []): {
  bucket: R2Bucket
  store: Map<string, StoredObject>
} {
  const store = new Map<string, StoredObject>()
  for (const obj of initialObjects) {
    store.set(obj.key, obj)
  }

  const bucket = {
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView | Blob | ReadableStream | null) {
      const body = typeof value === 'string' ? value : ''
      store.set(key, { key, body, uploaded: new Date() })
      return { key } as unknown as R2Object
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? ''
      const matching = Array.from(store.values())
        .filter((obj) => obj.key.startsWith(prefix))
        .map((obj) => ({
          key: obj.key,
          uploaded: obj.uploaded,
        })) as unknown as R2Object[]

      return {
        objects: matching,
        truncated: false,
        delimitedPrefixes: [],
      } as unknown as R2Objects
    },
    async delete(keys: string | string[]) {
      const keyList = Array.isArray(keys) ? keys : [keys]
      for (const k of keyList) {
        store.delete(k)
      }
    },
  } as unknown as R2Bucket

  return { bucket, store }
}

describe('Scheduled D1 Backup Service', () => {
  it('exports core D1 tables to R2 with YYYY-MM-DD prefix', async () => {
    const { bucket, store } = createMockR2Bucket()
    const now = new Date('2026-12-05T02:00:00.000Z')

    const result = await runDailyD1Backup(bucket, now)

    expect(result.key).toBe('backups/2026-12-05/d1-backup.json')
    expect(result.datePrefix).toBe('2026-12-05')
    expect(result.deletedKeys).toEqual([])

    const stored = store.get('backups/2026-12-05/d1-backup.json')
    expect(stored).toBeDefined()

    const parsed = JSON.parse(stored!.body) as BackupPayload
    expect(parsed.version).toBe(1)
    expect(parsed.datePrefix).toBe('2026-12-05')
    expect(parsed.createdAt).toBe('2026-12-05T02:00:00.000Z')
    expect(Array.isArray(parsed.tables.organizations)).toBe(true)
    expect(Array.isArray(parsed.tables.jobs)).toBe(true)
    expect(Array.isArray(parsed.tables.applicants)).toBe(true)
    expect(Array.isArray(parsed.tables.credit_wallets)).toBe(true)
    expect(Array.isArray(parsed.tables.credit_transactions)).toBe(true)
    expect(Array.isArray(parsed.tables.assessments)).toBe(true)
  })

  it('prunes backups older than 30 days and keeps recent backups', async () => {
    const now = new Date('2026-12-05T02:00:00.000Z')
    const { bucket, store } = createMockR2Bucket([
      {
        key: 'backups/2026-10-30/d1-backup.json',
        body: '{}',
        uploaded: new Date('2026-10-30T02:00:00.000Z'),
      },
      {
        key: 'backups/2026-11-04/d1-backup.json',
        body: '{}',
        uploaded: new Date('2026-11-04T02:00:00.000Z'),
      },
      {
        key: 'backups/2026-11-10/d1-backup.json',
        body: '{}',
        uploaded: new Date('2026-11-10T02:00:00.000Z'),
      },
      {
        key: 'backups/2026-12-04/d1-backup.json',
        body: '{}',
        uploaded: new Date('2026-12-04T02:00:00.000Z'),
      },
    ])

    const deleted = await pruneExpiredBackups(bucket, now, 30)

    expect(deleted).toEqual([
      'backups/2026-10-30/d1-backup.json',
      'backups/2026-11-04/d1-backup.json',
    ])
    expect(store.has('backups/2026-10-30/d1-backup.json')).toBe(false)
    expect(store.has('backups/2026-11-04/d1-backup.json')).toBe(false)
    expect(store.has('backups/2026-11-10/d1-backup.json')).toBe(true)
    expect(store.has('backups/2026-12-04/d1-backup.json')).toBe(true)
  })

  it('correctly evaluates expiration boundary at 30 days', () => {
    const cutoff = new Date('2026-11-05T02:00:00.000Z')
    expect(isBackupExpired('backups/2026-11-04/d1-backup.json', undefined, cutoff)).toBe(true)
    expect(isBackupExpired('backups/2026-11-06/d1-backup.json', undefined, cutoff)).toBe(false)
  })

  it('executes backup via Worker scheduled() handler', async () => {
    const { bucket, store } = createMockR2Bucket()
    const scheduledTime = new Date('2026-12-05T02:00:00.000Z').getTime()

    const mockEvent = {
      cron: '0 2 * * *',
      scheduledTime,
      noRetry: () => {},
    } as unknown as ScheduledEvent

    const mockEnv = {
      BACKUP_STORAGE: bucket,
    } as unknown as Env

    const mockCtx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext

    await worker.scheduled(mockEvent, mockEnv, mockCtx)

    expect(store.has('backups/2026-12-05/d1-backup.json')).toBe(true)
  })
})
