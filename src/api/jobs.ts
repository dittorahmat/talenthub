import { Hono } from 'hono'
import { db } from '../db'
import { jobs, applicants } from '../db/schema'
import { eq, and, isNull } from 'drizzle-orm'
import { OrgEnv, requireTenant } from '../middleware/orgContext'
import { BatchQueueService } from '../services/batchQueueService'
import { parsePipelineStages } from '../utils/pipelineStages'
import { reserveCredit, commitCredit, refundCredit } from '../services/walletService'
import { evaluateResume } from '../services/aiScreeningService'

export const jobsRouter = new Hono<OrgEnv>()

jobsRouter.get('/', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const allJobs = await db.select().from(jobs).where(eq(jobs.organizationId, orgId)).all()
    const allApplicants = await db.select().from(applicants).where(eq(applicants.organizationId, orgId)).all()

    const jobsWithCounts = allJobs.map(job => {
      const jobApplicants = allApplicants.filter(a => a.jobId === job.id)
      const parsedStages = parsePipelineStages(job.pipelineStages)
      return {
        id: job.id,
        organization_id: job.organizationId,
        title: job.title,
        location: job.location,
        remote: job.remote,
        posted_at: job.postedAt,
        pipeline_stages: parsedStages,
        auto_screen_public: Boolean(job.autoScreenPublic),
        daily_public_screening_cap: job.dailyPublicScreeningCap,
        applicantCount: jobApplicants.length
      }
    })

    return c.json(jobsWithCounts)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

jobsRouter.post('/', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const body = await c.req.json()
    const { title, location, remote, posted_at } = body
    if (!title || !location) {
      return c.json({ error: 'Title and location are required' }, 400)
    }

    const postedAtDate = posted_at || new Date().toISOString().split('T')[0]
    let serializedStages: string | null = null
    if (body.pipeline_stages && Array.isArray(body.pipeline_stages)) {
      serializedStages = JSON.stringify(body.pipeline_stages)
    }

    const inserted = await db.insert(jobs).values({
      organizationId: orgId,
      title,
      location,
      remote: remote || 'No',
      postedAt: postedAtDate,
      pipelineStages: serializedStages,
      autoScreenPublic: body.auto_screen_public ? true : false,
      dailyPublicScreeningCap: typeof body.daily_public_screening_cap === 'number' ? body.daily_public_screening_cap : 20,
    }).returning().get()

    const parsedStages = parsePipelineStages(inserted.pipelineStages)

    return c.json({
      id: inserted.id,
      organization_id: inserted.organizationId,
      title: inserted.title,
      location: inserted.location,
      remote: inserted.remote,
      posted_at: inserted.postedAt,
      pipeline_stages: parsedStages,
      auto_screen_public: Boolean(inserted.autoScreenPublic),
      daily_public_screening_cap: inserted.dailyPublicScreeningCap,
      applicantCount: 0
    }, 201)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

jobsRouter.put('/:id', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const id = parseInt(c.req.param('id'))
    if (isNaN(id)) return c.notFound()

    const existing = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId)))
    if (!existing[0]) return c.notFound()

    const body = await c.req.json().catch(() => ({}))
    const updateData: Partial<typeof jobs.$inferInsert> = {}

    if (body.title && typeof body.title === 'string') updateData.title = body.title.trim()
    if (body.location && typeof body.location === 'string') updateData.location = body.location.trim()
    if (body.remote) updateData.remote = body.remote
    if (body.pipeline_stages !== undefined) {
      updateData.pipelineStages = Array.isArray(body.pipeline_stages) ? JSON.stringify(body.pipeline_stages) : null
    }
    if (body.auto_screen_public !== undefined) {
      updateData.autoScreenPublic = Boolean(body.auto_screen_public)
    }
    if (typeof body.daily_public_screening_cap === 'number') {
      updateData.dailyPublicScreeningCap = body.daily_public_screening_cap
    }

    const updated = await db
      .update(jobs)
      .set(updateData)
      .where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId)))
      .returning()

    const job = updated[0]
    const parsedStages = parsePipelineStages(job.pipelineStages)

    return c.json({
      id: job.id,
      organization_id: job.organizationId,
      title: job.title,
      location: job.location,
      remote: job.remote,
      posted_at: job.postedAt,
      pipeline_stages: parsedStages,
      auto_screen_public: Boolean(job.autoScreenPublic),
      daily_public_screening_cap: job.dailyPublicScreeningCap,
    })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

jobsRouter.delete('/:id', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const id = parseInt(c.req.param('id'))
    if (isNaN(id)) return c.notFound()

    const job = await db.select().from(jobs).where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId))).get()
    if (!job) return c.notFound()

    await BatchQueueService.deleteJobDocuments(id)
    await db.delete(jobs).where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId)))
    return c.json({ success: true, id })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

