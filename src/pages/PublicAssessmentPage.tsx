import { useEffect, useState } from 'react'

interface PublicQuestion {
  id: number
  prompt: string
  type: string
  options: string[]
  weight: number
  sortOrder: number
}

interface PublicAssessmentPayload {
  status: 'PENDING' | 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED'
  startedAt: string | null
  expiresAt: string | null
  submittedAt: string | null
  score: number | null
  assessment: {
    id: number
    title: string
    durationMinutes: number
  }
  questions: PublicQuestion[]
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return '00:00'
  const totalSeconds = Math.floor(ms / 1000)
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export default function PublicAssessmentPage({ token }: { token: string }) {
  const [data, setData] = useState<PublicAssessmentPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [remainingMs, setRemainingMs] = useState<number>(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    fetch(`/api/assessments/public/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string }
          throw new Error(err.error || 'Link asesmen tidak valid atau tidak ditemukan.')
        }
        return res.json() as Promise<PublicAssessmentPayload>
      })
      .then((payload) => {
        if (!active) return
        setData(payload)
        if (payload.expiresAt) {
          setRemainingMs(Math.max(0, new Date(payload.expiresAt).getTime() - Date.now()))
        }
      })
      .catch((err: unknown) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Gagal memuat asesmen.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [token])

  useEffect(() => {
    if (!data || data.status !== 'IN_PROGRESS' || !data.expiresAt) return
    const expiresMs = new Date(data.expiresAt).getTime()
    const timer = setInterval(() => {
      const diff = Math.max(0, expiresMs - Date.now())
      setRemainingMs(diff)
      if (diff <= 0) {
        setData((prev) => (prev ? { ...prev, status: 'EXPIRED' } : prev))
        clearInterval(timer)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [data?.status, data?.expiresAt])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!data || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch(`/api/assessments/public/${encodeURIComponent(token)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      })
      const result = (await res.json().catch(() => ({}))) as {
        status?: 'SUBMITTED'
        score?: number
        submittedAt?: string
        error?: string
      }
      if (!res.ok) {
        throw new Error(result.error || 'Gagal mengirim jawaban asesmen.')
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              status: 'SUBMITTED',
              score: result.score ?? 0,
              submittedAt: result.submittedAt ?? new Date().toISOString(),
            }
          : prev,
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan saat mengirim jawaban.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8 text-center">
          <div className="w-8 h-8 border-2 border-teal-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm font-medium text-slate-600">Memuat paket asesmen...</p>
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
          <h1 className="text-lg font-semibold text-slate-900">Asesmen Tidak Tersedia</h1>
          <p className="text-sm text-slate-600">{error}</p>
        </div>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-4 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <header className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">Asesmen Kandidat</p>
            <h1 className="text-xl font-semibold text-slate-900 mt-1">{data.assessment.title}</h1>
            <p className="text-xs text-slate-500 mt-1">
              Durasi: {data.assessment.durationMinutes} menit | {data.questions.length} pertanyaan
            </p>
          </div>
          {data.status === 'IN_PROGRESS' && (
            <div className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-right">
              <span className="block text-[11px] font-medium uppercase tracking-wide text-slate-500">Sisa Waktu</span>
              <span className="text-lg font-mono font-semibold text-slate-900">{formatRemaining(remainingMs)}</span>
            </div>
          )}
        </header>

        {data.status === 'SUBMITTED' ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
            <div className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200">
              Asesmen Selesai
            </div>
            <h2 className="text-2xl font-semibold text-slate-900">Terima kasih telah menyelesaikan asesmen</h2>
            <p className="text-sm text-slate-600">
              Jawaban Anda telah terekam dan dinilai secara otomatis oleh sistem.
            </p>
            {typeof data.score === 'number' && (
              <div className="inline-block px-6 py-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="block text-xs font-medium text-slate-500 uppercase tracking-wide">Skor Anda</span>
                <span className="text-3xl font-bold text-teal-700">{data.score} / 100</span>
              </div>
            )}
          </div>
        ) : data.status === 'EXPIRED' ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">Waktu Pengerjaan Habis</h2>
            <p className="text-sm text-slate-600">
              Batas waktu pengerjaan asesmen ini telah berakhir. Silakan hubungi tim rekrutmen jika Anda memerlukan bantuan.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>
            )}
            {data.questions.map((q, idx) => (
              <div key={q.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {idx + 1}. {q.prompt}
                  </h3>
                  <span className="shrink-0 text-xs font-medium text-slate-500">Bobot {q.weight}</span>
                </div>
                {q.type === 'short_essay' ? (
                  <div>
                    <textarea
                      rows={4}
                      value={typeof answers[String(q.id)] === 'string' ? (answers[String(q.id)] as string) : ''}
                      onChange={(e) => setAnswers((prev) => ({ ...prev, [String(q.id)]: e.target.value }))}
                      placeholder="Tuliskan jawaban esai singkat Anda di sini..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    {q.options.map((opt, optIdx) => {
                      const checked = answers[String(q.id)] === optIdx
                      return (
                        <label
                          key={optIdx}
                          className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                            checked
                              ? 'border-teal-600 bg-teal-50/50 text-slate-900'
                              : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`question-${q.id}`}
                            value={optIdx}
                            checked={checked}
                            onChange={() => setAnswers((prev) => ({ ...prev, [String(q.id)]: optIdx }))}
                            className="h-4 w-4 text-teal-600 focus:ring-teal-600 border-slate-300"
                          />
                          <span className="text-sm">{opt}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                {submitting ? 'Mengirim Jawaban...' : 'Kirim Jawaban Asesmen'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
