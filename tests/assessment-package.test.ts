import { expect, describe, it } from 'bun:test'
import server from '../src/server'
import { sessionHeadersFor } from './helpers/auth'

describe('Assessment Package Management per Job (Issue #2)', () => {
  it('returns null assessment and empty questions when none configured for a job', async () => {
    const org1Headers = await sessionHeadersFor(1)

    const createJobRes = await server.fetch(new Request('http://localhost:3001/api/jobs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...org1Headers,
      },
      body: JSON.stringify({
        title: 'Backend Engineer (Assessment Test)',
        location: 'Jakarta',
        remote: 'Hybrid',
      }),
    }))
    expect(createJobRes.status).toBe(201)
    const job = await createJobRes.json() as { id: number }

    const getRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      headers: org1Headers,
    }))
    expect(getRes.status).toBe(200)
    const data = await getRes.json() as { assessment: unknown; questions: unknown[] }
    expect(data.assessment).toBeNull()
    expect(data.questions).toEqual([])
  })

  it('creates, updates, and enforces role & tenant guards on job assessment packages', async () => {
    const org1Headers = await sessionHeadersFor(1, 'recruiter')
    const org2Headers = await sessionHeadersFor(2, 'recruiter')

    const createJobRes = await server.fetch(new Request('http://localhost:3001/api/jobs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...org1Headers,
      },
      body: JSON.stringify({
        title: 'Frontend Engineer (Assessment CRUD)',
        location: 'Bandung',
        remote: 'Yes',
      }),
    }))
    expect(createJobRes.status).toBe(201)
    const job = await createJobRes.json() as { id: number }

    // Cross-tenant GET & PUT are blocked
    const crossGetRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      headers: org2Headers,
    }))
    expect(crossGetRes.status).toBe(404)

    // Create assessment package with 2 multiple-choice questions
    const putRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...org1Headers,
      },
      body: JSON.stringify({
        title: 'Tes Teknis React & TypeScript',
        durationMinutes: 45,
        autoTriggerMinScore: 75,
        isActive: true,
        questions: [
          {
            prompt: 'Hook mana yang digunakan untuk memoize nilai komputasi mahal?',
            options: ['useEffect', 'useMemo', 'useRef', 'useState'],
            correctOptionIndex: 1,
            weight: 20,
          },
          {
            prompt: 'Apa fungsi dari key prop pada list React?',
            options: ['Styling CSS', 'Identifikasi elemen saat rekonsiliasi', 'Mengirim data ke server'],
            correctOptionIndex: 1,
            weight: 10,
          },
        ],
      }),
    }))
    expect(putRes.status).toBe(200)
    const saved = await putRes.json() as {
      assessment: { id: number; title: string; durationMinutes: number; autoTriggerMinScore: number | null; isActive: boolean }
      questions: Array<{ prompt: string; options: string[]; correctOptionIndex: number; weight: number; sortOrder: number }>
    }
    expect(saved.assessment.title).toBe('Tes Teknis React & TypeScript')
    expect(saved.assessment.durationMinutes).toBe(45)
    expect(saved.assessment.autoTriggerMinScore).toBe(75)
    expect(saved.assessment.isActive).toBe(true)
    expect(saved.questions.length).toBe(2)
    expect(saved.questions[0].correctOptionIndex).toBe(1)
    expect(saved.questions[1].weight).toBe(10)

    // Update assessment package (toggle inactive, change title, 1 question)
    const updateRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...org1Headers,
      },
      body: JSON.stringify({
        title: 'Tes Teknis React v2',
        durationMinutes: 30,
        autoTriggerMinScore: null,
        isActive: false,
        questions: [
          {
            prompt: 'Apa tipe kembalian useState?',
            options: ['Array tuple [state, setState]', 'Object'],
            correctOptionIndex: 0,
            weight: 15,
          },
        ],
      }),
    }))
    expect(updateRes.status).toBe(200)

    const verifyRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      headers: org1Headers,
    }))
    expect(verifyRes.status).toBe(200)
    const verified = await verifyRes.json() as typeof saved
    expect(verified.assessment.title).toBe('Tes Teknis React v2')
    expect(verified.assessment.isActive).toBe(false)
    expect(verified.assessment.autoTriggerMinScore).toBeNull()
    expect(verified.questions.length).toBe(1)
    expect(verified.questions[0].prompt).toBe('Apa tipe kembalian useState?')

    // Viewer cannot mutate assessment
    const viewerHeaders = await sessionHeadersFor(1, 'viewer')
    const viewerPutRes = await server.fetch(new Request(`http://localhost:3001/api/jobs/${job.id}/assessment`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...viewerHeaders,
      },
      body: JSON.stringify({
        title: 'Blocked',
        durationMinutes: 20,
        isActive: true,
        questions: [],
      }),
    }))
    expect(viewerPutRes.status).toBe(403)
  })
})
