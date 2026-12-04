import React, { useState, useEffect } from 'react'
import {
  DndContext,
  DragOverlay,
  closestCorners,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  DragStartEvent
} from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { StageColumn } from '../components/StageColumn'
import { CandidateCard, Candidate } from '../components/CandidateCard'
import { PipelineStats } from '../components/PipelineStats'
import { CandidateDetailModal } from '../components/CandidateDetailModal'
import { AddCandidateForm } from '../components/AddCandidateForm'
import { TalentPoolPanel } from '../components/TalentPoolPanel'
import { AssessmentPackageModal } from '../components/AssessmentPackageModal'
import { SearchIcon } from '../components/Icons'
import { WorkspaceSwitcher } from '../components/WorkspaceSwitcher'
import { CreditPill } from '../components/CreditPill'
import { orgFetch, useOrg } from '../context/OrgContext'
import { sortByScoreDesc } from '../utils/scoreRanking'

const DEFAULT_STAGES = ['Applied', 'Phone Screen', 'Technical', 'Final Interview', 'Offer', 'Hired']

interface KanbanBoardProps {
  jobId: number
  onBack: () => void
}

export const KanbanBoard: React.FC<KanbanBoardProps> = ({ jobId, onBack }) => {
  const { currentOrg } = useOrg()
  const [job, setJob] = useState<any>(null)
  const [showAssessmentModal, setShowAssessmentModal] = useState(false)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedCandidate, setSelectedCandidate] = useState<Candidate | null>(null)
  const [activeDragCandidate, setActiveDragCandidate] = useState<Candidate | null>(null)
  const [selectedStageFilter, setSelectedStageFilter] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [scoreBandFilter, setScoreBandFilter] = useState<string>('All')
  const [showAddModal, setShowAddModal] = useState(false)
  const [activeMobileStage, setActiveMobileStage] = useState<string>(DEFAULT_STAGES[0])
  const [activeTab, setActiveTab] = useState<'pipeline' | 'talent-pool'>('pipeline')

  // Derive dynamic stages from job configuration or fallback to defaults
  const activeStages: string[] = React.useMemo(() => {
    if (job?.pipeline_stages && Array.isArray(job.pipeline_stages) && job.pipeline_stages.length > 0) {
      return job.pipeline_stages.map((s: any) => s.name || String(s))
    }
    return DEFAULT_STAGES
  }, [job?.pipeline_stages])

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  const loadData = () => {
    setLoading(true)
    orgFetch(`/api/jobs/${jobId}`)
      .then(res => res.json() as Promise<any>)
      .then(data => {
        setJob(data)
        const rawApplicants: Candidate[] = data.applicants || []
        // Sort candidates by screening score descending (auto-ranking)
        const sorted = sortByScoreDesc(rawApplicants)
        setCandidates(sorted)
      })
      .catch(console.error)
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    loadData()
  }, [jobId, currentOrg.id])

  const handleStatusChange = async (id: number, newStatus: string) => {
    // Optimistic UI update
    setCandidates(prev => prev.map(c => c.id === id ? { ...c, status: newStatus } : c))

    try {
      await orgFetch(`/api/applicants/${id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      })
      loadData()
    } catch (err) {
      console.error(err)
      loadData()
    }
  }

  const handleDeleteCandidate = async (candidate: Candidate) => {
    if (!window.confirm(`Hapus ${candidate.name} dari pipeline? Tindakan ini tidak dapat dibatalkan.`)) return
    try {
      await orgFetch(`/api/applicants/${candidate.id}`, { method: 'DELETE' })
      if (selectedCandidate?.id === candidate.id) setSelectedCandidate(null)
      loadData()
    } catch (err) {
      console.error(err)
      loadData()
    }
  }

  const handleScreenCandidate = async (candidate: Candidate) => {
    try {
      const res = await orgFetch(`/api/applicants/${candidate.id}/screen`, { method: 'POST' })
      if (!res.ok) {
        const data = await res.json() as any
        alert(data.message || data.error || 'Gagal memproses skrining')
        return
      }
      loadData()
    } catch (err) {
      console.error(err)
      loadData()
    }
  }

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event
    const found = candidates.find(c => c.id.toString() === active.id)
    if (found) setActiveDragCandidate(found)
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    setActiveDragCandidate(null)
    if (!over) return

    const activeId = parseInt(active.id.toString())
    const overId = over.id.toString()

    // If dropped directly onto a stage column
    if (activeStages.includes(overId)) {
      handleStatusChange(activeId, overId)
      return
    }

    // If dropped onto another candidate card, find that candidate's stage
    const overCandidate = candidates.find(c => c.id.toString() === overId)
    if (overCandidate && overCandidate.status) {
      handleStatusChange(activeId, overCandidate.status)
    }
  }

  // Calculate funnel counts
  const stageCounts: Record<string, number> = {}
  activeStages.forEach(s => {
    stageCounts[s] = candidates.filter(c => c.status === s).length
  })

  // Filter candidates by search, pipeline stage filter, and AI score band filter
  const displayedCandidates = candidates.filter(c => {
    const matchesFilter = selectedStageFilter ? c.status === selectedStageFilter : true
    const matchesBand = scoreBandFilter === 'All' ? true : (c.screening_band || '').toLowerCase() === scoreBandFilter.toLowerCase()
    const q = searchQuery.toLowerCase()
    const matchesSearch = !q ||
      c.name.toLowerCase().includes(q) ||
      (c.email && c.email.toLowerCase().includes(q)) ||
      (c.resume_keywords && c.resume_keywords.toLowerCase().includes(q))
    return matchesFilter && matchesBand && matchesSearch
  })

  const renderStageColumn = (stage: string, idx: number, keyPrefix: string) => {
    const columnCandidates = displayedCandidates.filter(c => c.status === stage)
    return (
      <StageColumn
        key={`${keyPrefix}${stage}`}
        stage={stage}
        candidates={columnCandidates}
        jobTitle={job?.title}
        stages={activeStages}
        isLastStage={idx === activeStages.length - 1}
        onAddCandidateClick={() => setShowAddModal(true)}
        onSelectCandidate={setSelectedCandidate}
        onStatusChange={handleStatusChange}
        onDeleteCandidate={handleDeleteCandidate}
        onScreenCandidate={handleScreenCandidate}
      />
    )
  }

  return (
    <div style={{ minHeight: '100vh', background: '#F8FAFC', padding: '24px' }}>
      <div style={{ maxWidth: '1600px', margin: '0 auto' }}>
        {/* Navigation / Header */}
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 mb-5">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <button
              type="button"
              aria-label="Kembali ke dashboard"
              onClick={onBack}
              className="whitespace-nowrap shrink-0"
              style={{
                background: 'white',
                border: '1px solid #CBD5E1',
                padding: '8px 14px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: 600,
                color: '#334155',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              ← Kembali ke Dashboard
            </button>
            <div className="min-w-0">
              <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 800, color: '#0F172A' }}>
                {job?.title || 'Memuat Posisi...'}
              </h1>
              <p style={{ margin: '2px 0 0', fontSize: '13px', color: '#64748B' }}>
                {job?.location} {job?.remote === 'Yes' && '· Remote'} {job?.remote === 'Hybrid' && '· Hybrid'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full lg:w-auto">
            <div className="relative flex-1 sm:flex-initial min-w-[180px]">
              <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', display: 'flex', alignItems: 'center' }}>
                <SearchIcon size={14} color="#94A3B8" />
              </span>
              <input
                type="text"
                placeholder="Cari kandidat atau keahlian..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full sm:w-[200px] box-border"
                style={{
                  padding: '8px 12px 8px 32px',
                  border: '1px solid #CBD5E1',
                  borderRadius: '8px',
                  fontSize: '13px',
                  outline: 'none',
                  background: 'white'
                }}
              />
            </div>
            <select
              value={scoreBandFilter}
              onChange={e => setScoreBandFilter(e.target.value)}
              title="Filter kecocokan kualifikasi"
              style={{
                padding: '8px 10px',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: 600,
                color: scoreBandFilter === 'All' ? '#64748B' : scoreBandFilter === 'Strong' ? '#16A34A' : scoreBandFilter === 'Potential' ? '#D97706' : '#64748B',
                background: 'white',
                outline: 'none',
                cursor: 'pointer'
              }}
            >
              <option value="All">Semua Skor</option>
              <option value="Strong">Strong (≥75)</option>
              <option value="Potential">Potential (50-74)</option>
              <option value="Weak">Weak (&lt;50)</option>
            </select>
            <CreditPill />
            <WorkspaceSwitcher />
            <button
              type="button"
              aria-label="Tambah kandidat baru"
              onClick={() => setShowAddModal(true)}
              style={{
                background: '#0D9488',
                color: 'white',
                border: 'none',
                padding: '9px 18px',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              + Tambah Kandidat
            </button>
          </div>
        </div>

        {/* View Switcher: Pipeline vs Talent Pool */}
        <div className="mb-4 flex items-center gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="Tampilan Lowongan">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pipeline'}
            onClick={() => setActiveTab('pipeline')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'pipeline'
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            Pipeline ({candidates.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'talent-pool'}
            onClick={() => setActiveTab('talent-pool')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'talent-pool'
                ? 'bg-teal-600 text-white'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            Talent Pool
          </button>
          <button
            type="button"
            onClick={() => setShowAssessmentModal(true)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
          >
            <svg className="h-3.5 w-3.5 text-teal-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
            </svg>
            Asesmen Pilihan Ganda
          </button>
        </div>

        {activeTab === 'talent-pool' ? (
          <TalentPoolPanel jobId={jobId} onImportSuccess={loadData} />
        ) : (
          <>
        {/* Funnel Pipeline Stats */}
        <PipelineStats
          stages={activeStages}
          counts={stageCounts}
          totalCount={candidates.length}
          selectedStageFilter={selectedStageFilter}
          onSelectStage={setSelectedStageFilter}
        />

        {/* Filtered empty — R-27: names cause + next action */}
        {!loading && displayedCandidates.length === 0 && candidates.length > 0 && (
          <div style={{ marginBottom: '14px', padding: '12px 16px', background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
            <p style={{ margin: 0, fontSize: '13px', color: '#92400E' }}>
              Tidak ada kandidat cocok untuk filter saat ini ({scoreBandFilter !== 'All' ? `band ${scoreBandFilter}` : 'filter aktif'}{searchQuery ? ` · pencarian "${searchQuery}"` : ''}{selectedStageFilter ? ` · tahap ${selectedStageFilter}` : ''}).
            </p>
            <button type="button" onClick={() => { setSearchQuery(''); setScoreBandFilter('All'); setSelectedStageFilter(null) }} style={{ flexShrink: 0, background: 'white', border: '1px solid #FDE68A', padding: '6px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 600, color: '#92400E', cursor: 'pointer' }}>
              Reset Filter
            </button>
          </div>
        )}

        {/* Kanban Board with Drag & Drop */}
        {loading ? (
          <div style={{ textAlign: 'center', padding: '60px', color: '#64748B' }}>
            Memuat kandidat pipeline...
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            {/* Mobile Stage Tabs (< md) */}
            <div className="md:hidden space-y-3">
              <div className="flex items-center gap-2 overflow-x-auto pb-2" role="tablist" aria-label="Stage Pipeline">
                {activeStages.map((stage) => {
                  const count = displayedCandidates.filter(c => c.status === stage).length
                  const isActive = (activeStages.includes(activeMobileStage) ? activeMobileStage : activeStages[0]) === stage
                  const renderStageColumn = (stage: string, idx: number, keyPrefix: string) => {
    const columnCandidates = displayedCandidates.filter(c => c.status === stage)
    return (
      <StageColumn
        key={`${keyPrefix}${stage}`}
        stage={stage}
        candidates={columnCandidates}
        jobTitle={job?.title}
        stages={activeStages}
        isLastStage={idx === activeStages.length - 1}
        onAddCandidateClick={() => setShowAddModal(true)}
        onSelectCandidate={setSelectedCandidate}
        onStatusChange={handleStatusChange}
        onDeleteCandidate={handleDeleteCandidate}
        onScreenCandidate={handleScreenCandidate}
      />
    )
  }

  return (
                    <button
                      key={stage}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveMobileStage(stage)}
                      className={`shrink-0 px-3 py-2 rounded-[var(--radius-control)] text-xs font-semibold border cursor-pointer flex items-center gap-1.5 ${
                        isActive
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--surface)] text-[var(--text)] border-[var(--border)]'
                      }`}
                    >
                      <span>{stage}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${isActive ? 'bg-white/20 text-white' : 'bg-[var(--raised)] text-[var(--muted)]'}`}>
                        {count}
                      </span>
                    </button>
                  )
                })}
              </div>

              {(() => {
                const currentStage = activeStages.includes(activeMobileStage) ? activeMobileStage : activeStages[0]
                return renderStageColumn(currentStage, activeStages.indexOf(currentStage), 'mobile-')
              })()}
            </div>

            {/* Desktop Multi-Column Kanban (>= md) */}
            <div
              className="hidden md:grid gap-3.5 overflow-x-auto pb-4"
              style={{
                gridTemplateColumns: `repeat(${activeStages.length}, minmax(240px, 1fr))`
              }}
            >
              {activeStages.map((stage, idx) => renderStageColumn(stage, idx, ''))}
            </div>

            <DragOverlay>
              {activeDragCandidate ? (
                <div style={{ opacity: 0.9, transform: 'scale(1.03)', pointerEvents: 'none' }}>
                  <CandidateCard
                    candidate={activeDragCandidate}
                    stages={activeStages}
                    onSelect={() => {}}
                    onStatusChange={() => {}}
                    onDelete={() => {}}
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
          </>
        )}

        {/* Candidate Detail Modal */}
        {selectedCandidate && (
          <CandidateDetailModal
            candidate={selectedCandidate}
            stages={activeStages}
            onClose={() => {
              setSelectedCandidate(null)
              loadData()
            }}
            onStatusChange={(id, newStatus) => {
              handleStatusChange(id, newStatus)
              setSelectedCandidate(prev => prev ? { ...prev, status: newStatus } : null)
            }}
            onDelete={(candidate) => handleDeleteCandidate(candidate)}
          />
        )}

        {/* Add Candidate Modal */}
        {showAddModal && (
          <AddCandidateForm
            jobId={jobId}
            stages={activeStages}
            onClose={() => setShowAddModal(false)}
            onSuccess={() => {
              setShowAddModal(false)
              loadData()
            }}
          />
        )}

        <AssessmentPackageModal
          jobId={jobId}
          jobTitle={job?.title || 'Lowongan'}
          isOpen={showAssessmentModal}
          onClose={() => setShowAssessmentModal(false)}
        />
      </div>
    </div>
  )
}