jobsRouter.get('/:id', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const id = parseInt(c.req.param('id'))
    if (isNaN(id)) return c.notFound()

    const job = await db.select().from(jobs).where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId))).get()
    if (!job) return c.notFound()

    const jobApplicants = await db.select().from(applicants).where(and(eq(applicants.jobId, id), eq(applicants.organizationId, orgId))).all()

    const mappedApplicants = jobApplicants.map(a => {
      const ap = a as any
      return {
        id: a.id,
        organization_id: a.organizationId,
        job_id: a.jobId,
        name: a.name,
        email: a.email,
        phone: a.phone,
        source: a.source,
        status: a.status,
        resume_filename: a.resumeFilename,
        resume_keywords: a.resumeKeywords,
        created_at: a.createdAt,
        screening_status: ap.screeningStatus ?? 'pending',
        screening_summary: ap.screeningSummary ?? null,
        screening_score: ap.screeningScore ?? null,
        screening_band: ap.screeningBand ?? null,
        screening_verdict: ap.screeningVerdict ?? null,
        screening_matched: ap.screeningMatched ? ap.screeningMatched.split(', ').filter(Boolean) : [],
        screening_missing: ap.screeningMissing ? ap.screeningMissing.split(', ').filter(Boolean) : [],
        screening_exp_years: ap.screeningExpYears ?? null,
      }
    })

    const parsedStages = parsePipelineStages(job.pipelineStages)

    return c.json({
      id: job.id,
      organization_id: job.organizationId,
      title: job.title,
      location: job.location,
      remote: job.remote,
      posted_at: job.postedAt,
      pipeline_stages: parsedStages,
      auto_screen_public: Boolean(job.autoScreenPublic),
      daily_public_screening_cap: job.dailyPublicScreeningCap,
      applicantCount: jobApplicants.length,
      applicants: mappedApplicants
    })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

function parseSkillList(raw: string | null | undefined): string[] {
  if (!raw) return []
  const trimmed = raw.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean)
      }
    } catch {
      // Fallback to comma-separated parsing
    }
  }
  return trimmed.split(',').map((s) => s.trim()).filter(Boolean)
}

jobsRouter.get('/:id/talent-pool', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const id = parseInt(c.req.param('id'))
    if (isNaN(id)) return c.notFound()

    const targetJobRows = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId)))
    const targetJob = targetJobRows[0]
    if (!targetJob) return c.notFound()

    const orgJobs = await db
      .select()
      .from(jobs)
      .where(eq(jobs.organizationId, orgId))
    const jobTitleById = new Map<number, string>(orgJobs.map((j) => [j.id, j.title]))

    const orgApplicants = await db
      .select()
      .from(applicants)
      .where(and(eq(applicants.organizationId, orgId), isNull(applicants.anonymizedAt)))

    const existingEmails = new Set(
      orgApplicants
        .filter((a) => a.jobId === id)
        .map((a) => a.email.trim().toLowerCase())
    )

    const targetTokens = targetJob.title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2)

    const bestByEmail = new Map<string, {
      id: number
      name: string
      email: string
      previousJobId: number
      previousJobTitle: string
      matchedSkills: string[]
      relevanceScore: number
      screeningScore: number | null
      screeningBand: string | null
    }>()

    for (const candidate of orgApplicants) {
      if (candidate.jobId === id) continue
      const normalizedEmail = candidate.email.trim().toLowerCase()
      if (existingEmails.has(normalizedEmail)) continue

      const previousJobTitle = jobTitleById.get(candidate.jobId) ?? 'Previous Role'
      const skills = Array.from(
        new Set([
          ...parseSkillList(candidate.screeningMatched),
          ...parseSkillList(candidate.resumeKeywords),
        ])
      )

      const searchableText = [
        ...skills,
        previousJobTitle,
        candidate.screeningSummary ?? '',
      ]
        .join(' ')
        .toLowerCase()

      const matchedTokens = targetTokens.filter((token) => searchableText.includes(token))
      const tokenScore = targetTokens.length > 0
        ? Math.round((matchedTokens.length / targetTokens.length) * 75)
        : 0
      const screeningBonus = candidate.screeningScore != null
        ? Math.round(candidate.screeningScore * 0.25)
        : 0
      const relevanceScore = Math.min(100, tokenScore + screeningBonus)

      const matchedSkills = skills.filter((skill) =>
        targetTokens.some((token) => skill.toLowerCase().includes(token))
      )
      const displaySkills = matchedSkills.length > 0 ? matchedSkills : skills.slice(0, 5)

      const existing = bestByEmail.get(normalizedEmail)
      if (!existing || relevanceScore > existing.relevanceScore) {
        bestByEmail.set(normalizedEmail, {
          id: candidate.id,
          name: candidate.name,
          email: candidate.email,
          previousJobId: candidate.jobId,
          previousJobTitle,
          matchedSkills: displaySkills,
          relevanceScore,
          screeningScore: candidate.screeningScore ?? null,
          screeningBand: candidate.screeningBand ?? null,
        })
      }
    }

    const sorted = Array.from(bestByEmail.values()).sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore
      return (b.screeningScore ?? 0) - (a.screeningScore ?? 0)
    })

    return c.json(sorted)
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error'
    return c.json({ error: message }, 500)
  }
})

