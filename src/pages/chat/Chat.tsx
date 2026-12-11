import { useState, useEffect, useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Send, MessageSquare, Search, MessageCircle, Plus, X, ArrowLeft } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { formatDate, getInitials } from '../../lib/utils'
import { format } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import toast from 'react-hot-toast'
import { PageHeader } from '../../components/ui/kit'
import { linhaDoTempo, naoRespondidas } from '../../lib/chat'

type Tab = 'colaboradores' | 'interno'

type EmpQuestion = {
  id: string
  employee_id: string
  message: string | null
  answer: string | null
  answered_at: string | null
  answered_by: string | null
  initiated_by_admin: boolean
  created_at: string
  employee?: { id: string; full_name: string; whatsapp?: string }
}

type Thread = {
  employee: { id: string; full_name: string; whatsapp?: string }
  messages: EmpQuestion[]
  unread: number
}

export default function Chat() {
  const { user, profile } = useAuth()
  const qc = useQueryClient()
  const [tab, setTab] = useState<Tab>('colaboradores')
  const [selectedEmployee, setSelectedEmployee] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [searchEmp, setSearchEmp] = useState('')
  const [internalMsg, setInternalMsg] = useState('')
  const [sendingInternal, setSendingInternal] = useState(false)
  const [showNewConv, setShowNewConv] = useState(false)
  const [newConvEmpId, setNewConvEmpId] = useState('')
  const [newConvMsg, setNewConvMsg] = useState('')
  const threadEndRef = useRef<HTMLDivElement>(null)
  const internalEndRef = useRef<HTMLDivElement>(null)

  const { data: questions } = useQuery({
    queryKey: ['chat-employee-questions'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_questions')
        .select('*, employee:employees(id, full_name, whatsapp)')
        .order('created_at', { ascending: false })
        .limit(500)
      if (error) throw error
      return ((data || []) as EmpQuestion[]).reverse()
    },
  })

  useEffect(() => {
    const channel = supabase.channel('chat-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'employee_questions' }, () => {
        qc.invalidateQueries({ queryKey: ['chat-employee-questions'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [qc])

  const { data: allEmployees } = useQuery({
    queryKey: ['chat-all-employees'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, full_name').eq('status', 'Ativo').order('full_name')
      if (error) throw error
      return data || []
    },
  })

  const { data: messages } = useQuery({
    queryKey: ['chat-messages'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('chat_messages')
        .select('*,user:user_profiles(id,full_name)')
        .order('created_at', { ascending: true })
        .limit(200)
      if (error) throw error
      return data || []
    },
  })

  useEffect(() => {
    const ch = supabase.channel('chat-internal')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, () => {
        qc.invalidateQueries({ queryKey: ['chat-messages'] })
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [qc])

  useEffect(() => {
    const ch = supabase.channel('chat-questions')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'employee_questions' }, () => {
        qc.invalidateQueries({ queryKey: ['chat-employee-questions'] })
      }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [qc])

  useEffect(() => { threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [questions, selectedEmployee])
  useEffect(() => { internalEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  const threads: Thread[] = questions
    ? Object.values(
        questions.reduce((acc: Record<string, Thread>, q) => {
          const emp = q.employee
          if (!emp) return acc
          if (!acc[emp.id]) acc[emp.id] = { employee: emp, messages: [], unread: 0 }
          acc[emp.id].messages.push(q)
          return acc
        }, {})
      ).map(t => ({ ...t, unread: naoRespondidas(t.messages) })).sort((a, b) => (linhaDoTempo(b.messages).at(-1)?.quando || '').localeCompare(linhaDoTempo(a.messages).at(-1)?.quando || ''))
    : []

  const filteredThreads = searchEmp
    ? threads.filter(t => t.employee.full_name.toLowerCase().includes(searchEmp.toLowerCase()))
    : threads

  const selectedThread = selectedEmployee ? threads.find(t => t.employee.id === selectedEmployee) ?? null : null
  const totalUnread = threads.reduce((s, t) => s + t.unread, 0)

  const answerQuestion = useMutation({
    mutationFn: async ({ id, answer }: { id: string; answer: string }) => {
      const { error } = await supabase
        .from('employee_questions')
        .update({ answer, answered_at: new Date().toISOString(), answered_by: profile?.full_name || 'RH' })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['chat-employee-questions'] }); setReply('') },
    onError: (e: Error) => toast.error(e.message),
  })

  const sendAdminMessage = useMutation({
    mutationFn: async ({ employeeId, message }: { employeeId: string; message: string }) => {
      const { error } = await supabase.from('employee_questions').insert({
        employee_id: employeeId,
        answer: message,
        answered_at: new Date().toISOString(),
        answered_by: profile?.full_name || 'RH',
        initiated_by_admin: true,
      })
      if (error) throw error
    },
    onSuccess: (_, { employeeId }) => {
      qc.invalidateQueries({ queryKey: ['chat-employee-questions'] })
      setReply('')
      setSelectedEmployee(employeeId)
      setShowNewConv(false)
      setNewConvEmpId('')
      setNewConvMsg('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const sendReply = async () => {
    if (!reply.trim() || !selectedThread) return
    const unanswered = selectedThread.messages.filter(m => !m.answer && m.message)
    if (unanswered.length > 0) {
      await answerQuestion.mutateAsync({ id: unanswered.at(-1)!.id, answer: reply.trim() })
      // As mensagens anteriores ficam respondidas por esta resposta (resposta vazia não
      // aparece na conversa); assim o sino e o contador não ficam presos nelas.
      const anteriores = unanswered.slice(0, -1).map(m => m.id)
      if (anteriores.length) {
        await supabase.from('employee_questions').update({ answer: '' }).in('id', anteriores).is('answer', null)
        qc.invalidateQueries({ queryKey: ['chat-employee-questions'] })
      }
    } else {
      await sendAdminMessage.mutateAsync({ employeeId: selectedThread.employee.id, message: reply.trim() })
    }
  }

  const sendInternal = async () => {
    if (!internalMsg.trim() || !user) return
    setSendingInternal(true)
    const { error } = await supabase.from('chat_messages').insert({ user_id: user.id, content: internalMsg.trim() })
    if (error) toast.error(error.message)
    else setInternalMsg('')
    setSendingInternal(false)
  }

  const waLink = (phone?: string) => {
    if (!phone) return null
    const digits = phone.replace(/\D/g, '')
    const number = digits.startsWith('55') ? digits : `55${digits}`
    return `https://wa.me/${number}`
  }

  // Repaginação 12/2026: o chat ocupa a altura da tela (lista e conversa rolam
  // por dentro); no celular, com a conversa aberta, o título e as abas saem da
  // frente para sobrar espaço de leitura. Balões: os do RH no verde do sistema,
  // os da pessoa em branco sobre o fundo papel; letra maior no celular.
  const conversaAberta = tab === 'colaboradores' && !!selectedThread
  const hora = (q: string) => format(new Date(q), "d MMM 'às' HH:mm", { locale: ptBR })

  return (
    <div className="flex flex-col h-[calc(100dvh-112px)] min-h-[26rem]">
      <div className={`space-y-4 mb-4 ${conversaAberta ? 'hidden md:block' : ''}`}>
        <PageHeader title="Chat" />

        <div className="tabbar">
          <button
            onClick={() => setTab('colaboradores')}
            className={`tab ${tab === 'colaboradores' ? 'tab-on' : ''}`}
          >
            Com as colaboradoras
            {totalUnread > 0 && (
              <span className="min-w-[20px] h-5 px-1.5 inline-flex items-center justify-center rounded-full bg-amber-400 text-amber-900 font-mono text-[11px] font-medium leading-none">{totalUnread}</span>
            )}
          </button>
          <button
            onClick={() => setTab('interno')}
            className={`tab ${tab === 'interno' ? 'tab-on' : ''}`}
          >
            Equipe do escritório
          </button>
        </div>
      </div>

      {tab === 'colaboradores' ? (
        <div className="flex gap-4 flex-1 min-h-0">
          {/* Lista — no celular ocupa a tela toda; some quando abre uma conversa */}
          <div className={`w-full md:w-72 flex-shrink-0 card flex-col overflow-hidden ${selectedEmployee ? 'hidden md:flex' : 'flex'}`}>
            <div className="p-3 border-b border-line space-y-2">
              <div className="relative">
                <Search size={16} strokeWidth={1.75} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none" />
                <input
                  className="input pl-9 text-sm w-full"
                  placeholder="Buscar colaborador..."
                  aria-label="Buscar colaborador"
                  value={searchEmp}
                  onChange={e => setSearchEmp(e.target.value)}
                />
              </div>
              <button
                className="btn-ghost w-full text-primary-700 max-sm:h-10"
                aria-expanded={showNewConv}
                onClick={() => { setShowNewConv(v => !v); setNewConvEmpId(''); setNewConvMsg('') }}
              >
                <Plus size={15} strokeWidth={1.75} />
                Nova mensagem
              </button>
              {showNewConv && (
                <div className="rounded-lg border border-line-soft bg-ink-50 p-3 space-y-2">
                  <select
                    className="input text-sm w-full"
                    aria-label="Colaborador"
                    value={newConvEmpId}
                    onChange={e => setNewConvEmpId(e.target.value)}
                  >
                    <option value="">Selecionar colaborador...</option>
                    {allEmployees?.map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                  </select>
                  <textarea
                    className="input text-sm w-full resize-none"
                    rows={2}
                    aria-label="Mensagem"
                    placeholder="Mensagem..."
                    value={newConvMsg}
                    onChange={e => setNewConvMsg(e.target.value)}
                  />
                  <div className="flex items-center justify-end gap-1">
                    <button className="btn-ghost btn-sm" onClick={() => setShowNewConv(false)}>Cancelar</button>
                    <button
                      className="btn-primary btn-sm"
                      disabled={!newConvEmpId || !newConvMsg.trim() || sendAdminMessage.isPending}
                      onClick={() => { if (newConvEmpId && newConvMsg.trim()) sendAdminMessage.mutate({ employeeId: newConvEmpId, message: newConvMsg.trim() }) }}
                    >Enviar</button>
                  </div>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-line-soft">
              {filteredThreads.length === 0 && (
                <div className="empty-state">
                  <MessageSquare size={22} strokeWidth={1.75} className="mx-auto mb-2 text-ink-300" />
                  <p className="empty-text">Nenhuma mensagem ainda</p>
                </div>
              )}
              {filteredThreads.map(t => {
                const last = linhaDoTempo(t.messages).at(-1)
                const ativa = selectedEmployee === t.employee.id
                return (
                  <button
                    key={t.employee.id}
                    onClick={() => setSelectedEmployee(t.employee.id)}
                    aria-current={ativa ? 'true' : undefined}
                    className={`w-full text-left px-3 py-3 transition-colors focus-visible:outline-offset-[-2px] ${ativa ? 'bg-primary-50' : 'hover:bg-ink-50'}`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-ink-100 flex items-center justify-center text-[13px] font-semibold text-ink-600 flex-shrink-0">
                        {getInitials(t.employee.full_name)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-center gap-2">
                          <p className={`text-sm truncate ${t.unread > 0 ? 'font-semibold text-ink-900' : 'font-medium text-ink-800'}`}>{t.employee.full_name || '—'}</p>
                          {t.unread > 0 && (
                            <span className="min-w-[20px] h-5 px-1.5 inline-flex items-center justify-center rounded-full bg-amber-400 text-amber-900 font-mono text-[11px] font-medium flex-shrink-0" aria-label={`${t.unread} sem resposta`}>{t.unread}</span>
                          )}
                        </div>
                        <p className="text-[13px] text-ink-500 truncate mt-0.5">{last?.texto || ''}</p>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Conversa */}
          {selectedThread ? (
            <div className="flex-1 min-w-0 card flex flex-col overflow-hidden">
              <div className="px-3 md:px-4 py-2.5 border-b border-line flex items-center gap-3">
                <button onClick={() => setSelectedEmployee(null)} className="btn-icon md:hidden -ml-1" aria-label="Voltar">
                  <ArrowLeft size={18} strokeWidth={1.75} />
                </button>
                <div className="w-9 h-9 rounded-full bg-ink-100 flex items-center justify-center text-ink-600 font-semibold text-[13px] flex-shrink-0">
                  {getInitials(selectedThread.employee.full_name)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-[15px] text-ink-900 truncate">{selectedThread.employee.full_name}</p>
                  {waLink(selectedThread.employee.whatsapp) && (
                    <a
                      href={waLink(selectedThread.employee.whatsapp)!}
                      target="_blank"
                      rel="noreferrer"
                      className="link-action text-xs inline-flex items-center gap-1 w-fit"
                    >
                      <svg viewBox="0 0 24 24" className="w-3 h-3 fill-current flex-shrink-0" aria-hidden><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                      Abrir WhatsApp
                    </a>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto overscroll-contain bg-ink-50 px-3 py-4 md:p-5 space-y-3">
                {linhaDoTempo(selectedThread.messages).map(m => m.de === 'pessoa' ? (
                  <div key={m.chave} className="flex flex-col items-start">
                    <div className="max-w-[85%] md:max-w-md bg-white border border-line text-ink-900 px-3.5 py-2.5 rounded-xl rounded-bl-sm text-[15px] md:text-sm leading-[22px] md:leading-5 whitespace-pre-wrap break-words">{m.texto}</div>
                    <p className="text-[11.5px] text-ink-400 mt-1 px-1">{hora(m.quando)}</p>
                  </div>
                ) : (
                  <div key={m.chave} className="flex flex-col items-end">
                    <div className="max-w-[85%] md:max-w-md bg-primary-700 text-white px-3.5 py-2.5 rounded-xl rounded-br-sm text-[15px] md:text-sm leading-[22px] md:leading-5 whitespace-pre-wrap break-words">{m.texto}</div>
                    <p className="text-[11.5px] text-ink-400 mt-1 px-1 text-right">
                      {hora(m.quando)}
                      {m.autor ? ` · ${m.autor}` : ''}
                    </p>
                  </div>
                ))}
                <div ref={threadEndRef} />
              </div>

              <div className="border-t border-line p-2.5 md:p-3 flex gap-2">
                <input
                  className="input flex-1 min-w-0"
                  aria-label="Mensagem"
                  placeholder={selectedThread.messages.some(m => !m.answer && m.message) ? 'Responder...' : 'Enviar mensagem...'}
                  value={reply}
                  onChange={e => setReply(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendReply() } }}
                />
                <button onClick={sendReply} disabled={!reply.trim()} className="btn-primary w-11 md:w-10 px-0 shrink-0" aria-label="Enviar">
                  <Send size={16} strokeWidth={1.75} />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 card hidden md:flex items-center justify-center">
              <div className="text-center">
                <MessageCircle size={32} strokeWidth={1.5} className="mx-auto mb-3 text-ink-300" />
                <p className="empty-title">Selecione um colaborador</p>
                <p className="empty-text">As mensagens enviadas pelo portal aparecem aqui</p>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="card flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto overscroll-contain bg-ink-50 px-3 py-4 md:p-5 space-y-3">
            {messages?.length === 0 && (
              <div className="empty-state"><p className="empty-text">Nenhuma mensagem ainda.</p></div>
            )}
            {messages?.map(m => {
              const isOwn = m.user_id === user?.id
              const nome = (m as { user?: { full_name: string } }).user?.full_name
              return (
                <div key={m.id} className={`flex gap-2 items-end ${isOwn ? 'flex-row-reverse' : 'flex-row'}`}>
                  {!isOwn && (
                    <div className="w-8 h-8 rounded-full bg-white border border-line flex items-center justify-center text-xs font-semibold text-ink-600 flex-shrink-0 mb-5">
                      {getInitials(nome || 'U')}
                    </div>
                  )}
                  <div className={`max-w-[80%] md:max-w-md flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                    <div className={`px-3.5 py-2.5 rounded-xl text-[15px] md:text-sm leading-[22px] md:leading-5 break-words ${isOwn ? 'bg-primary-700 text-white rounded-br-sm' : 'bg-white border border-line text-ink-900 rounded-bl-sm'}`}>
                      {!isOwn && <p className="text-xs font-semibold mb-0.5 text-ink-600">{nome}</p>}
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                    <p className="text-[11.5px] text-ink-400 mt-1 px-1">{formatDate(m.created_at, 'HH:mm')}</p>
                  </div>
                </div>
              )
            })}
            <div ref={internalEndRef} />
          </div>
          <div className="border-t border-line p-2.5 md:p-3 flex gap-2">
            <input
              className="input flex-1 min-w-0"
              aria-label="Mensagem para a equipe"
              placeholder="Mensagem para a equipe..."
              value={internalMsg}
              onChange={e => setInternalMsg(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendInternal() } }}
            />
            <button onClick={sendInternal} disabled={!internalMsg.trim() || sendingInternal} className="btn-primary w-11 md:w-10 px-0 shrink-0" aria-label="Enviar">
              <Send size={16} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
