import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, X, Trash2, Settings, Check } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { format } from 'date-fns'
import { formatDate } from '../../lib/utils'
import toast from 'react-hot-toast'
import { PageHeader, Cartao, Pill, Stamp } from '../../components/ui/kit'

type Tab = 'registrar' | 'gestao'
type ActType = { id: string; name: string }
type ActLog = {
  id: string; user_id: string; activity_date: string; activity_name: string
  notes: string | null; done: boolean | null; assigned_by: string | null
  user?: { full_name: string }
}
type Person = { id: string; full_name: string }

export default function ActivitiesPage() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const uid = user?.id

  const [tab, setTab] = useState<Tab>('registrar')
  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [targetUser, setTargetUser] = useState('')   // dono do dia (vazio = eu)
  const [pickedName, setPickedName] = useState('')
  const [isOther, setIsOther] = useState(false)
  const [customName, setCustomName] = useState('')
  const [notes, setNotes] = useState('')
  const [manageOpen, setManageOpen] = useState(false)
  const [newType, setNewType] = useState('')
  const [gestaoMonth, setGestaoMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [gestaoPerson, setGestaoPerson] = useState('')

  const ownerId = targetUser || uid || ''

  const { data: people } = useQuery({
    queryKey: ['activity-people'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id,full_name').order('full_name')
      if (error) throw error
      return (data || []) as Person[]
    },
  })
  const nameOf = (id: string | null) => people?.find(p => p.id === id)?.full_name || '—'

  // Lista pré-cadastrada é POR USUÁRIO (cada login tem a sua)
  const { data: types } = useQuery({
    queryKey: ['activity-types', uid],
    queryFn: async () => {
      const { data, error } = await supabase.from('activity_types').select('id,name').eq('user_id', uid).order('name')
      if (error) throw error
      return (data || []) as ActType[]
    },
    enabled: !!uid,
  })

  const { data: dayLogs } = useQuery({
    queryKey: ['activity-logs-day', ownerId, date],
    queryFn: async () => {
      const { data, error } = await supabase.from('activity_logs').select('*')
        .eq('user_id', ownerId).eq('activity_date', date).order('created_at')
      if (error) throw error
      return (data || []) as ActLog[]
    },
    enabled: !!ownerId,
  })

  const { data: allLogs } = useQuery({
    queryKey: ['activity-logs-all', gestaoMonth],
    queryFn: async () => {
      const start = gestaoMonth + '-01'
      const [y, m] = gestaoMonth.split('-').map(Number)
      const end = format(new Date(y, m, 0), 'yyyy-MM-dd')
      const { data, error } = await supabase.from('activity_logs')
        .select('*, user:user_profiles!activity_logs_user_id_fkey(full_name)')
        .gte('activity_date', start).lte('activity_date', end)
        .order('activity_date', { ascending: false })
      if (error) throw error
      return (data || []) as ActLog[]
    },
    enabled: tab === 'gestao',
  })

  const addType = useMutation({
    mutationFn: async (name: string) => {
      const n = name.trim()
      if (!n) throw new Error('Escreva o nome')
      // evita duplicar
      if (types?.some(t => t.name.toLowerCase() === n.toLowerCase())) return
      const { error } = await supabase.from('activity_types').insert({ name: n, user_id: uid })
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['activity-types', uid] }); setNewType('') },
    onError: (e: Error) => toast.error(e.message),
  })

  const delType = useMutation({
    mutationFn: async (typeId: string) => {
      const { error } = await supabase.from('activity_types').delete().eq('id', typeId)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['activity-types', uid] }),
    onError: (e: Error) => toast.error(e.message),
  })

  const addLog = useMutation({
    mutationFn: async () => {
      const name = (isOther ? customName : pickedName).trim()
      if (!name) throw new Error('Escolha uma atividade')
      if (!ownerId) throw new Error('Sessão inválida')
      const { error } = await supabase.from('activity_logs').insert({
        user_id: ownerId, activity_date: date, activity_name: name,
        notes: notes.trim() || null, done: null, assigned_by: uid,
      })
      if (error) throw error
      // Vira memória: atividade digitada no "Outro" entra na MINHA lista pré-cadastrada
      if (isOther && !types?.some(t => t.name.toLowerCase() === name.toLowerCase())) {
        await supabase.from('activity_types').insert({ name, user_id: uid })
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['activity-logs-day', ownerId, date] })
      qc.invalidateQueries({ queryKey: ['activity-types', uid] })
      setPickedName(''); setIsOther(false); setCustomName(''); setNotes('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const setDone = useMutation({
    mutationFn: async ({ logId, value }: { logId: string; value: boolean | null }) => {
      const { error } = await supabase.from('activity_logs').update({ done: value }).eq('id', logId)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['activity-logs-day', ownerId, date] })
      qc.invalidateQueries({ queryKey: ['activity-logs-all', gestaoMonth] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const delLog = useMutation({
    mutationFn: async (logId: string) => {
      const { error } = await supabase.from('activity_logs').delete().eq('id', logId)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['activity-logs-day', ownerId, date] })
      qc.invalidateQueries({ queryKey: ['activity-logs-all', gestaoMonth] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const canAdd = (isOther ? customName.trim().length > 0 : pickedName.length > 0)
  const isOtherPerson = ownerId !== uid
  const gestaoList = (allLogs || []).filter(l => !gestaoPerson || l.user_id === gestaoPerson)

  // Repaginação 12/2026: "Feito / Não" como botões do sistema (verde = feito,
  // vermelho = não feito), sem símbolos soltos; alvo de toque de 40px no celular.
  const DoneToggle = ({ log }: { log: ActLog }) => (
    <div className="inline-flex rounded-lg border border-line overflow-hidden text-[12.5px] shrink-0" role="group" aria-label="Situação">
      <button onClick={() => setDone.mutate({ logId: log.id, value: log.done === true ? null : true })}
        aria-pressed={log.done === true}
        className={`inline-flex items-center gap-1 h-8 max-sm:h-10 px-2.5 font-medium transition-colors ${log.done === true ? 'bg-primary-700 text-white' : 'bg-white text-ink-600 hover:bg-ink-50'}`}>
        <Check size={14} strokeWidth={2} />Feito
      </button>
      <button onClick={() => setDone.mutate({ logId: log.id, value: log.done === false ? null : false })}
        aria-pressed={log.done === false}
        className={`inline-flex items-center gap-1 h-8 max-sm:h-10 px-2.5 font-medium transition-colors border-l border-line ${log.done === false ? 'bg-red-600 text-white' : 'bg-white text-ink-600 hover:bg-ink-50'}`}>
        <X size={14} strokeWidth={2} />Não
      </button>
    </div>
  )

  const chip = (on: boolean) =>
    `inline-flex items-center gap-1 h-8 max-sm:h-10 px-3 rounded-lg text-[13px] font-medium border transition-colors ${on ? 'bg-primary-700 text-white border-primary-700' : 'bg-white border-line text-ink-700 hover:border-line-strong hover:bg-ink-50'}`

  // Repaginação 12/2026: PageHeader sem frase de explicação; no computador o
  // checklist do dia (o que pede ação) fica à esquerda e o "adicionar" ao lado.
  return (
    <div className="space-y-5">
      <PageHeader title="Atividades" />

      <div className="tabbar">
        {([['registrar', 'Minhas atividades'], ['gestao', 'De toda a equipe']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`tab ${tab === k ? 'tab-on' : ''}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'registrar' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:max-w-xl">
            <div>
              <label className="label" htmlFor="ativ-dono">Dia de</label>
              <select id="ativ-dono" className="input" value={targetUser} onChange={e => setTargetUser(e.target.value)}>
                <option value="">Eu</option>
                {people?.filter(p => p.id !== uid).map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ativ-data">Data</label>
              <input id="ativ-data" type="date" className="input" value={date} onChange={e => setDate(e.target.value)} />
            </div>
          </div>
          {isOtherPerson && (
            <p className="notice">
              <span>Você está montando o dia de <strong>{nameOf(ownerId)}</strong> — as atividades aparecem como tarefa pra ela marcar.</span>
            </p>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] gap-5 items-start">
            {/* Adicionar (no celular vem antes do checklist, como sempre foi) */}
            <Cartao
              className="lg:order-2"
              titulo="Adicionar atividade"
              acao={
                <button onClick={() => setManageOpen(v => !v)} className="btn-ghost btn-sm -mr-2" aria-expanded={manageOpen}>
                  <Settings size={14} strokeWidth={1.75} /> Gerenciar lista
                </button>
              }
            >
              <div className="space-y-4">
                {manageOpen && (
                  <div className="rounded-lg border border-line-soft bg-ink-50 p-3 space-y-2.5">
                    <p className="lbl">Lista pré-cadastrada (o X exclui)</p>
                    <div className="flex gap-2">
                      <input className="input flex-1 min-w-0 text-sm" placeholder="Ex: Manual e POP, Contrato, Apresentação..." value={newType}
                        aria-label="Nova atividade da lista"
                        onChange={e => setNewType(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && newType.trim()) addType.mutate(newType) }} />
                      <button className="btn-primary shrink-0" disabled={!newType.trim() || addType.isPending} onClick={() => addType.mutate(newType)} aria-label="Adicionar à lista"><Plus size={16} strokeWidth={1.75} /></button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {types?.map(t => (
                        <span key={t.id} className="inline-flex items-center gap-0.5 bg-white border border-line rounded-lg pl-2.5 text-[13px] text-ink-700">
                          {t.name}
                          <button onClick={() => delType.mutate(t.id)} className="inline-flex items-center justify-center w-7 h-7 max-sm:w-9 max-sm:h-9 rounded-lg text-ink-400 hover:text-red-600" aria-label={`Excluir ${t.name} da lista`}><X size={13} strokeWidth={1.75} /></button>
                        </span>
                      ))}
                      {!types?.length && <span className="text-xs text-ink-500">Nenhuma atividade ainda — adicione acima ou use "+ Outro".</span>}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {types?.map(t => (
                    <button key={t.id} onClick={() => { setPickedName(t.name); setIsOther(false) }}
                      aria-pressed={!isOther && pickedName === t.name}
                      className={chip(!isOther && pickedName === t.name)}>
                      {t.name}
                    </button>
                  ))}
                  <button onClick={() => { setIsOther(true); setPickedName('') }}
                    aria-pressed={isOther}
                    className={`${chip(isOther)} ${isOther ? '' : 'border-dashed !border-ink-300 !text-ink-500'}`}>
                    + Outro
                  </button>
                </div>
                {isOther && (
                  <input className="input" placeholder="Descreva a atividade (fica salva pra reusar)" aria-label="Atividade" value={customName} onChange={e => setCustomName(e.target.value)} />
                )}

                <textarea className="input" rows={2} aria-label="Observação" placeholder="Observação (opcional) — ex: contrato do fulano; objetivo da apresentação..." value={notes} onChange={e => setNotes(e.target.value)} />

                <div className="flex justify-end">
                  <button className="btn-primary w-full sm:w-auto" disabled={!canAdd || addLog.isPending} onClick={() => addLog.mutate()}>
                    <Plus size={16} strokeWidth={1.75} /> {addLog.isPending ? 'Adicionando...' : 'Adicionar ao checklist'}
                  </button>
                </div>
              </div>
            </Cartao>

            {/* Checklist do dia */}
            <Cartao
              className="lg:order-1"
              titulo={isOtherPerson ? `Checklist de ${nameOf(ownerId)}` : 'Seu checklist'}
              acao={<Stamp>{formatDate(date)}</Stamp>}
              semPadding
            >
              {dayLogs?.length === 0 && (
                <div className="empty-state py-10"><p className="empty-text">Nada no checklist deste dia ainda.</p></div>
              )}
              <ul className="divide-y divide-line-soft">
                {dayLogs?.map(l => (
                  <li key={l.id} className={`flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-4 md:px-5 py-3 ${l.done === false ? 'bg-red-50' : ''}`}>
                    <div className="min-w-0 flex-1 basis-48">
                      <p className={`text-sm font-semibold ${l.done === true ? 'text-ink-500 line-through decoration-ink-300' : 'text-ink-900'}`}>{l.activity_name}</p>
                      {l.notes && <p className="text-[13px] text-ink-500 mt-0.5">{l.notes}</p>}
                      {l.assigned_by && l.assigned_by !== l.user_id && (
                        <p className="text-xs text-ink-500 mt-0.5">Atribuído por {nameOf(l.assigned_by)}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-auto">
                      <DoneToggle log={l} />
                      <button onClick={() => delLog.mutate(l.id)} className="btn-icon hover:!text-red-600" aria-label={`Excluir ${l.activity_name}`}><Trash2 size={16} strokeWidth={1.75} /></button>
                    </div>
                  </li>
                ))}
              </ul>
            </Cartao>
          </div>
        </div>
      )}

      {tab === 'gestao' && (
        <div className="space-y-4">
          <div className="toolbar justify-start">
            <input type="month" className="input w-auto" aria-label="Mês" value={gestaoMonth} onChange={e => setGestaoMonth(e.target.value)} />
            <select className="input w-auto" aria-label="Pessoa" value={gestaoPerson} onChange={e => setGestaoPerson(e.target.value)}>
              <option value="">Todas as pessoas</option>
              {people?.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </div>
          <div className="card overflow-hidden">
            {gestaoList.length === 0 ? (
              <div className="empty-state"><p className="empty-text">Nenhuma atividade registrada neste mês.</p></div>
            ) : (
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Atividade</th>
                    <th>Pessoa</th>
                    <th>Data</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {gestaoList.map(l => (
                    <tr key={l.id} className={l.done === true ? 'row-done' : undefined}>
                      <td>
                        <div className="min-w-0">
                          <p className="font-semibold">{l.activity_name}</p>
                          {l.notes && <p className="text-[13px] font-normal text-ink-500 mt-0.5">{l.notes}</p>}
                          {l.assigned_by && l.assigned_by !== l.user_id && (
                            <p className="text-xs font-normal text-ink-500 mt-0.5">Atribuído por {nameOf(l.assigned_by)}</p>
                          )}
                        </div>
                      </td>
                      <td data-label="Pessoa">{l.user?.full_name || '—'}</td>
                      <td data-label="Data"><Stamp>{formatDate(l.activity_date)}</Stamp></td>
                      <td data-label="Situação">
                        {l.done === true && <Pill tom="done">Feito</Pill>}
                        {l.done === false && <Pill tom="late">Não feito</Pill>}
                        {l.done == null && <Pill tom="attention">Pendente</Pill>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
