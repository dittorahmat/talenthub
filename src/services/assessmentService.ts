import crypto from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db } from '../db'
import { assessments, assessmentAttempts } from '../db/schema'

/**
 * Checks if a job has an active Assessment with autoTriggerMinScore configured
 * and creates a PENDING AssessmentAttempt with a CSPRNG token if the applicant's
 * screeningScore meets the threshold and no attempt exists yet.
 */
export async function maybeAutoTriggerAssessment(
  orgId: number,
  jobId: number,
  applicantId: number,
  screeningScore: number,
) {
  const assessmentRows = await db
    .select()
    .from(assessments)
    .where(
      and(
        eq(assessments.organizationId, orgId),
        eq(assessments.jobId, jobId),
        eq(assessments.isActive, 1),
      ),
    )

  const assessment = assessmentRows[0]
  if (!assessment || assessment.autoTriggerMinScore === null) {
    return null
  }

  if (screeningScore < assessment.autoTriggerMinScore) {
    return null
  }

  const existingAttempts = await db
    .select({ id: assessmentAttempts.id })
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.organizationId, orgId),
        eq(assessmentAttempts.assessmentId, assessment.id),
        eq(assessmentAttempts.applicantId, applicantId),
      ),
    )

  if (existingAttempts.length > 0) {
    return null
  }

  const token = crypto.randomBytes(16).toString('hex')
  const now = new Date().toISOString()

  const insertedRows = await db
    .insert(assessmentAttempts)
    .values({
      organizationId: orgId,
      assessmentId: assessment.id,
      applicantId,
      token,
      status: 'PENDING',
      createdAt: now,
    })
    .returning()

  return insertedRows[0] ?? null
}

export function parseAssessmentOptions(optionsJson: string): string[] {
  try {
    const parsed = JSON.parse(optionsJson)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export async function createPendingAssessmentAttempt(
  orgId: number,
  assessmentId: number,
  applicantId: number,
) {
  const token = crypto.randomBytes(16).toString('hex')
  const now = new Date().toISOString()

  const [inserted] = await db
    .insert(assessmentAttempts)
    .values({
      organizationId: orgId,
      assessmentId,
      applicantId,
      token,
      status: 'PENDING',
      createdAt: now,
    })
    .returning()

  return inserted
}
