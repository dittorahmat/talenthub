import React, { useEffect, useState } from 'react'
import { orgFetch } from '../context/OrgContext'

export interface TalentPoolCandidate {
  id: number
  name: string
  email: string
  previousJobId: number
  previousJobTitle: string
  matchedSkills: string[]
  relevanceScore: number
  screeningScore: number | null
  screeningBand: string | null
}

interface TalentPoolPanelProps {
  jobId: number
  onImportSuccess?: () => void
}

export const TalentPoolPanel: React.FC<TalentPoolPanelProps> = ({ jobId, onImportSuccess }) => {
  const [candidates, setCandidates] = useState<TalentPoolCandidate[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [importingId, setImportingId] = useState<number | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const loadTalentPool = async () => {
      setLoading(true)
      setError(null)
      try {
        const res = await orgFetch(`/api/jobs/${jobId}/talent-pool`)
        if (!res.ok) {
          throw new Error('Gagal memuat rekomendasi Talent Pool')
        }
        const data: TalentPoolCandidate[] = await res.json()
        if (!cancelled) {
          setCandidates(Array.isArray(data) ? data : [])
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Terjadi kesalahan saat memuat data')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }
    loadTalentPool()
    return () => {
      cancelled = true
    }
  }, [jobId])

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
        Mencari kandidat relevan dari lowongan sebelumnya...
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    )
  }

  if (candidates.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
        <p className="text-sm font-medium text-slate-700">
          Belum ada kandidat dari lowongan lain yang cocok untuk posisi ini.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Kandidat yang sudah melamar di lowongan ini otomatis tidak ditampilkan.
        </p>
      </div>
    )
  }

  const handleImport = async (candidateId: number) => {
    setImportingId(candidateId)
    setImportError(null)
    try {
      const res = await orgFetch(`/api/jobs/${jobId}/talent-pool/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceApplicantId: candidateId }),
      })
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(errData.error || 'Gagal mengimpor kandidat dari Talent Pool')
      }
      setCandidates((prev) => prev.filter((c) => c.id !== candidateId))
      onImportSuccess?.()
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : 'Terjadi kesalahan saat mengimpor kandidat')
    } finally {
      setImportingId(null)
    }
  }

  return (
    <div className="space-y-4">
      {importError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {importError}
        </div>
      )}
      <div className="flex flex-col gap-1 rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Rekomendasi Talent Pool Organisasi
          </h3>
          <p className="text-xs text-slate-600">
            Pratinjau kandidat dari lowongan terdahulu berdasarkan kecocokan keahlian. Gratis (0 kredit).
          </p>
        </div>
        <span className="inline-flex w-fit items-center rounded-full bg-teal-100 px-2.5 py-1 text-xs font-semibold text-teal-800">
          {candidates.length} kandidat ditemukan
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {candidates.map((candidate) => (
          <div
            key={candidate.id}
            className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition-colors hover:border-teal-300"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">{candidate.name}</h4>
                  <p className="text-xs text-slate-500">{candidate.email}</p>
                </div>
                <span className="shrink-0 rounded-md bg-teal-50 px-2 py-1 text-xs font-semibold text-teal-700 ring-1 ring-teal-200">
                  {candidate.relevanceScore}% cocok
                </span>
              </div>

              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                  Posisi Sebelumnya
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-700">
                  {candidate.previousJobTitle}
                </p>
              </div>

              {candidate.matchedSkills.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                    Kecocokan Keahlian
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {candidate.matchedSkills.map((skill) => (
                      <span
                        key={skill}
                        className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-4 border-t border-slate-100 pt-3">
              <button
                type="button"
                disabled={importingId !== null}
                onClick={() => handleImport(candidate.id)}
                className="w-full rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {importingId === candidate.id
                  ? 'Mengimpor & Menilai...'
                  : 'Impor & Skor Ulang (1 Kredit)'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
