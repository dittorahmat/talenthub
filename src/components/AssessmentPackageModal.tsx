import React, { useEffect, useState } from 'react'
import { TalentHubClient } from '../services/apiClient'

interface AssessmentPackageModalProps {
  jobId: number
  jobTitle: string
  isOpen: boolean
  onClose: () => void
  onSaved?: () => void
}

interface QuestionDraft {
  prompt: string
  type: 'multiple_choice' | 'short_essay'
  options: string[]
  correctOptionIndex: number
  weight: number
}

const createEmptyQuestion = (): QuestionDraft => ({
  prompt: '',
  type: 'multiple_choice',
  options: ['', ''],
  correctOptionIndex: 0,
  weight: 10,
})

export const AssessmentPackageModal: React.FC<AssessmentPackageModalProps> = ({
  jobId,
  jobTitle,
  isOpen,
  onClose,
  onSaved,
}) => {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  const [title, setTitle] = useState(`Asesmen Teknis - ${jobTitle}`)
  const [durationMinutes, setDurationMinutes] = useState(30)
  const [autoTriggerMinScore, setAutoTriggerMinScore] = useState<string>('')
  const [isActive, setIsActive] = useState(true)
  const [questions, setQuestions] = useState<QuestionDraft[]>([createEmptyQuestion()])

  useEffect(() => {
    if (!isOpen) return
    let active = true
    setLoading(true)
    setError(null)
    setSuccessMsg(null)

    TalentHubClient.assessments
      .get(jobId)
      .then((res) => {
        if (!active) return
        if (res.assessment) {
          setTitle(res.assessment.title)
          setDurationMinutes(res.assessment.durationMinutes)
          setAutoTriggerMinScore(
            res.assessment.autoTriggerMinScore !== null ? String(res.assessment.autoTriggerMinScore) : ''
          )
          setIsActive(res.assessment.isActive)
          setQuestions(
            res.questions.length > 0
              ? res.questions.map((q) => ({
                  prompt: q.prompt,
                  type: q.type === 'short_essay' ? 'short_essay' : 'multiple_choice',
                  options: q.options.length >= 2 ? q.options : ['', ''],
                  correctOptionIndex: q.correctOptionIndex,
                  weight: q.weight,
                }))
              : [createEmptyQuestion()]
          )
        } else {
          setTitle(`Asesmen Teknis - ${jobTitle}`)
          setDurationMinutes(30)
          setAutoTriggerMinScore('')
          setIsActive(true)
          setQuestions([createEmptyQuestion()])
        }
      })
      .catch((err: unknown) => {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Gagal memuat paket asesmen')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [isOpen, jobId, jobTitle])

  if (!isOpen) return null

  const handleQuestionChange = (index: number, patch: Partial<QuestionDraft>) => {
    setQuestions((prev) => prev.map((q, i) => (i === index ? { ...q, ...patch } : q)))
  }

  const handleOptionChange = (qIndex: number, optIndex: number, value: string) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIndex) return q
        const nextOptions = q.options.map((opt, oi) => (oi === optIndex ? value : opt))
        return { ...q, options: nextOptions }
      })
    )
  }

  const handleAddOption = (qIndex: number) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIndex || q.options.length >= 5) return q
        return { ...q, options: [...q.options, ''] }
      })
    )
  }

  const handleRemoveOption = (qIndex: number, optIndex: number) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIndex || q.options.length <= 2) return q
        const nextOptions = q.options.filter((_, oi) => oi !== optIndex)
        const nextCorrect =
          q.correctOptionIndex >= nextOptions.length
            ? nextOptions.length - 1
            : q.correctOptionIndex === optIndex
              ? 0
              : q.correctOptionIndex > optIndex
                ? q.correctOptionIndex - 1
                : q.correctOptionIndex
        return { ...q, options: nextOptions, correctOptionIndex: nextCorrect }
      })
    )
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    setSuccessMsg(null)

    try {
      const parsedMin =
        autoTriggerMinScore.trim() === '' ? null : Math.max(0, Math.min(100, Number(autoTriggerMinScore)))

      await TalentHubClient.assessments.upsert(jobId, {
        title: title.trim(),
        durationMinutes: Math.max(1, Number(durationMinutes) || 30),
        autoTriggerMinScore: parsedMin !== null && Number.isFinite(parsedMin) ? parsedMin : null,
        isActive,
        questions: questions.map((q) => ({
          prompt: q.prompt.trim(),
          type: q.type,
          options: q.type === 'multiple_choice' ? q.options.map((o) => o.trim()).filter((o) => o.length > 0) : [],
          correctOptionIndex: q.type === 'multiple_choice' ? q.correctOptionIndex : 0,
          weight: Math.max(1, Number(q.weight) || 10),
        })),
      })

      setSuccessMsg('Paket asesmen berhasil disimpan.')
      onSaved?.()
      setTimeout(() => {
        onClose()
      }, 600)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan paket asesmen')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="assessment-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="assessment-modal-title" className="text-lg font-semibold text-slate-900">
              Paket Asesmen Pilihan Ganda
            </h2>
            <p className="text-xs text-slate-500">Lowongan: {jobTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
            aria-label="Tutup modal"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
            {loading && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                Memuat konfigurasi asesmen...
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {error}
              </div>
            )}

            {successMsg && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
                {successMsg}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
              <div className="sm:col-span-2 flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <span className="text-sm font-medium text-slate-900">Status Paket Asesmen</span>
                  <p className="text-xs text-slate-500">Aktifkan agar paket soal dapat dikirim ke kandidat.</p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span className="text-sm font-medium text-slate-700">
                    {isActive ? 'Aktif' : 'Nonaktif'}
                  </span>
                </label>
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Judul Paket Asesmen</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Contoh: Tes Teknis Backend Engineer"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Durasi Pengerjaan (Menit)</label>
                <input
                  type="number"
                  min={1}
                  max={240}
                  required
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Skor AI Minimum Pemicu Otomatis (Opsional)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={autoTriggerMinScore}
                  onChange={(e) => setAutoTriggerMinScore(e.target.value)}
                  placeholder="Kosongkan jika manual"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                />
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Daftar Soal Pilihan Ganda ({questions.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setQuestions((prev) => [...prev, createEmptyQuestion()])}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-600 bg-white px-3 py-1.5 text-xs font-semibold text-teal-700 transition-colors hover:bg-teal-50"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                  </svg>
                  Tambah Soal
                </button>
              </div>

              {questions.map((q, qIdx) => (
                <div key={qIdx} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                        Soal #{qIdx + 1}
                      </span>
                      <select
                        value={q.type}
                        onChange={(e) =>
                          handleQuestionChange(qIdx, {
                            type: e.target.value === 'short_essay' ? 'short_essay' : 'multiple_choice',
                          })
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 focus:border-teal-500 focus:outline-none"
                        aria-label={`Tipe soal ${qIdx + 1}`}
                      >
                        <option value="multiple_choice">Pilihan Ganda</option>
                        <option value="short_essay">Esai Singkat (AI)</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs text-slate-600">
                        Bobot:
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={q.weight}
                          onChange={(e) => handleQuestionChange(qIdx, { weight: Number(e.target.value) })}
                          className="w-16 rounded border border-slate-300 px-2 py-1 text-xs text-slate-900"
                        />
                      </label>
                      {questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== qIdx))}
                          className="text-xs font-medium text-rose-600 hover:text-rose-700"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>

                  <textarea
                    rows={2}
                    required
                    value={q.prompt}
                    onChange={(e) => handleQuestionChange(qIdx, { prompt: e.target.value })}
                    placeholder={
                      q.type === 'short_essay'
                        ? 'Tuliskan pertanyaan esai singkat...'
                        : 'Tuliskan pertanyaan pilihan ganda...'
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                  />

                  {q.type === 'short_essay' ? (
                    <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                      Kandidat akan mengisi jawaban teks bebas. Penilaian dilakukan otomatis oleh AI (1 kredit per pengumpulan asesmen).
                    </p>
                  ) : (
                    <div className="space-y-2">
                    <span className="block text-xs font-medium text-slate-600">
                      Pilihan Jawaban (pilih satu kunci jawaban benar)
                    </span>
                    {q.options.map((opt, optIdx) => (
                      <div key={optIdx} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={`correct-${qIdx}`}
                          checked={q.correctOptionIndex === optIdx}
                          onChange={() => handleQuestionChange(qIdx, { correctOptionIndex: optIdx })}
                          className="h-4 w-4 border-slate-300 text-teal-600 focus:ring-teal-500"
                          aria-label={`Tandai opsi ${optIdx + 1} sebagai jawaban benar`}
                        />
                        <input
                          type="text"
                          required
                          value={opt}
                          onChange={(e) => handleOptionChange(qIdx, optIdx, e.target.value)}
                          placeholder={`Opsi ${String.fromCharCode(65 + optIdx)}`}
                          className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                        />
                        {q.options.length > 2 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveOption(qIdx, optIdx)}
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                            aria-label="Hapus opsi"
                          >
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        )}
                      </div>
                    ))}
                    {q.options.length < 5 && (
                      <button
                        type="button"
                        onClick={() => handleAddOption(qIdx)}
                        className="text-xs font-medium text-teal-700 hover:text-teal-800"
                      >
                        + Tambah Opsi
                      </button>
                    )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-50"
            >
              {saving ? 'Menyimpan...' : 'Simpan Paket Asesmen'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
