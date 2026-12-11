import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd'
import type { DropResult } from '@hello-pangea/dnd'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { PIPELINE_STAGES, hojeISO } from '../../lib/utils'
import { PageHeader } from '../../components/ui/kit'
import toast from 'react-hot-toast'

// Repaginação 12/2026 (DESIGN.md): colunas neutras com rótulo + contagem e
// cartões brancos de borda fina. Saíram o fundo por etapa e a barra colorida
// de um lado do cartão (cor decorativa; a etapa já é o nome da coluna).

export default function CandidateKanban() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [rejectModal, setRejectModal] = useState<{ id: string; stage: string } | null>(null)
  const [reason, setReason] = useState('')
  const [interviewModal, setInterviewModal] = useState<{ id: string } | null>(null)
  const [interviewForm, setInterviewForm] = useState({
    scheduled_at: '', duration_min: '30', modality: 'Online', link_or_address: '', notes: '', vacancy_id: '',
  })

  const { data: candidates } = useQuery({
    queryKey: ['candidates-kanban'],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidates').select('id,full_name,city,formation,pipeline_stage,updated_at').order('full_name')
      if (error) throw error
      return data || []
    },
  })

  const updateStage = useMutation({
    mutationFn: async ({ id, stage, reason, inactivation_reason }: { id: string; stage: string; reason?: string; inactivation_reason?: string }) => {
      const updates: Record<string, unknown> = { pipeline_stage: stage }
      if (reason) updates.rejection_reason = reason
      if (inactivation_reason) updates.inactivation_reason = inactivation_reason
      const { error } = await supabase.from('candidates').update(updates).eq('id', id)
      if (error) throw error
      if (reason) {
        await supabase.from('candidate_contacts').insert({ candidate_id: id, contact_date: hojeISO(), observations: `Reprovado: ${reason}` })
      }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['candidates-kanban'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const createInterview = useMutation({
    mutationFn: async (candidateId: string) => {
      const { error } = await supabase.from('interviews').insert({
        candidate_id: candidateId,
        scheduled_at: interviewForm.scheduled_at,
        duration_min: Number(interviewForm.duration_min),
        modality: interviewForm.modality,
        link_or_address: interviewForm.link_or_address || null,
        notes: interviewForm.notes || null,
        vacancy_id: interviewForm.vacancy_id || null,
        status: 'Agendada',
      })
      if (error) throw error
      await supabase.from('candidates').update({ pipeline_stage: 'Entrevista Agendada', interview_scheduled_at: interviewForm.scheduled_at }).eq('id', candidateId)
    },
    onSuccess: () => {
      toast.success('Entrevista agendada!')
      qc.invalidateQueries({ queryKey: ['candidates-kanban'] })
      setInterviewModal(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const grouped = PIPELINE_STAGES.reduce((acc, stage) => {
    acc[stage] = candidates?.filter(c => c.pipeline_stage === stage) ?? []
    return acc
  }, {} as Record<string, typeof candidates>)

  const onDragEnd = (result: DropResult) => {
    if (!result.destination) return
    const { draggableId, destination } = result
    const newStage = destination.droppableId
    const candidate = candidates?.find(c => c.id === draggableId)
    if (!candidate || candidate.pipeline_stage === newStage) return
    if (['Em Processo de Contratação', 'Contratado'].includes(newStage)) {
      toast('Este estágio é atualizado automaticamente')
      return
    }
    if (newStage === 'Reprovado') { setRejectModal({ id: draggableId, stage: newStage }); return }
    if (newStage === 'Inativo') { setRejectModal({ id: draggableId, stage: newStage }); return }
    if (newStage === 'Entrevista Agendada') { setInterviewModal({ id: draggableId }); return }
    updateStage.mutate({ id: draggableId, stage: newStage })
  }

  return (
    <div className="space-y-5">
      <PageHeader
        voltar={<button onClick={() => navigate('/candidatos')} className="btn-ghost btn-sm -ml-2.5 max-md:h-10"><ArrowLeft size={16} strokeWidth={1.75} />Candidatos</button>}
        title="Quadro de candidatos"
        subtitle={candidates ? <span className="tnum">{candidates.length.toLocaleString('pt-BR')} candidatos</span> : undefined}
      />

      <div className="overflow-x-auto pb-4 -mx-4 px-4 md:mx-0 md:px-0">
        <DragDropContext onDragEnd={onDragEnd}>
          <div className="flex gap-3" style={{ minWidth: `${PIPELINE_STAGES.length * 236}px` }}>
            {PIPELINE_STAGES.map(stage => (
              <section key={stage} className="flex-shrink-0 w-56 rounded-xl border border-line bg-ink-50 p-2" aria-label={stage}>
                <header className="flex items-center justify-between gap-2 px-1.5 pt-1 pb-2">
                  <h3 className="lbl truncate">{stage}</h3>
                  <span className="font-mono text-[11.5px] text-ink-500 tnum">{grouped[stage]?.length ?? 0}</span>
                </header>
                <Droppable droppableId={stage}>
                  {(provided, snapshot) => (
                    <div
                      ref={provided.innerRef}
                      {...provided.droppableProps}
                      className={`min-h-20 space-y-2 rounded-lg transition-colors ${snapshot.isDraggingOver ? 'bg-primary-50' : ''}`}
                    >
                      {grouped[stage]?.map((c, index) => (
                        <Draggable key={c.id} draggableId={c.id} index={index}
                          isDragDisabled={['Em Processo de Contratação', 'Contratado'].includes(stage)}>
                          {(prov, snap) => (
                            <div
                              ref={prov.innerRef}
                              {...prov.draggableProps}
                              {...prov.dragHandleProps}
                              className={`bg-white rounded-lg border p-3 cursor-pointer transition-colors hover:border-line-strong ${snap.isDragging ? 'border-line-strong shadow-lift' : 'border-line'}`}
                              onClick={() => navigate(`/candidatos/${c.id}`)}
                            >
                              <p className="text-[13px] leading-[18px] font-medium text-ink-900 line-clamp-2">{c.full_name}</p>
                              <p className="text-xs text-ink-500 mt-1 truncate">{c.city || '-'}</p>
                              {c.formation && <p className="text-xs text-ink-500 truncate">{c.formation}</p>}
                            </div>
                          )}
                        </Draggable>
                      ))}
                      {provided.placeholder}
                    </div>
                  )}
                </Droppable>
              </section>
            ))}
          </div>
        </DragDropContext>
      </div>

      {/* Reject/Inactivate modal */}
      {rejectModal && (
        <div className="modal-overlay">
          <div className="modal-box max-w-sm space-y-4">
            <h3 className="section-title">{rejectModal.stage === 'Reprovado' ? 'Registrar reprovação' : 'Registrar inativação'}</h3>
            <div>
              <label className="label" htmlFor="kanban-motivo">Motivo</label>
              <textarea id="kanban-motivo" className="input" rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Motivo..." autoFocus />
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => { setRejectModal(null); setReason('') }}>Cancelar</button>
              <button className="btn-primary" disabled={!reason} onClick={() => {
                updateStage.mutate({
                  id: rejectModal.id, stage: rejectModal.stage,
                  reason: rejectModal.stage === 'Reprovado' ? reason : undefined,
                  inactivation_reason: rejectModal.stage === 'Inativo' ? reason : undefined,
                })
                setRejectModal(null); setReason('')
              }}>Confirmar</button>
            </div>
          </div>
        </div>
      )}

      {/* Interview modal */}
      {interviewModal && (
        <div className="modal-overlay">
          <div className="modal-box max-w-md space-y-4">
            <h3 className="section-title">Agendar entrevista</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2"><label className="label">Data e Hora *</label><input className="input" type="datetime-local" value={interviewForm.scheduled_at} onChange={e => setInterviewForm(p => ({ ...p, scheduled_at: e.target.value }))} /></div>
              <div>
                <label className="label">Duração</label>
                <select className="input" value={interviewForm.duration_min} onChange={e => setInterviewForm(p => ({ ...p, duration_min: e.target.value }))}>
                  <option value="30">30 min</option><option value="45">45 min</option><option value="60">60 min</option><option value="90">90 min</option>
                </select>
              </div>
              <div>
                <label className="label">Modalidade</label>
                <select className="input" value={interviewForm.modality} onChange={e => setInterviewForm(p => ({ ...p, modality: e.target.value }))}>
                  <option>Online</option><option>Presencial</option><option>Telefone</option>
                </select>
              </div>
              <div className="sm:col-span-2"><label className="label">Link / Endereço</label><input className="input" value={interviewForm.link_or_address} onChange={e => setInterviewForm(p => ({ ...p, link_or_address: e.target.value }))} /></div>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setInterviewModal(null)}>Cancelar</button>
              <button className="btn-primary" disabled={!interviewForm.scheduled_at || createInterview.isPending} onClick={() => createInterview.mutate(interviewModal.id)}>
                Agendar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