jobsRouter.post('/:id/talent-pool/import', async (c) => {
  try {
    const { orgId } = requireTenant(c)
    const id = parseInt(c.req.param('id'))
    if (isNaN(id)) return c.notFound()

    const body = await c.req.json().catch(() => ({}))
    const sourceApplicantId = Number(body?.sourceApplicantId)
    if (!Number.isInteger(sourceApplicantId) || sourceApplicantId <= 0) {
      return c.json({ error: 'sourceApplicantId wajib diisi' }, 400)
    }

    const targetJobRows = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, id), eq(jobs.organizationId, orgId)))
    const targetJob = targetJobRows[0]
    if (!targetJob) return c.notFound()

    const sourceRows = await db
      .select()
      .from(applicants)
      .where(and(eq(applicants.id, sourceApplicantId), eq(applicants.organizationId, orgId)))
    const sourceApplicant = sourceRows[0]
    if (!sourceApplicant) return c.notFound()

    try {
      await reserveCredit(orgId, 1, `Impor & Skor Ulang Talent Pool: ${sourceApplicant.name} -> ${targetJob.title}`)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Saldo kredit tidak mencukupi'
      return c.json({ error: msg }, 402)
    }

    const now = new Date().toISOString()
    const insertedRows = await db
      .insert(applicants)
      .values({
        organizationId: orgId,
        jobId: targetJob.id,
        sourceApplicantId: sourceApplicant.id,
        name: sourceApplicant.name,
        email: sourceApplicant.email,
        phone: sourceApplicant.phone,
        resumeUrl: sourceApplicant.resumeUrl,
        resumePath: sourceApplicant.resumePath,
        resumeFilename: sourceApplicant.resumeFilename,
        resumeKeywords: sourceApplicant.resumeKeywords,
        source: 'Talent Pool',
        status: 'Applied',
        screeningStatus: 'processing',
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const createdApplicant = insertedRows[0]

    try {
      const syntheticText = [
        sourceApplicant.name,
        sourceApplicant.resumeKeywords ?? '',
        sourceApplicant.screeningMatched ?? '',
        sourceApplicant.screeningSummary ?? '',
      ]
        .filter(Boolean)
        .join('\n')
      const resumeBuffer = Buffer.from(syntheticText || sourceApplicant.name, 'utf-8')

      const evaluation = await evaluateResume({
        resumeBuffer,
        jobTitle: targetJob.title,
        applicantName: sourceApplicant.name,
      })

      const matchedStr = evaluation.matchedSkills.join(', ') || null
      const missingStr = evaluation.missingSkills.join(', ') || null
      const completionTime = new Date().toISOString()

      const updatedRows = await db
        .update(applicants)
        .set({
          resumeKeywords: matchedStr ?? sourceApplicant.resumeKeywords,
          screeningStatus: 'ready',
          screeningSummary: evaluation.summary,
          screeningScore: evaluation.score,
          screeningBand: evaluation.band,
          screeningVerdict: evaluation.verdict,
          screeningMatched: matchedStr,
          screeningMissing: missingStr,
          screeningExpYears: evaluation.expYears,
          updatedAt: completionTime,
        })
        .where(and(eq(applicants.id, createdApplicant.id), eq(applicants.organizationId, orgId)))
        .returning()

      await commitCredit(
        orgId,
        `talent-pool-import-${createdApplicant.id}`,
        `Settled Talent Pool import: ${sourceApplicant.name} -> ${targetJob.title}`
      )

      return c.json(updatedRows[0] ?? createdApplicant, 201)
    } catch (scoringErr: unknown) {
      await refundCredit(
        orgId,
        1,
        'REFUND',
        `Refund gagal skor ulang Talent Pool: ${sourceApplicant.name}`
      )
      const msg = scoringErr instanceof Error ? scoringErr.message : 'Gagal melakukan skor ulang AI'
      return c.json({ error: msg }, 500)
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to import candidate from talent pool'
    return c.json({ error: message }, 500)
  }
})
