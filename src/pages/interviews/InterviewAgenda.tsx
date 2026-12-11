import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Plus, Calendar, List, Edit, Trash2, CalendarClock, Check, Video, MapPin, X, ChevronLeft, ChevronRight } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { formatDate, formatLocalDateTime, parseLocal, isMeetingLink, mapsUrl, compromissoNoDia } from '../../lib/utils'
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, addMonths, subMonths } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { PageHeader, Pill } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'

// Repaginação 12/2026: situação com o ponto do sistema (âmbar agendada, verde
// realizada, vermelho falta, cinza cancelada). Categoria e modalidade viram
// texto simples: antes cada uma tinha uma cor própria que não significava nada.
const TOM_STATUS: Record<string, Tom> = {
  Agendada: 'attention',
  Realizada: 'done',
  Cancelada: 'muted',
  Falta: 'late',
}

export default function InterviewAgenda() {
  const { role, profile } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  // 'reunioes'     = encontro com pauta (participantes, link, duração)
  // 'compromissos' = 'fulano vai estar em tal lugar' — viagem, consulta, visita
  //                  a um cliente. Não exige cliente; serve pra equipe saber.
  // 'todos'        = tudo, inclusive treinamento, ligação e entrevista
  // 'entrevistas'  = com candidato, agendada direto na vaga
  const [aba, setAba] = useState<'reunioes' | 'compromissos' | 'entrevistas' | 'todos'>('reunioes')
  const [view, setView] = useState<'list' | 'calendar'>('list')
  const [filterStatus, setFilterStatus] = useState('')
  const [filterMine, setFilterMine] = useState(role === 'recrutador')
  const [currentMonth, setCurrentMonth] = useState(new Date())
  const [selectedDay, setSelectedDay] = useState<Date | null>(null)
  const [schedulingId, setSchedulingId] = useState<string | null>(null)
  const [scheduleValue, setScheduleValue] = useState('')

  const { data: allProfiles } = useQuery({
    queryKey: ['user-profiles-names'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id,full_name')
      if (error) throw error
      return data || []
    },
  })
  const profileName = (pid: string) => allProfiles?.find(p => p.id === pid)?.full_name || '?'

  const { data: colaboradores } = useQuery({
    queryKey: ['agenda-colaboradores'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id,full_name')
      if (error) throw error
      return (data || []) as { id: string; full_name: string }[]
    },
  })

  const { data: interviews } = useQuery({
    queryKey: ['interviews', filterStatus, filterMine, profile?.id, aba],
    queryFn: async () => {
      let q = supabase.from('interviews')
        .select('*,candidate:candidates(id,full_name),vacancy:vacancies(id,title),recruiter:user_profiles(full_name),employee:employees(id,full_name)')
        .order('scheduled_at', { ascending: true })
      // Registro antigo pode estar sem categoria: nesse caso entra em Reuniões,
      // que era o único tipo antes de existirem categorias.
      if (aba === 'reunioes') q = q.or('category.eq.Reunião,category.is.null')
      if (aba === 'compromissos') q = q.eq('category', 'Compromisso')
      // Entrevista antiga (do Kanban) nasceu sem categoria mas com candidato,
      // então casa pelos dois jeitos pra não sumir do histórico.
      if (aba === 'entrevistas') q = q.or('category.eq.Entrevista,candidate_id.not.is.null')
      if (filterStatus) q = q.eq('status', filterStatus)
      // Responsável antigo ou participante — os dois veem na própria agenda
      if (filterMine && profile?.id) q = q.or(`recruiter_id.eq.${profile.id},participant_ids.cs.{${profile.id}}`)
      const { data, error } = await q
      if (error) throw error
      return data || []
    },
  })

  const updateStatus = useMutation({
    mutationFn: async ({ id, status, candidateId }: { id: string; status: string; candidateId?: string }) => {
      const { error } = await supabase.from('interviews').update({ status }).eq('id', id)
      if (error) throw error
      // Auto-advance candidate pipeline when interview is completed/missed
      if (candidateId) {
        if (status === 'Realizada') {
          await supabase.from('candidates').update({ pipeline_stage: 'Aprovado' })
            .eq('id', candidateId).eq('pipeline_stage', 'Entrevista Agendada')
        } else if (status === 'Falta') {
          await supabase.from('candidates').update({ pipeline_stage: 'Reprovado' })
            .eq('id', candidateId)
        }
      }
    },
    onSuccess: () => { toast.success('Status atualizado!'); qc.invalidateQueries({ queryKey: ['interviews'] }); qc.invalidateQueries({ queryKey: ['candidates'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteInterview = useMutation({
    // serie + desde: apaga esta e as próximas reuniões da mesma série (migração 066)
    mutationFn: async (arg: string | { id: string; serie: string; desde: string }) => {
      const { error } = typeof arg === 'string'
        ? await supabase.from('interviews').delete().eq('id', arg)
        : await supabase.from('interviews').delete().eq('serie_id', arg.serie).gte('scheduled_at', arg.desde)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Excluído!'); qc.invalidateQueries({ queryKey: ['interviews'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Define a data de um item que estava "a agendar"
  const setDate = useMutation({
    mutationFn: async ({ id, dt }: { id: string; dt: string }) => {
      const { error } = await supabase.from('interviews').update({ scheduled_at: dt }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Data definida!'); qc.invalidateQueries({ queryKey: ['interviews'] }); setSchedulingId(null); setScheduleValue('') },
    onError: (e: Error) => toast.error(e.message),
  })

  // Itens SEM data ainda (a agendar) — separados da lista normal
  const pending = (interviews || []).filter(i => !i.scheduled_at && i.status === 'Agendada')

  const monthDays = eachDayOfInterval({ start: startOfMonth(currentMonth), end: endOfMonth(currentMonth) })
  // Com "Até" o compromisso aparece em todos os dias do período (reunião diária, férias)
  const noDia = (i: { scheduled_at: string | null; end_date?: string | null }, day: Date) =>
    compromissoNoDia(i.scheduled_at, i.end_date, format(day, 'yyyy-MM-dd'))
  const dayInterviews = (day: Date) => interviews?.filter(i => noDia(i, day)) ?? []

  const dated = interviews?.filter(i => i.scheduled_at)
  const displayInterviews = selectedDay ? dated?.filter(i => noDia(i, selectedDay)) : dated
  // Vários colaboradores por compromisso (migração 066)
  const nomeColab = (eid: string) => (colaboradores || []).find(c => c.id === eid)?.full_name

  const tituloAba = aba === 'reunioes' ? 'Reuniões' : aba === 'compromissos' ? 'Compromissos' : aba === 'entrevistas' ? 'Entrevistas' : 'Todos os compromissos'
  const btnAcao = 'btn-ghost btn-sm max-sm:h-10'

  return (
    <div className="space-y-5">
      <PageHeader
        title={tituloAba}
        actions={<button onClick={() => navigate('/agenda/nova')} className="btn-primary"><Plus size={16} strokeWidth={1.75} />Marcar</button>}
      />

      {/* Reunião e Compromisso são coisas diferentes: uma é encontro com pauta,
          a outra é "onde a pessoa vai estar". "Tudo" pega o resto. */}
      <div className="tabbar">
        {([['reunioes', 'Reuniões'], ['compromissos', 'Compromissos'], ['entrevistas', 'Entrevistas'], ['todos', 'Tudo']] as const).map(([k, t]) => (
          <button key={k} onClick={() => setAba(k)}
            className={`tab ${aba === k ? 'tab-on' : ''}`}>
            {t}
          </button>
        ))}
      </div>

      <div className="toolbar justify-start">
        <div className="segmented max-sm:[&>button]:h-10" role="group" aria-label="Ver como">
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>
            <List size={14} strokeWidth={1.75} />Lista
          </button>
          <button type="button" aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>
            <Calendar size={14} strokeWidth={1.75} />Calendário
          </button>
        </div>
        <select className="input w-44" aria-label="Situação" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
          <option value="">Qualquer situação</option>
          <option>Agendada</option><option>Realizada</option><option>Cancelada</option><option>Falta</option>
        </select>
        {role === 'chefe' && (
          <label className="flex items-center gap-2 min-h-[40px] text-sm text-ink-700 cursor-pointer select-none">
            <input type="checkbox" checked={filterMine} onChange={e => setFilterMine(e.target.checked)} className="h-4 w-4 rounded border-ink-300 text-primary-700" />
            Só meus compromissos
          </label>
        )}
      </div>

      {/* A AGENDAR — itens sem data ainda. Fica no topo pra ninguém esquecer. */}
      {pending.length > 0 && (
        <section className="card overflow-hidden">
          <div className="card-head bg-amber-50">
            <h2 className="section-title"><CalendarClock size={16} strokeWidth={1.75} className="text-amber-700" />A agendar</h2>
            <Pill tom="attention">{pending.length} sem data definida</Pill>
          </div>
          <ul className="divide-y divide-line-soft">
            {pending.map(i => (
              <li key={i.id} className="px-4 md:px-5 py-3 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 sm:gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink-900">
                    {i.title || 'Compromisso'}
                    {(i as { category?: string }).category && <span className="ml-2 badge bg-ink-100 text-ink-600 align-middle">{(i as { category?: string }).category}</span>}
                  </p>
                  {!!(i as { participant_ids?: string[] }).participant_ids?.length && <p className="text-xs text-ink-500 mt-0.5">Participantes: {(i as { participant_ids?: string[] }).participant_ids!.map(profileName).join(', ')}</p>}
                  {i.notes && <p className="text-xs text-ink-500 mt-0.5">{i.notes}</p>}
                </div>
                <div className="flex flex-wrap gap-1 items-center sm:justify-end shrink-0">
                  {schedulingId === i.id ? (
                    <>
                      <input type="datetime-local" className="input w-auto text-sm" aria-label="Data e hora" value={scheduleValue} onChange={e => setScheduleValue(e.target.value)} />
                      <button disabled={!scheduleValue || setDate.isPending} onClick={() => setDate.mutate({ id: i.id, dt: scheduleValue })} className="btn-primary w-10 px-0" aria-label="Salvar data"><Check size={16} strokeWidth={1.75} /></button>
                      <button onClick={() => { setSchedulingId(null); setScheduleValue('') }} className="btn-icon" aria-label="Cancelar"><X size={16} strokeWidth={1.75} /></button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => { setSchedulingId(i.id); setScheduleValue('') }} className="btn-secondary btn-sm max-sm:h-10">Definir data</button>
                      <button onClick={() => navigate(`/agenda/${i.id}/editar`)} className="btn-icon" aria-label="Editar" title="Editar"><Edit size={16} strokeWidth={1.75} /></button>
                      <button onClick={async () => { if (await confirmar({ titulo: 'Excluir esta entrevista?', perigo: true })) deleteInterview.mutate(i.id) }} className="btn-icon hover:!text-red-600" aria-label="Excluir" title="Excluir"><Trash2 size={16} strokeWidth={1.75} /></button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {view === 'calendar' && (
        <section className="card p-4 md:p-5">
          <div className="flex items-center justify-between mb-3">
            <button onClick={() => setCurrentMonth(m => subMonths(m, 1))} className="btn-icon" aria-label="Mês anterior"><ChevronLeft size={18} strokeWidth={1.75} /></button>
            <h2 className="section-title capitalize">{format(currentMonth, 'MMMM yyyy', { locale: ptBR })}</h2>
            <button onClick={() => setCurrentMonth(m => addMonths(m, 1))} className="btn-icon" aria-label="Próximo mês"><ChevronRight size={18} strokeWidth={1.75} /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center mb-1">
            {['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map(d => <div key={d} className="lbl py-1">{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {/* First row offset */}
            {Array.from({ length: monthDays[0].getDay() }).map((_, i) => <div key={i} />)}
            {monthDays.map(day => {
              const di = dayInterviews(day)
              const isSelected = selectedDay && isSameDay(day, selectedDay)
              return (
                <button
                  key={day.toISOString()}
                  onClick={() => setSelectedDay(isSelected ? null : day)}
                  aria-pressed={!!isSelected}
                  aria-label={`${formatDate(day)}${di.length ? ` · ${di.length} compromisso${di.length > 1 ? 's' : ''}` : ''}`}
                  className={`aspect-square max-h-14 w-full rounded-lg flex flex-col items-center justify-center text-[13px] tnum transition-colors ${isSelected ? 'bg-primary-700 text-white font-semibold' : di.length > 0 ? 'bg-primary-50 text-ink-900 font-semibold hover:bg-primary-100' : 'hover:bg-ink-50 text-ink-700'}`}
                >
                  <span>{day.getDate()}</span>
                  {di.length > 0 && <span className={`w-1.5 h-1.5 rounded-full mt-0.5 ${isSelected ? 'bg-white' : 'bg-primary-700'}`} />}
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Lista de compromissos */}
      <div className="space-y-3">
        {selectedDay && (
          <div className="flex items-center gap-3">
            <h3 className="section-title">Compromissos de {formatDate(selectedDay)}</h3>
            <button onClick={() => setSelectedDay(null)} className="link-action">Limpar</button>
          </div>
        )}
        {displayInterviews && (
        <div className="card overflow-hidden">
          {displayInterviews.length === 0 && (
            <div className="empty-state"><p className="empty-text">Nenhum compromisso encontrado</p></div>
          )}
          <ul className="divide-y divide-line-soft">
            {displayInterviews?.map(i => {
              const d = parseLocal(i.scheduled_at)
              const isHoje = d && (d.toDateString() === new Date().toDateString() || noDia(i, new Date()))
              const emp = (i as { employee?: { id: string; full_name: string } }).employee
              const cand = (i as { candidate?: { id: string; full_name: string } }).candidate
              const vaga = (i as { vacancy?: { title: string } }).vacancy
              const pids = (i as { participant_ids?: string[] }).participant_ids
              const cat = (i as { category?: string }).category
              // Detalhes secundários juntos numa linha só, em vez de 5 linhas empilhadas
              const detalhes = [
                ...(((i as { employee_ids?: string[] }).employee_ids?.length
                  ? (i as { employee_ids: string[] }).employee_ids.map(eid => ({ id: eid, full_name: nomeColab(eid) || (eid === emp?.id ? emp?.full_name : undefined) }))
                  : emp ? [emp] : []
                ).filter(c => c.full_name).map(c => ({ label: 'Colaborador', value: c.full_name!, path: c.id ? `/colaboradores/${c.id}` : null }))),
                cand?.full_name && { label: 'Candidato', value: cand.full_name, path: cand.id ? `/candidatos/${cand.id}` : null },
                vaga?.title && { label: 'Vaga', value: vaga.title, path: null },
              ].filter(Boolean) as { label: string; value: string; path: string | null }[]

              return (
              <li key={i.id} className={`px-4 md:px-5 py-3.5 ${isHoje ? 'bg-[#EAF2ED]' : ''}`}>
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="flex-1 min-w-0 space-y-2">
                    {/* Título + o que é */}
                    <div>
                      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
                        <p className="font-semibold text-ink-900">{i.title || cand?.full_name || 'Compromisso'}</p>
                        {cat && cat !== i.title && <span className="badge bg-ink-100 text-ink-600">{cat}</span>}
                        <Pill tom={TOM_STATUS[i.status]}>{i.status}</Pill>
                      </div>
                      {/* Compromisso não tem duração nem modalidade — mostrar os
                          valores de preenchimento do banco inventava informação. */}
                      <p className="text-sm text-ink-500 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                        {isHoje && <Pill tom="today" className="mr-1">Hoje</Pill>}
                        <span className="stamp">
                          {formatLocalDateTime(i.scheduled_at)}
                          {i.end_date && ` → ${formatDate(i.end_date)}`}
                        </span>
                        {!i.end_date && cat !== 'Compromisso' && <span>· {i.duration_min}min</span>}
                        {cat !== 'Compromisso' && <span>· {i.modality}</span>}
                      </p>
                    </div>

                    {/* Onde é — clicável: link abre a reunião, endereço abre o mapa */}
                    {i.link_or_address && (
                      isMeetingLink(i.link_or_address) ? (
                        <a href={i.link_or_address} target="_blank" rel="noopener noreferrer"
                          className="btn-primary btn-sm max-sm:h-10">
                          <Video size={14} strokeWidth={1.75} /> Entrar na reunião
                        </a>
                      ) : (
                        <a href={mapsUrl(i.link_or_address)} target="_blank" rel="noopener noreferrer"
                          className="link-action !whitespace-normal inline-flex items-start gap-1.5">
                          <MapPin size={14} strokeWidth={1.75} className="flex-shrink-0 mt-0.5" /> {i.link_or_address}
                        </a>
                      )
                    )}

                    {/* Vínculos numa linha só */}
                    {detalhes.length > 0 && (
                      <p className="text-xs text-ink-500 flex flex-wrap gap-x-3 gap-y-0.5">
                        {detalhes.map(dt => (
                          <span key={dt.label}>
                            {dt.label}:{' '}
                            {dt.path
                              ? <button type="button" className="text-ink-700 hover:text-primary-700 hover:underline" onClick={() => navigate(dt.path!)}>{dt.value}</button>
                              : <span className="text-ink-700">{dt.value}</span>}
                          </span>
                        ))}
                      </p>
                    )}

                    {i.notes && <p className="text-xs text-ink-600 bg-ink-50 border border-line-soft rounded-lg px-2.5 py-1.5">{i.notes}</p>}
                    {!!pids?.length && (
                      <p className="text-xs text-ink-500">
                        Com: <span className="text-ink-700">{pids.map(profileName).join(', ')}</span>
                      </p>
                    )}
                  </div>
                  <div className="flex gap-0.5 items-center flex-wrap sm:justify-end shrink-0 -ml-2 sm:ml-0">
                    {i.status === 'Agendada' && (
                      <>
                        <button onClick={() => updateStatus.mutate({ id: i.id, status: 'Realizada', candidateId: i.candidate?.id })} className={`${btnAcao} !text-primary-700`} title="Marcar que aconteceu">Aconteceu</button>
                        <button onClick={() => updateStatus.mutate({ id: i.id, status: 'Cancelada', candidateId: i.candidate?.id })} className={btnAcao} title="Marcar como cancelada">Cancelada</button>
                        <button onClick={() => updateStatus.mutate({ id: i.id, status: 'Falta', candidateId: i.candidate?.id })} className={btnAcao} title="A pessoa não apareceu">Faltou</button>
                      </>
                    )}
                    <button onClick={() => navigate(`/agenda/${i.id}/editar`)} className="btn-icon" aria-label="Editar" title="Editar"><Edit size={16} strokeWidth={1.75} /></button>
                    <button onClick={async () => {
                      const serie = (i as { serie_id?: string | null }).serie_id
                      if (serie && i.scheduled_at) {
                        const doSerie = (interviews || []).filter(x => (x as { serie_id?: string | null }).serie_id === serie && (x.scheduled_at || '') >= i.scheduled_at!).length
                        if (doSerie > 1 && await confirmar({ titulo: 'Esta reunião se repete', texto: `Excluir também as próximas ${doSerie - 1} da série?`, confirmar: 'Esta e as próximas', cancelar: 'Só esta', perigo: true })) {
                          deleteInterview.mutate({ id: i.id, serie, desde: i.scheduled_at }); return
                        }
                      }
                      if (await confirmar({ titulo: 'Excluir compromisso?', perigo: true })) deleteInterview.mutate(i.id)
                    }} className="btn-icon hover:!text-red-600" aria-label="Excluir" title="Excluir"><Trash2 size={16} strokeWidth={1.75} /></button>
                  </div>
                </div>
              </li>
              )
            })}
          </ul>
        </div>
        )}
      </div>
    </div>
  )
}
