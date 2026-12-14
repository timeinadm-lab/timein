import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { LogOut, KeyRound, Eye, EyeOff, Clock, Plus, ChevronDown, ChevronLeft, ChevronRight, X, CalendarDays, Trash2, Download, MessageCircle, Send, Home, CreditCard, AlertTriangle, Hourglass, Pencil, Check, FileText, Paperclip, ClipboardCheck } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, formatCurrency, hojeISO, tipoDoVinculo, pagaPorDiaria, ehTemporario, recebeMensal, salarioConsultoria } from '../../lib/utils'
import { podeAcessarPortal } from '../../lib/vinculo'
import { format, getDaysInMonth, startOfMonth, endOfMonth } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { PageHeader, Fatos, Fato, Pill, Stamp, Secao } from '../../components/ui/kit'
import { EmptyState } from '../../components/ui/Skeleton'
import JornadaAviso from './JornadaAviso'
import { linhaDoTempo } from '../../lib/chat'
import { comprimirImagem, extensaoDoArquivo, comNovaTentativa } from '../../lib/imagem'
import InstalarPortal from './InstalarPortal'
import { CampoHora, horaAgora, temRelogioNativo } from './CampoHora'
import PortalQualidade from './PortalQualidade'
import { jornadaDoVinculo, desvioDoDia, textoDoDesvio, TOLERANCIA_MIN, minutosLiquidos } from '../../lib/jornada'
import type { VinculoJornada } from '../../lib/jornada'
import { semanasDeHoras, horasNaSemana } from '../../lib/jornadaPessoa'
import type { VinculoPerfil, RegistroPerfil } from '../../lib/jornadaPessoa'

// Ela desistiu num diálogo de confirmação: não é erro, não mostra aviso
const CANCELADO = '__cancelado__'

type Tab = 'home' | 'folha' | 'agenda' | 'gastos' | 'qualidade' | 'duvidas'

export default function PortalHome() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const employeeId = localStorage.getItem('portal_employee_id')
  // localStorage pode devolver null (sessão antiga/limpa) — sem o fallback, o
  // .split() abaixo quebrava a tela toda
  const employeeName = localStorage.getItem('portal_employee_name') || ''
  const token = localStorage.getItem('portal_token')
  const [tab, setTab] = useState<Tab>('home')
  // Tocar de novo na aba em que já está volta para o começo dela (ex.: sai do
  // checklist aberto e mostra a lista) — 27/11/2026
  const [recomecar, setRecomecar] = useState(0)
  const [folhaMonth, setFolhaMonth] = useState(format(new Date(), 'yyyy-MM'))

  // Toda comunicação com o banco passa por funções portal_* validadas no servidor.
  const rpc = async <T,>(fn: string, args: Record<string, unknown>): Promise<T> => {
    let { data, error } = await supabase.rpc(fn, args)
    // Sinal do celular caiu no meio ("TypeError: Load failed" no iPhone, "Failed to
    // fetch" no Android): tenta mais 2 vezes antes de mostrar erro (27/11/2026)
    for (let t = 1; error && t <= 2 && /load failed|failed to fetch|networkerror|network request failed/i.test(error.message); t++) {
      await new Promise(r => setTimeout(r, 1200 * t))
      ;({ data, error } = await supabase.rpc(fn, args))
    }
    if (error) {
      // Só sai do portal quando a SESSÃO acabou (código 28000). Antes qualquer
      // erro com "invalid" na mensagem derrubava o login — a pessoa entrava e
      // era jogada para fora sem saber por quê.
      const sessaoAcabou = (error as { code?: string }).code === '28000' || /sess[aã]o inv[aá]lida|expirad/i.test(error.message)
      console.error('[portal]', fn, error)
      if (sessaoAcabou) {
        toast.error('Sua sessão expirou. Entre de novo.')
        localStorage.removeItem('portal_token'); navigate('/portal')
      } else {
        const semRede = /load failed|failed to fetch|networkerror|network request failed/i.test(error.message)
        toast.error(semRede ? 'Sem conexão agora. Confira a internet e tente de novo — nada do que já estava salvo se perdeu.' : 'Erro no portal (' + fn + '): ' + error.message, { id: 'erro-' + fn, duration: 8000 })
      }
      throw error
    }
    return data as T
  }
  const sealClosed = () => {
    localStorage.removeItem('portal_token')
    localStorage.removeItem('portal_employee_id')
    localStorage.removeItem('portal_employee_name')
    localStorage.removeItem('portal_session_ts')
  }

  const [reportFile, setReportFile] = useState<File | null>(null)
  const [showPontoModal, setShowPontoModal] = useState(false)
  // Relatório feito no sistema (aba Qualidade) escolhido no lugar de anexar arquivo — 27/11/2026
  const [reportSistema, setReportSistema] = useState<{ pdf: string; titulo: string } | null>(null)
  const [escolhendoRelatorio, setEscolhendoRelatorio] = useState(false)
  const reportRef = useRef<HTMLInputElement>(null)

  // Agenda state
  const [agendaForm, setAgendaForm] = useState<{ clientId: string; clientName: string } | null>(null)
  const [agendaEntry, setAgendaEntry] = useState({ planned_date: '', unit_id: '', notes: '' })
  const [reschedAgenda, setReschedAgenda] = useState<{ id: string; date: string } | null>(null)
  // Calendário único da agenda: dia aberto, filtro por cliente e a troca em andamento
  const [diaAgenda, setDiaAgenda] = useState<string | null>(null)
  // Aba Ponto: lista dos clientes sem registro no mês fica fechada
  const [verSemMovimento, setVerSemMovimento] = useState(false)
  const [agendaCliente, setAgendaCliente] = useState('')
  type AgendaItem = {
    id: string; planned_date: string; planned_time?: string | null; notes?: string | null; hours_expected?: number | null
    client_id?: string | null; unit_id?: string | null; unit?: { name: string } | null; created_by_admin?: boolean
    original_date?: string | null; original_client_id?: string | null
  }
  type ItemAgenda = {
    tipo: 'escala' | 'visita' | 'feita' | 'falta' | 'troca'
    clientId: string; linkId?: string; agenda?: AgendaItem; feita?: boolean; alterada?: boolean; horario?: string
    aviso?: { id: string; client_id: string; type: 'falta' | 'troca'; notice_date: string; swap_work_date?: string | null; reason?: string | null }
  }
  const [troca, setTroca] = useState<{ agenda: AgendaItem; modo: 'cliente' | 'dia'; cliente: string; unidade: string; data: string; motivo: string } | null>(null)
  const [agendaMonth, setAgendaMonth] = useState(format(new Date(), 'yyyy-MM'))
  // Modal do dia clicado no calendário da escala (avisar falta / trocar dia)
  const [dayModal, setDayModal] = useState<{ date: string; linkId: string } | null>(null)
  const [noticeAction, setNoticeAction] = useState<'' | 'falta' | 'troca-folgar' | 'troca-trabalhar'>('')
  const [noticeForm, setNoticeForm] = useState({ reason: '', otherDate: '' })

  useEffect(() => {
    if (!token) { navigate('/portal'); return }
    const ts = Number(localStorage.getItem('portal_session_ts') || '0')
    const eightHours = 8 * 60 * 60 * 1000
    if (Date.now() - ts > eightHours) {
      sealClosed()
      toast('Sessão expirada. Faça login novamente.')
      navigate('/portal')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, navigate])

  // Tudo num só lugar, validado no servidor: vínculos, unidades, agenda, avisos, mensagens
  type PortalBase = {
    links: Record<string, unknown>[]
    units: Record<string, unknown>[]
    notices: Record<string, unknown>[]
    questions: Record<string, unknown>[]
    agenda: Record<string, unknown>[]
  }
  const { data: base, error: baseError } = useQuery({
    queryKey: ['portal-base', employeeId],
    queryFn: () => rpc<PortalBase>('portal_base', { p_token: token }),
    enabled: !!token,
  })

  useEffect(() => {
    if (baseError && ((baseError as { code?: string }).code === '28000' || /sess[aã]o inv[aá]lida|expirad/i.test((baseError as Error).message))) {
      sealClosed(); navigate('/portal')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseError])

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const links = base?.links as any[] | undefined
  const allUnits = base?.units as any[] | undefined
  // A agenda do portal_base só traz dias de hoje em diante: dia combinado que
  // já passou sem registro sumia. portal_agenda (migração 056) traz o mês
  // inteiro; juntamos as duas. Sem a migração, fica só a de hoje em diante.
  const { data: relatoriosProntos } = useQuery({
    queryKey: ['portal-relatorios-ponto'],
    enabled: !!token && showPontoModal,
    retry: false,
    queryFn: async () => {
      const d = await rpc<{ relatorios: { id: string; titulo: string; data: string; status: string; pdf_url: string | null; client_id: string | null }[] }>('portal_relatorios', { p_token: token })
      return (d?.relatorios || []).filter(r => r.status === 'finalizado' && r.pdf_url)
    },
  })
  const { data: agendaDoMes } = useQuery({
    queryKey: ['portal-agenda-mes', employeeId, agendaMonth],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('portal_agenda', { p_token: token, p_month: agendaMonth })
      if (error) { console.warn('portal_agenda:', error.message); return [] }
      return (data || []) as any[]
    },
    enabled: !!token,
  })
  // Auditorias GR em que ela é a auditora (migração 105). Ficam FORA da agenda
  // de visitas de propósito: não entram na folha, na previsão nem em "dia sem
  // registro". Lidas direto da ficha: mudou lá, muda aqui. Sem a 105, nada.
  type AuditoriaGRPortal = { id: string; fornecedor: string; planta?: string | null; data: string; horario?: string | null; realizada_em?: string | null
    endereco?: string | null; cidade?: string | null; uf?: string | null; local?: string | null; contato?: string | null; telefone?: string | null; produtos?: string | null }
  const { data: auditoriasGR } = useQuery({
    queryKey: ['portal-auditorias-gr', employeeId, agendaMonth],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('portal_auditorias_gr', { p_token: token, p_month: agendaMonth })
      if (error) { console.warn('portal_auditorias_gr:', error.message); return [] }
      return (data || []) as AuditoriaGRPortal[]
    },
    enabled: !!token,
  })
  // Agenda do mês que está na FOLHA (pode ser outro mês que o da aba Agenda):
  // o fixo de consultoria vê "consultorias realizadas × programadas"
  const { data: agendaDaFolha } = useQuery({
    queryKey: ['portal-agenda-mes', employeeId, folhaMonth],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('portal_agenda', { p_token: token, p_month: folhaMonth })
      if (error) { console.warn('portal_agenda:', error.message); return [] }
      return (data || []) as any[]
    },
    enabled: !!token,
  })
  // Vínculo que vale no dia: começou e não terminou. Desvinculou/encerrou =
  // contract_end_date no último dia. Agenda e avisos de depois disso somem.
  // A folha é a exceção: fica mais um dia (podeAcessarPortal) para fechar o ponto.
  const vinculoValeNoDia = (clientId: string | null | undefined, dia: string) =>
    !!clientId && (links || []).some((l: { client_id?: string; client?: { id: string }; start_date?: string | null; contract_end_date?: string | null }) =>
      (l.client_id || l.client?.id) === clientId
      && (!l.start_date || dia >= l.start_date)
      && (!l.contract_end_date || dia <= l.contract_end_date))
  const agenda = (() => {
    const futura = (base?.agenda as any[] | undefined) || []
    const doMes = agendaDoMes || []
    if (!base && !agendaDoMes) return undefined
    const vistos = new Set(futura.map(a => a.id))
    return [...doMes.filter(a => !vistos.has(a.id)), ...futura]
      .filter(a => vinculoValeNoDia(a.client_id, String(a.planned_date)))
      .sort((a, b) => String(a.planned_date).localeCompare(String(b.planned_date)))
  })()
  const notices = (base?.notices as any[] | undefined)
    ?.filter(n => vinculoValeNoDia(n.client_id, String(n.notice_date)))
  const myDuvidas = base?.questions as any[] | undefined

  type Notice = { id: string; client_id: string; type: 'falta' | 'troca'; notice_date: string; swap_work_date?: string | null; reason?: string | null }

  const lastChatSeen = Number(localStorage.getItem(`portal_chat_seen_${employeeId}`) || '0')
  const unreadChats = myDuvidas?.filter(d => {
    const answeredAt = (d as { answered_at?: string }).answered_at
    return !!answeredAt && new Date(answeredAt).getTime() > lastChatSeen
  }).length ?? 0
  const markChatSeen = () => localStorage.setItem(`portal_chat_seen_${employeeId}`, Date.now().toString())

  const addNotice = useMutation({
    mutationFn: async (n: { client_id: string; type: 'falta' | 'troca'; notice_date: string; swap_work_date?: string | null; reason?: string | null }) => {
      await rpc('portal_save_notice', { p_token: token, p_payload: n })
    },
    onSuccess: (_d, vars) => {
      toast.success(vars.type === 'falta' ? 'Falta avisada! O RH foi notificado.' : 'Troca de dia registrada!')
      { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) }
      setDayModal(null)
      setNoticeAction('')
      setNoticeForm({ reason: '', otherDate: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteNotice = useMutation({
    mutationFn: async (noticeId: string) => {
      await rpc('portal_delete_notice', { p_token: token, p_id: noticeId })
    },
    onSuccess: () => {
      toast.success('Aviso removido.')
      { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) }
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Dados de um mês (visitas + gastos), validados no servidor
  type PortalMonth = { visits: Record<string, unknown>[]; expenses: Record<string, unknown>[] }
  const { data: monthFolha } = useQuery({
    queryKey: ['portal-month', employeeId, folhaMonth],
    queryFn: () => rpc<PortalMonth>('portal_month', { p_token: token, p_month: folhaMonth }),
    enabled: !!token,
  })
  const { data: monthAgenda } = useQuery({
    queryKey: ['portal-month', employeeId, agendaMonth],
    queryFn: () => rpc<PortalMonth>('portal_month', { p_token: token, p_month: agendaMonth }),
    enabled: !!token && tab === 'agenda',
  })
  const agendaVisits = monthAgenda?.visits as any[] | undefined
  // Horas por semana (091): a semana que vira o mês (29/09 a 05/10) conta inteira,
  // então busca também os registros do mês anterior e do seguinte — só para quem usa
  const temHorasSemana = ((links || []) as { work_schedule_type?: string }[]).some(l => l.work_schedule_type === 'horas')
  const { data: visitasVizinhas } = useQuery({
    queryKey: ['portal-month-vizinhos', employeeId, folhaMonth],
    queryFn: async () => {
      const mesDe = (n: number) => { const [a, m] = folhaMonth.split('-').map(Number); const d = new Date(a, m - 1 + n, 15); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
      const meses = await Promise.all([-1, 1].map(n => rpc<PortalMonth>('portal_month', { p_token: token, p_month: mesDe(n) })))
      return meses.flatMap(x => x?.visits || [])
    },
    enabled: !!token && temHorasSemana,
  })

  // Valor da visita (Consultoria) = valor da vistoria da unidade × (horas da visita ÷ horas da semana), limitado ao valor cheio.
  // Semana cheia em uma unidade só = valor inteiro daquela unidade; dividiu entre unidades = proporcional em cada.
  const calcVisitAmount = (unitRate: number | null, checkIn: string, checkOut: string, weeklyQuota: number | null) => {
    if (!unitRate) return null
    const hours = calcDurationMin(checkIn, checkOut) / 60
    if (hours <= 0) return null
    const factor = weeklyQuota && weeklyQuota > 0 ? Math.min(1, hours / weeklyQuota) : 1
    return Math.round(unitRate * factor * 100) / 100
  }

  const addAgenda = useMutation({
    mutationFn: async () => {
      if (!agendaForm || !agendaEntry.planned_date) throw new Error('Selecione um dia')
      const unit = (allUnits as { id: string; name: string }[] | undefined)?.find(u => u.id === agendaEntry.unit_id)
      // Consultoria planeja só o DIA (sem horário) + observação opcional. O horário é preenchido ao confirmar a visita.
      await rpc('portal_save_agenda', { p_token: token, p_payload: {
        client_id: agendaForm.clientId,
        unit_id: agendaEntry.unit_id || null,
        planned_date: agendaEntry.planned_date,
        notes: agendaEntry.notes || (unit ? unit.name : null),
      } })
    },
    onSuccess: () => {
      toast.success('Agenda atualizada!')
      { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) }
      setAgendaForm(null)
      setAgendaEntry({ planned_date: '', unit_id: '', notes: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteAgenda = useMutation({
    mutationFn: async (id: string) => {
      await rpc('portal_delete_agenda', { p_token: token, p_id: id })
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) },
  })

  // Remarcar a data de uma visita planejada — guarda a data original; o chefe vê na agenda dela
  const rescheduleAgenda = useMutation({
    mutationFn: async ({ id, newDate, currentDate, originalDate }: { id: string; newDate: string; currentDate: string; originalDate: string | null }) => {
      await rpc('portal_reschedule_agenda', { p_token: token, p_id: id, p_new_date: newDate, p_original: originalDate || currentDate })
    },
    onSuccess: () => {
      toast.success('Visita remarcada!')
      { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) }
      setReschedAgenda(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const trocarVisita = useMutation({
    mutationFn: async () => {
      if (!troca) return
      const a = troca.agenda
      await rpc('portal_trocar_visita', {
        p_token: token,
        p_id: a.id,
        p_nova_data: troca.modo === 'dia' ? troca.data : null,
        p_novo_cliente: troca.modo === 'cliente' ? troca.cliente : null,
        p_nova_unidade: troca.modo === 'cliente' ? (troca.unidade || null) : null,
        p_motivo: troca.motivo.trim() || null,
      })
    },
    onSuccess: () => {
      toast.success('Troca registrada. A equipe foi avisada.')
      qc.invalidateQueries({ queryKey: ['portal-base', employeeId] })
      qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] })
      setTroca(null)
    },
    onError: (e: Error) => toast.error(/portal_trocar_visita|function/i.test(e.message) ? 'Troca ainda não disponível — avise o RH (migração 060).' : e.message),
  })

  const registrarPonto = useMutation({
    mutationFn: async () => {
      if (!pontoForm.client_id) throw new Error('Selecione o cliente')
      if (!pontoForm.visit_date) throw new Error('Informe a data')
      const link = getLinkForClient(pontoForm.client_id, pontoForm.visit_date)
      const fimContrato = link?.contract_end_date ? String(link.contract_end_date).slice(0, 10) : ''
      // A carência só mantém a folha visível no dia seguinte. Ponto com data
      // depois do último dia continua proibido (o banco recusa do mesmo jeito).
      if (fimContrato && pontoForm.visit_date > fimContrato)
        throw new Error('Esse dia é depois do fim do contrato. Dá para registrar até o último dia.')
      const isConsultoria = effectiveType(link) === 'Consultoria'

      // Trabalhei / Folga / Faltei vale para Fixo e Consultoria (pedido de 29/09).
      // Folga e falta não têm horário, unidade nem valor.
      // Folga e Falta só para quem recebe mensal; os demais só registram trabalho
      const isNormal = !recebeMensal(link) || pontoForm.day_type === 'normal'
      if (isNormal && (!pontoForm.check_in || !pontoForm.check_out))
        throw new Error('Informe os horários de entrada e saída')
      // Folga/falta num dia que já é folga pela escala não faz sentido (e mascararia falta de outro dia)
      if (!isNormal && !isConsultoria && isDayOff(link, pontoForm.visit_date))
        throw new Error('Este dia já é sua folga pela escala. Não precisa registrar folga nem falta.')
      if (!isNormal && !pontoForm.unavailability_reason)
        throw new Error(pontoForm.day_type === 'feriado' ? 'Informe o motivo da folga' : 'Informe o motivo da falta')
      if (isConsultoria && isNormal && !pontoForm.unit_id && getLinkUnitsForClient(pontoForm.client_id).length > 0)
        throw new Error('Escolha a unidade')

      // Trabalhou menos que a jornada do vínculo? Ela confirma sabendo que o RH é informado
      if (isNormal) {
        const j = jornadaDoVinculo(link as VinculoJornada)
        const d = j ? desvioDoDia({ check_in: pontoForm.check_in, check_out: pontoForm.check_out }, j) : null
        if (j && d && (d.difMin < -TOLERANCIA_MIN || d.atrasoMin > TOLERANCIA_MIN || d.saidaCedoMin > TOLERANCIA_MIN)) {
          const ok = await confirmar({
            titulo: 'Você trabalhou menos que a jornada',
            texto: `${textoDoDesvio(d, j)}.\n\nAo confirmar, o RH será informado de que você trabalhou menos neste dia.`,
            confirmar: 'Confirmar e informar o RH',
            cancelar: 'Corrigir horário',
          })
          if (!ok) throw new Error(CANCELADO)
        }
      }

      // Registrou num dia que NÃO estava combinado, tendo dia em aberto no mesmo
      // cliente? Pergunta o que aconteceu. Sem isso o combinado ficava pendente
      // pra sempre e o painel acusava "não apareceu" sem saber que ela foi noutro dia.
      // Só Consultoria: o fixo trabalha pela escala, não troca dia de visita
      let trocarAgendaId: string | null = null
      if (isConsultoria && isNormal && !editingPontoId) {
        const doDia = (agenda || []).some(a =>
          a.planned_date === pontoForm.visit_date && (a as { client_id?: string }).client_id === pontoForm.client_id)
        if (!doDia) {
          const abertos = (agenda || [])
            .filter(a => (a as { client_id?: string }).client_id === pontoForm.client_id)
            .filter(a => !(folhaVisits || []).some(v =>
              v.visit_date === a.planned_date && v.client_id === pontoForm.client_id && v.check_out))
            .sort((a, b) => Math.abs(+new Date(a.planned_date) - +new Date(pontoForm.visit_date))
                          - Math.abs(+new Date(b.planned_date) - +new Date(pontoForm.visit_date)))
          const maisProximo = abertos[0]
          if (maisProximo) {
            // Antes era "OK = troquei / Cancelar = a mais" na caixinha do navegador:
            // ninguém sabia o que o Cancelar fazia. Agora cada botão diz o que é.
            const trocar = await confirmar({
              titulo: `Você tinha visita combinada em ${formatDate(maisProximo.planned_date)}`,
              texto: `Esta visita de ${formatDate(pontoForm.visit_date)} substitui aquela, ou é uma visita a mais?\n\nO RH é avisado nos dois casos.`,
              confirmar: 'Troquei o dia',
              cancelar: 'É uma visita a mais',
            })
            // A troca só é gravada DEPOIS que o registro salvar (antes, se o registro
            // desse erro, a agenda já tinha sido mexida)
            if (trocar) trocarAgendaId = maisProximo.id
          }
        }
      }

      // Relatório: consultoria sempre; Volante em qualquer cobertura (consultoria ou fixo).
      // NÃO bloqueia o check-in — sem anexo o registro fica com pendência visível
      // no portal, na ficha do colaborador e na tela de pagamento.
      // Cobertura por diária (antigo freela) também entrega relatório
      const isVolante = link?.service_type === 'Volante' || pagaPorDiaria(link)
      let reportPending = false
      if (isNormal && (isConsultoria || isVolante) && !reportFile && !reportSistema) {
        const existing = editingPontoId
          ? (((monthFolha?.visits as { id: string; report_url?: string }[] | undefined) || []).find(v => v.id === editingPontoId))
          : null
        if (!existing?.report_url) reportPending = true
      }

      // Visitas do mesmo cliente/mês já carregadas (sem nova consulta ao banco)
      const sameMonthVisits = ((monthFolha?.visits as { id: string; client_id: string; visit_date: string; check_in?: string; check_out?: string }[] | undefined) || [])
        .filter(v => v.client_id === pontoForm.client_id && v.visit_date.slice(0, 7) === pontoForm.visit_date.slice(0, 7) && v.id !== editingPontoId)

      // Fixo: um registro por dia — duplicado infla horas e dias trabalhados (Consultoria pode ter 2+ visitas/dia)
      if (!isConsultoria && !editingPontoId && sameMonthVisits.some(v => v.visit_date === pontoForm.visit_date)) {
        throw new Error(`Já existe um registro em ${formatDate(pontoForm.visit_date)} — toque no lápis do registro para editar.`)
      }

      // Consultoria: valor da visita pela fórmula unidade × (horas ÷ semana cheia)
      let visitAmount: number | null = null
      let extraApproval: string | null = null
      let proposedAmount: number | null = null
      if (isConsultoria && isNormal) {
        const unit = getLinkUnitsForClient(pontoForm.client_id).find(u => u.id === pontoForm.unit_id)
        visitAmount = calcVisitAmount(unit?.visit_rate ?? null, pontoForm.check_in, pontoForm.check_out, Number(link?.weekly_hours_quota) || null)

        // Visita abaixo do combinado → desconto proporcional. Confirma com a pessoa antes de lançar.
        const quotaH = Number(link?.weekly_hours_quota) || null
        if (visitAmount != null && unit?.visit_rate && quotaH && visitAmount < Number(unit.visit_rate)) {
          const hrs = calcDurationMin(pontoForm.check_in, pontoForm.check_out) / 60
          const ok = await confirmar({
            titulo: `Visita com ${hrs.toFixed(1)}h de ${quotaH}h combinadas`,
            texto: `Valor proporcional: R$ ${visitAmount.toFixed(2)} (visita cheia: R$ ${Number(unit.visit_rate).toFixed(2)}).\n\nConfirmar o lançamento com esse valor?`,
            confirmar: 'Lançar assim',
            cancelar: 'Corrigir horário',
          })
          if (!ok) throw new Error('Lançamento cancelado — confira os horários e registre novamente.')
        }

        // Acima do combinado de HORAS no mês (tolerância de 1h): a visita registra, mas o
        // pagamento fica "aguardando" — o chefe é notificado e decide se paga o excedente.
        const monthlyQuota = Number((link as { monthly_hours_quota?: number } | undefined)?.monthly_hours_quota) || null
        const thisHours = calcDurationMin(pontoForm.check_in, pontoForm.check_out) / 60
        if (visitAmount != null && monthlyQuota && thisHours > 0) {
          const hoursSoFar = sameMonthVisits.reduce((s, v) => s + calcDurationMin((v.check_in || '').slice(0,5), (v.check_out || '').slice(0,5)) / 60, 0)
          if (hoursSoFar + thisHours > monthlyQuota + 1) {
            extraApproval = 'pendente'
            proposedAmount = visitAmount
            visitAmount = null
          }
        }
      }

      // Fixo: troca de dia (sem pagamento extra) ou dia extra (pago a salário ÷ 30) — mutuamente exclusivos
      const isSwap = !isConsultoria && isNormal && pontoForm.is_swap && !!pontoForm.swapped_from
      const isExtra = !isConsultoria && isNormal && pontoForm.is_extra && !isSwap
      // Fixo: valor não calculado automaticamente — admin define no painel de visitas
      const fixoProposedAmount = isExtra && link?.monthly_amount ? Math.round((Number(link.monthly_amount) / 30) * 100) / 100 : null

      const payload: Record<string, unknown> = {
        ...(editingPontoId ? { id: editingPontoId } : {}),
        client_id: pontoForm.client_id,
        visit_date: pontoForm.visit_date,
        check_in: isNormal ? pontoForm.check_in : null,
        check_out: isNormal ? pontoForm.check_out : null,
        break_start: isNormal && !isConsultoria ? (pontoForm.break_start || null) : null,
        break_end: isNormal && !isConsultoria ? (pontoForm.break_end || null) : null,
        is_holiday: !isNormal && pontoForm.day_type === 'feriado',
        is_unavailable: !isNormal && pontoForm.day_type === 'indisponivel',
        // Motivo da falta ou da folga (o RH vê os dois)
        unavailability_reason: !isNormal ? pontoForm.unavailability_reason : null,
        observations: pontoForm.observations || null,
        unit_id: isConsultoria && isNormal ? (pontoForm.unit_id || null) : null,
        unit_name: isConsultoria && isNormal ? (pontoForm.unit_name || null) : null,
        visit_rate: isConsultoria && isNormal ? visitAmount : null,
        extra_approval: isConsultoria ? extraApproval : (isExtra ? 'pendente' : null),
        proposed_amount: isConsultoria ? proposedAmount : fixoProposedAmount,
        is_extra: isExtra,
        extra_amount: null, // admin define o valor no painel de Visitas
        is_swap: isSwap,
        swapped_from: isSwap ? pontoForm.swapped_from : null,
      }

      const recordId = await rpc<string>('portal_save_visit', { p_token: token, p_payload: payload })

      // Visita salva: agora sim move a visita combinada para este dia
      let trocaFalhou = false
      if (trocarAgendaId) {
        const { error: eTroca } = await supabase.rpc('portal_trocar_dia_agenda', { p_token: token, p_id: trocarAgendaId, p_nova_data: pontoForm.visit_date })
        if (eTroca) trocaFalhou = true
      }

      // Upload atestado (falta) ou relatório (consultoria) — o arquivo vai pro storage e a URL é gravada via função.
      // Se o envio falhar o registro já está salvo; antes a falha era engolida
      // e a pessoa achava que o atestado tinha ido.
      const anexosFalhos: string[] = []
      const enviar = async (original: File, pasta: string, campo: string, nome: string) => {
        try {
          // Foto diminuída antes de subir (continua legível): 3–5 MB viram ~0,5 MB. PDF vai igual.
          const file = await comprimirImagem(original)
          const ext = extensaoDoArquivo(file)
          const path = `${pasta}/${employeeId}/${recordId}_${Date.now()}.${ext}` // nome único: o portal só pode criar arquivo (migração 070)
          const { error: upErr } = await comNovaTentativa(() => supabase.storage.from('arquivos').upload(path, file, { upsert: false, contentType: file.type || undefined }))
          if (upErr) throw upErr
          await rpc('portal_set_visit_file', { p_token: token, p_id: recordId, p_field: campo, p_url: path })
        } catch {
          anexosFalhos.push(nome)
        }
      }
      if (atestadoFile && recordId) await enviar(atestadoFile, 'atestados', 'atestado_url', 'atestado')
      if (reportFile && recordId && (isConsultoria || link?.service_type === 'Volante' || pagaPorDiaria(link))) {
        await enviar(reportFile, 'relatorios', 'report_url', 'relatório')
      } else if (reportSistema && recordId) {
        try { await rpc('portal_set_visit_file', { p_token: token, p_id: recordId, p_field: 'report_url', p_url: reportSistema.pdf }) }
        catch { anexosFalhos.push('relatório') }
      }

      return { reportPending, anexosFalhos, trocaFalhou }
    },
    onSuccess: (result) => {
      toast.success(editingPontoId ? 'Registro atualizado!' : pontoForm.day_type === 'feriado' ? 'Folga registrada!' : pontoForm.day_type === 'indisponivel' ? 'Falta registrada!' : 'Registro salvo!')
      if (result?.anexosFalhos?.length) {
        toast.error(`O registro foi salvo, mas o ${result.anexosFalhos.join(' e o ')} não foi enviado. Toque no lápis do registro e anexe de novo.`, { duration: 9000 })
      }
      if (result?.trocaFalhou) {
        toast('A visita foi salva, mas a troca de dia não foi registrada na agenda. Avise o RH.', { duration: 8000 })
      }
      if (result?.reportPending) {
        toast('Relatório pendente. Anexe depois tocando no lápis do registro.', { duration: 7000 })
      }
      qc.invalidateQueries({ queryKey: ['portal-month', employeeId] })
      qc.invalidateQueries({ queryKey: ['portal-base', employeeId] })
      qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] })
      if (pontoForm.visit_date) setFolhaMonth(pontoForm.visit_date.slice(0, 7))
      setShowPontoModal(false)
      setPontoForm(EMPTY_PONTO)
      setAtestadoFile(null)
      setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false)
      setEditingPontoId(null)
    },
    onError: (e: Error) => { if (e.message !== CANCELADO) toast.error(e.message) },
  })

  const deletePonto = useMutation({
    mutationFn: async (visitId: string) => {
      await rpc('portal_delete_visit', { p_token: token, p_id: visitId })
    },
    onSuccess: () => {
      toast.success('Registro excluído.')
      qc.invalidateQueries({ queryKey: ['portal-month', employeeId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const [editingPontoId, setEditingPontoId] = useState<string | null>(null)
  const EMPTY_PONTO = {
    visit_date: hojeISO(),
    client_id: '',
    day_type: 'normal' as 'normal' | 'feriado' | 'indisponivel',
    check_in: '', check_out: '',
    break_start: '', break_end: '',
    unavailability_reason: '',
    observations: '',
    unit_id: '', unit_name: '',
    is_extra: false,
    is_swap: false, swapped_from: '',
  }
  const [pontoForm, setPontoForm] = useState(EMPTY_PONTO)
  const [digitarHora, setDigitarHora] = useState(false) // escape: relógio do celular não abre → digita
  const [atestadoFile, setAtestadoFile] = useState<File | null>(null)
  const atestadoRef = useRef<HTMLInputElement>(null)
  const [mostrarObs, setMostrarObs] = useState(false)
  useEffect(() => { if (!showPontoModal) setMostrarObs(false) }, [showPontoModal])
  // Com a janela aberta, a página de trás não rola (no iPhone o arrasto
  // levava a tela junto e a janela parecia sumir)
  useEffect(() => {
    if (!showPontoModal) return
    const els = [document.documentElement, document.body]
    const antes = els.map(e => e.style.overflow)
    els.forEach(e => { e.style.overflow = 'hidden' })
    return () => els.forEach((e, i) => { e.style.overflow = antes[i] })
  }, [showPontoModal])
  const [expenseForm, setExpenseForm] = useState({ description: '', amount: '', category: 'Reembolso', notes: '' })
  const [showExpForm, setShowExpForm] = useState(false)
  const [expenseFile, setExpenseFile] = useState<File | null>(null)
  const expFormFileRef = useRef<HTMLInputElement>(null)
  const [uploadingExpId, setUploadingExpId] = useState<string | null>(null)
  const expReceiptRef = useRef<HTMLInputElement>(null)
  const [pendingExpenseUpload, setPendingExpenseUpload] = useState<string | null>(null)

  // Mesmos vínculos do base (portal_base devolve todas as colunas do vínculo).
  // A folha fica visível no dia seguinte ao fim (carência de 1 dia, horário de
  // Brasília) para a pessoa fechar o ponto. O RH pode reabrir só a folha até
  // ponto_liberado_ate (inclusive). Registrar um dia DEPOIS do fim continua
  // barrado em clientesDoDia, no envio do ponto e no banco.
  const _today = hojeISO()
  const folhaLinks = links?.filter((l: Record<string, unknown>) => {
    if (!podeAcessarPortal({
      contract_end_date: (l.contract_end_date as string | null | undefined) ?? null,
      ponto_liberado_ate: (l.ponto_liberado_ate as string | null | undefined) ?? null,
    }, _today)) return false
    if (!ehTemporario(l)) return true
    const start = (l.start_date as string) || ''
    return !start || start <= _today
  })
  // Contrato que acabou no mês passado: a folha do mês corrente não tem dia
  // lançável. Abre no mês do último dia, uma vez, para ela achar o plantão.
  const mesFolhaAjustado = useRef(false)
  useEffect(() => {
    if (mesFolhaAjustado.current || !folhaLinks) return
    mesFolhaAjustado.current = true
    if (!folhaLinks.length) return
    const mes = format(new Date(), 'yyyy-MM')
    if (mesTemDiaNoContrato(folhaLinks as { start_date?: string; contract_end_date?: string }[], mes)) return
    const fins = (folhaLinks as { contract_end_date?: string }[])
      .map(l => l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : '')
      .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f))
      .sort()
    const fim = fins[fins.length - 1]
    if (fim && fim.slice(0, 7) !== mes) setFolhaMonth(fim.slice(0, 7))
  }, [folhaLinks])
  // Em vigor = último dia inclusive. A carência não entra: não dá para
  // planejar visita nova num contrato que já acabou.
  const contratoEmVigor = (l: { contract_end_date?: string | null }) => {
    const fim = l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : ''
    return !fim || fim >= _today
  }

  type FolhaLink = { id: string; service_type: string; coverage_type?: string; pay_mode?: string; is_temporary?: boolean; start_date?: string; contract_end_date?: string; ponto_liberado_ate?: string | null; monthly_amount?: number; work_schedule?: string; work_schedule_type?: string; daily_hours?: number; work_start?: string | null; work_end?: string | null; break_minutes?: number | null; days_off?: number[]; schedule_anchor_date?: string; weekly_hours_quota?: number; monthly_hours_quota?: number; visits_per_week?: number; link_units?: { unit_id: string; unit_name: string; visit_rate?: number }[]; client?: { id: string; name: string } }

  // Pode haver mais de um vínculo no mesmo cliente (ex: consultoria fixa +
  // freela de cobertura). Nesse caso o dia manda: se a data cai dentro do
  // período do freela, o registro é do freela; fora dele, é do vínculo fixo.
  // Antes um .find() cru pegava sempre o primeiro e o outro ficava invisível.
  const getLinkForClient = (clientId: string, dateStr?: string) => {
    const doCliente = (folhaLinks as FolhaLink[] | undefined)?.filter(l => l.client?.id === clientId) || []
    if (doCliente.length <= 1) return doCliente[0]
    const dia = dateStr || hojeISO()
    const freelaDoDia = doCliente.find(l =>
      ehTemporario(l) &&
      (!l.start_date || dia >= l.start_date) &&
      (!l.contract_end_date || dia <= l.contract_end_date))
    return freelaDoDia || doCliente.find(l => !ehTemporario(l)) || doCliente[0]
  }

  // Volante: o comportamento do portal segue coverage_type (Fixo ou Consultoria), não service_type
  const effectiveType = (link: FolhaLink | undefined) => tipoDoVinculo(link)

  // Dia de folga pela escala: 5x2/6x1 = dias fixos da semana; 12x36 = alterna a partir da âncora (dia sim, dia não)
  const isDayOff = (link: FolhaLink | undefined, dateStr: string) => {
    if (!link || !dateStr) return false
    if (effectiveType(link) === 'Consultoria') return false
    // Escala do cliente e horas na semana não têm folga fixa (folga antiga gravada não vale)
    if (link.work_schedule_type === 'cliente' || link.work_schedule_type === 'horas') return false
    if (link.work_schedule_type === '12x36' && link.schedule_anchor_date) {
      const diff = Math.round((new Date(dateStr + 'T12:00:00').getTime() - new Date(link.schedule_anchor_date + 'T12:00:00').getTime()) / 86400000)
      return ((diff % 2) + 2) % 2 === 1 // âncora é dia de trabalho; o seguinte é folga
    }
    if (!link.days_off?.length) return false
    const weekday = new Date(dateStr + 'T12:00:00').getDay()
    return link.days_off.includes(weekday)
  }

  // A escala tem dias de trabalho conhecidos? (5x2/6x1 com folga fixa, ou 12x36 com âncora)
  const hasKnownSchedule = (link: FolhaLink | undefined) =>
    !!link && effectiveType(link) !== 'Consultoria' && link.work_schedule_type !== 'cliente' && link.work_schedule_type !== 'horas' &&
    !(link as { so_acesso?: boolean | null }).so_acesso &&
    (!!link.days_off?.length || (link.work_schedule_type === '12x36' && !!link.schedule_anchor_date))

  // Dias da escala sem preenchimento (até ontem). Dias cobertos por "troca de dia" não contam como pendentes.
  const getPendingDays = (link: FolhaLink | undefined) => {
    if (!link || !hasKnownSchedule(link)) return []
    const monthStart = startOfMonth(new Date(folhaMonth + '-15'))
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(23, 59, 59, 0)
    const monthEnd = endOfMonth(new Date(folhaMonth + '-15'))
    // Vínculo encerrado: não cobra dias depois do último dia (auditoria de 17/10/2026)
    const linkEnd = link.contract_end_date ? new Date(link.contract_end_date + 'T12:00:00') : null
    const limit = [monthEnd, yesterday, ...(linkEnd ? [linkEnd] : [])].reduce((a, b) => (b < a ? b : a))
    // Só conta a partir da data de início do vínculo (não cobra dias antes de ser contratado)
    const linkStart = link.start_date ? new Date(link.start_date + 'T12:00:00') : monthStart
    const effectiveStart = linkStart > monthStart ? linkStart : monthStart
    if (limit < effectiveStart) return []
    const clientVisits = (folhaVisits || []).filter(v => v.client_id === link.client?.id)
    const filled = new Set(clientVisits.map(v => v.visit_date))
    const swappedFrom = new Set(clientVisits.map(v => (v as { swapped_from?: string }).swapped_from).filter(Boolean))
    // Dias com aviso (falta avisada ou troca combinada) não são cobrados como pendentes
    const noticed = new Set((notices || []).filter(n => n.client_id === link.client?.id).map(n => n.notice_date))
    const pending: string[] = []
    const d = new Date(effectiveStart)
    while (d <= limit) {
      const ds = d.toISOString().slice(0, 10)
      if (!isDayOff(link, ds) && !filled.has(ds) && !swappedFrom.has(ds) && !noticed.has(ds)) pending.push(ds)
      d.setDate(d.getDate() + 1)
    }
    return pending
  }

  // Troca combinada pela agenda: ao registrar ponto no dia trocado, pré-preenche a troca
  useEffect(() => {
    if (!showPontoModal || editingPontoId || !pontoForm.visit_date || !pontoForm.client_id) return
    const trocaNotice = (notices as Notice[] | undefined)?.find(n =>
      n.type === 'troca' && n.client_id === pontoForm.client_id && n.swap_work_date === pontoForm.visit_date)
    if (trocaNotice && !pontoForm.is_swap && !pontoForm.is_extra) {
      setPontoForm(p => ({ ...p, is_swap: true, swapped_from: trocaNotice.notice_date }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPontoModal, pontoForm.visit_date, pontoForm.client_id, notices])

  const folhaVisits = monthFolha?.visits as any[] | undefined
  const myExpenses = monthFolha?.expenses as any[] | undefined

  const submitExpense = useMutation({
    mutationFn: async () => {
      // Aceita "18,50" e "18.50" (o teclado do iPhone usa vírgula)
      const valor = Number(String(expenseForm.amount).replace(/\./g, (m, i, t) => t.indexOf(',') >= 0 ? '' : m).replace(',', '.'))
      if (!expenseForm.description.trim() || !(valor > 0)) throw new Error('Preencha a descrição e o valor')
      const id = await rpc<string>('portal_add_expense', { p_token: token, p_payload: {
        description: expenseForm.description.trim(),
        amount: valor,
        // Só reembolso: ajuda de custo e vale-transporte são de CLT, não se aplicam
        category: 'Reembolso',
        notes: expenseForm.notes || null,
        reference_month: folhaMonth,
      } })
      // Comprovante escolhido no próprio pedido: envia junto
      if (expenseFile && id) await uploadReceipt(id, expenseFile)
      return id
    },
    onSuccess: () => {
      toast.success(expenseFile ? 'Reembolso solicitado!' : 'Reembolso solicitado! Anexe o comprovante na lista.')
      qc.invalidateQueries({ queryKey: ['portal-month', employeeId] })
      setExpenseForm({ description: '', amount: '', category: 'Reembolso', notes: '' })
      setExpenseFile(null)
      setShowExpForm(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const uploadReceipt = async (expenseId: string, original: File) => {
    setUploadingExpId(expenseId)
    try {
      // Foto diminuída antes de subir (continua legível). PDF vai igual.
      const file = await comprimirImagem(original)
      const ext = extensaoDoArquivo(file)
      const path = `receipts/${employeeId}/${expenseId}_${Date.now()}.${ext}` // nome único (migração 070)
      const { error: upErr } = await comNovaTentativa(() => supabase.storage.from('arquivos').upload(path, file, { upsert: false, contentType: file.type || undefined }))
      if (upErr) {
        console.error('[portal] comprovante', upErr)
        toast.error('O comprovante não foi enviado. Toque em "Anexar comprovante" no pedido e tente de novo.', { duration: 8000 })
        return
      }
      await rpc('portal_set_expense_receipt', { p_token: token, p_id: expenseId, p_url: path })
      qc.invalidateQueries({ queryKey: ['portal-month', employeeId] })
      toast.success('Comprovante enviado!')
    } catch (e) {
      // Antes, falha ao ligar o arquivo ao pedido (ou ao diminuir a foto) sumia calada
      // quando o anexo era feito pela lista: a pessoa achava que tinha ido
      console.error('[portal] comprovante', e)
      toast.error('O comprovante não foi enviado. Toque em "Anexar comprovante" no pedido e tente de novo.', { duration: 8000 })
    } finally {
      setUploadingExpId(null)
      setPendingExpenseUpload(null)
    }
  }

  // Saída menor que entrada = turno que vira a meia-noite (ex: 12x36 noturno 19:00 → 07:00)
  const calcDurationMin = (ci: string, co: string) => {
    if (!ci || !co || ci === co) return 0
    const [h1, m1] = ci.split(':').map(Number)
    const [h2, m2] = co.split(':').map(Number)
    const diff = (h2 * 60 + m2) - (h1 * 60 + m1)
    return diff > 0 ? diff : diff + 24 * 60
  }

  const downloadFolha = () => {
    const monthLabel = new Date(folhaMonth + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
    const esc = (t: unknown) => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
    const regs = (folhaVisits || []) as { visit_date: string; client_id: string; check_in?: string; check_out?: string; break_start?: string; break_end?: string
      is_unavailable?: boolean; is_holiday?: boolean; is_extra?: boolean; is_swap?: boolean; unavailability_reason?: string; observations?: string; unit_name?: string; client?: { name: string } }[]
    // Horas líquidas: desconta o intervalo do dia ou, sem ele, o do contrato
    const minDoDia = (v: typeof regs[number]) => minutosLiquidos(v, getLinkForClient(v.client_id, v.visit_date)?.break_minutes)
    const trabalhados = regs.filter(v => v.check_out && !v.is_unavailable && !v.is_holiday)
    const totalDias = trabalhados.length
    const totalMins = trabalhados.reduce((s, v) => s + minDoDia(v), 0)
    const totalH = Math.floor(totalMins / 60)
    const totalM = totalMins % 60
    const nFolgas = regs.filter(v => v.is_holiday && !v.is_unavailable).length
    const nFaltas = regs.filter(v => v.is_unavailable).length
    const tipo = (v: typeof regs[number]) => v.is_unavailable ? 'Falta' : v.is_holiday ? 'Folga' : v.is_extra ? 'Dia extra' : v.is_swap ? 'Troca' : 'Trabalho'

    const rows = regs.map(v => {
      const m = minDoDia(v)
      const intervalo = v.break_start && v.break_end ? `${v.break_start.slice(0, 5)}–${v.break_end.slice(0, 5)}`
        : v.check_in && Number(getLinkForClient(v.client_id, v.visit_date)?.break_minutes) > 0 ? `${getLinkForClient(v.client_id, v.visit_date)?.break_minutes} min` : '-'
      return `
      <tr>
        <td>${formatDate(v.visit_date)}</td>
        <td>${esc(v.client?.name || '-')}${v.unit_name ? `<br/><span class="muted">${esc(v.unit_name)}</span>` : ''}</td>
        <td>${tipo(v)}</td>
        <td>${v.check_in?.slice(0,5) || '-'}</td>
        <td>${v.check_out?.slice(0,5) || '-'}</td>
        <td>${intervalo}</td>
        <td>${m > 0 ? fmtHoras(m) : '-'}</td>
        <td>${esc([v.unavailability_reason, v.observations].filter(Boolean).join(' · '))}</td>
      </tr>`
    }).join('')

    const html = `
      <!DOCTYPE html><html><head><meta charset="utf-8">
      <title>Folha de Ponto – ${monthLabel}</title>
      <style>
        /* Mesmo visual "cartão de ponto" do sistema (DESIGN.md) */
        body { font-family: 'Archivo', Arial, sans-serif; padding: 30px; color: #1C2422; }
        h1 { font-size: 20px; margin-bottom: 4px; }
        .sub { color: #5C6662; font-size: 14px; margin-bottom: 24px; }
        table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
        th { background: #F7F8F5; color: #16573A; text-align: left; padding: 8px 12px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 3px double #BFD0C5; }
        td { padding: 8px 12px; border-bottom: 1px solid #ECEEE9; font-size: 13px; vertical-align: top; }
        .muted { color: #5C6662; font-size: 11px; }
        tr:last-child td { border-bottom: none; }
        .totals { margin-top: 20px; padding: 14px 16px; background: #F7F8F5; border-top: 3px double #BFD0C5; display: flex; gap: 40px; }
        .total-item { }
        .total-label { font-size: 11px; font-weight: 600; color: #5C6662; text-transform: uppercase; letter-spacing: 0.06em; }
        .total-value { font-size: 18px; font-weight: bold; margin-top: 2px; }
        .footer { margin-top: 40px; display: flex; justify-content: space-between; font-size: 12px; color: #6E7873; }
        .assinatura { border-top: 1px solid #BFD0C5; padding-top: 8px; width: 200px; text-align: center; }
      </style>
      </head><body>
      <h1>Folha de Ponto — ${esc(employeeName)}</h1>
      <div class="sub">${monthLabel}</div>
      <table>
        <thead><tr><th>Data</th><th>Local</th><th>Tipo</th><th>Entrada</th><th>Saída</th><th>Intervalo</th><th>Horas</th><th>Motivo / observação</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="8" style="color:#9ca3af">Nenhum registro</td></tr>'}</tbody>
      </table>
      <div class="totals">
        <div class="total-item"><div class="total-label">Dias trabalhados</div><div class="total-value">${totalDias}</div></div>
        <div class="total-item"><div class="total-label">Horas trabalhadas</div><div class="total-value">${totalH}h${totalM > 0 ? String(totalM).padStart(2, '0') : ''}</div></div>
        ${nFolgas ? `<div class="total-item"><div class="total-label">Folgas</div><div class="total-value">${nFolgas}</div></div>` : ''}
        ${nFaltas ? `<div class="total-item"><div class="total-label">Faltas</div><div class="total-value">${nFaltas}</div></div>` : ''}
      </div>
      <div class="footer">
        <div class="assinatura">_____________________<br/>Colaborador</div>
        <div class="assinatura">_____________________<br/>Gestor</div>
      </div>
      <script>window.print()</script>
      </body></html>
    `
    const w = window.open('', '_blank')!
    w.document.write(html)
    w.document.close()
  }

  const [showSenha, setShowSenha] = useState(false)

  // ── Dúvidas ── (myDuvidas vem do portal_base)
  const [duvidaText, setDuvidaText] = useState('')

  const enviarDuvida = useMutation({
    mutationFn: async (message: string) => {
      await rpc('portal_ask_question', { p_token: token, p_message: message })
    },
    onSuccess: () => {
      toast.success('Mensagem enviada! O RH vai responder em breve.')
      { qc.invalidateQueries({ queryKey: ['portal-base', employeeId] }); qc.invalidateQueries({ queryKey: ['portal-agenda-mes', employeeId] }) }
      setDuvidaText('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const logout = () => {
    if (token) Promise.resolve(supabase.rpc('portal_logout', { p_token: token })).catch(() => {})
    sealClosed()
    navigate('/portal')
  }

  const getUnitsForClient = (clientId: string) =>
    allUnits?.filter(u => u.client_id === clientId) ?? []

  const calcDuration = (ci: string, co: string) => {
    const mins = calcDurationMin(ci, co)
    if (mins <= 0) return ''
    return `${Math.floor(mins / 60)}h${mins % 60 > 0 ? `${mins % 60}min` : ''}`
  }

  // Unidades do vínculo (link_units) com valor da vistoria; se não configuradas, as do cliente (sem valor)
  // A pessoa é vinculada ao CLIENTE e escolhe a unidade aqui (pedido de 29/09).
  // Valor da visita: o combinado no vínculo, se houver; senão o da unidade no
  // cadastro do cliente. Mesma regra do banco (valor_da_unidade, migração 064).
  const getLinkUnitsForClient = (clientId: string): { id: string; name: string; visit_rate: number | null }[] => {
    const link = (folhaLinks as FolhaLink[] | undefined)?.find(l => l.client?.id === clientId)
      || links?.find(l => (l as { client?: { id: string } }).client?.id === clientId)
    const lu = (link as { link_units?: { unit_id: string; unit_name: string; visit_rate?: number }[] } | undefined)?.link_units || []
    // Fixo de consultoria recebe salário: não existe valor por visita para ela ver
    const semValor = salarioConsultoria(link as FolhaLink | undefined)
    const valorVinculo = new Map(lu.filter(u => Number(u.visit_rate) > 0).map(u => [u.unit_id, Number(u.visit_rate)]))
    const doCliente = getUnitsForClient(clientId).map(u => ({
      id: u.id as string, name: u.name as string,
      visit_rate: semValor ? null : valorVinculo.get(u.id as string) ?? (Number(u.visit_rate) > 0 ? Number(u.visit_rate) : null),
    }))
    // Unidade que só existe no vínculo (cadastro antigo) continua aparecendo
    for (const x of lu) if (!doCliente.some(u => u.id === x.unit_id)) doCliente.push({ id: x.unit_id, name: x.unit_name, visit_rate: semValor ? null : Number(x.visit_rate) || null })
    return doCliente
  }

  // ── Registro já preenchido ────────────────────────────────────────────
  // Clientes em que ela pode registrar num dia: vínculo em vigor e já começado
  const clientesDoDia = (dia: string) => {
    const vistos = new Map<string, string>()
    for (const l of (folhaLinks as FolhaLink[] | undefined) || []) {
      if (!l.client || (l.start_date && dia < l.start_date) || (l.contract_end_date && dia > l.contract_end_date)) continue
      vistos.set(l.client.id, l.client.name)
    }
    return Array.from(vistos, ([id, name]) => ({ id, name }))
  }
  // Horário do contrato (quando o vínculo tem horário definido) — ela só ajusta se foi diferente
  const horarioDoContrato = (clientId: string, dia: string) => {
    const l = getLinkForClient(clientId, dia)
    return l?.work_start && l?.work_end ? { check_in: l.work_start.slice(0, 5), check_out: l.work_end.slice(0, 5) } : {}
  }
  // O que o dia pede: visita marcada na agenda, dia de escala do Fixo ou o único cliente dela
  // Cliente com uma unidade só: não faz sentido ela escolher
  const unidadeUnica = (clientId: string) => {
    const us = getLinkUnitsForClient(clientId)
    return us.length === 1 ? { unit_id: us[0].id, unit_name: us[0].name } : {}
  }
  const sugestaoDoDia = (dia: string): Partial<typeof EMPTY_PONTO> => {
    const validos = clientesDoDia(dia)
    const jaRegistrado = (cid: string) => (folhaVisits || []).some(v => v.client_id === cid && v.visit_date === dia)
    const ag = ((agenda || []) as AgendaItem[]).find(a => a.planned_date === dia && !!a.client_id
      && !jaRegistrado(a.client_id) && validos.some(c => c.id === a.client_id))
    if (ag?.client_id) {
      return { client_id: ag.client_id, unit_id: ag.unit_id || '', unit_name: ag.unit?.name || '',
        ...horarioDoContrato(ag.client_id, dia), ...(ag.planned_time ? { check_in: ag.planned_time.slice(0, 5) } : {}) }
    }
    const escala = ((folhaLinks as FolhaLink[] | undefined) || []).find(l => l.client && validos.some(c => c.id === l.client!.id)
      && effectiveType(l) === 'Fixo' && hasKnownSchedule(l) && !isDayOff(l, dia) && !jaRegistrado(l.client.id))
    if (escala?.client) return { client_id: escala.client.id, ...horarioDoContrato(escala.client.id, dia) }
    if (validos.length === 1) return { client_id: validos[0].id, ...unidadeUnica(validos[0].id), ...horarioDoContrato(validos[0].id, dia) }
    return {}
  }
  const abrirRegistro = (dia?: string, clienteId?: string) => {
    setEditingPontoId(null)
    const hoje = hojeISO()
    // Liberação depois do fim: "hoje" não cabe no contrato. Abre no último dia
    // que ainda dá para lançar.
    let escolhido = dia || hoje
    if (!dia && clientesDoDia(hoje).length === 0) {
      const fins = ((folhaLinks as FolhaLink[] | undefined) || [])
        .map(l => l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : '')
        .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f) && f <= hoje)
        .sort()
      if (fins.length) escolhido = fins[fins.length - 1]
    }
    // Veio de um cliente da lista: já abre com ele escolhido (se o vínculo vale no dia)
    const doCliente = clienteId && clientesDoDia(escolhido).some(c => c.id === clienteId)
      ? { client_id: clienteId, ...unidadeUnica(clienteId), ...horarioDoContrato(clienteId, escolhido) }
      : sugestaoDoDia(escolhido)
    setPontoForm({ ...EMPTY_PONTO, visit_date: escolhido, ...doCliente })
    setAtestadoFile(null); setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false)
    setShowPontoModal(true)
  }

  return (
    <div className="min-h-screen bg-ground overflow-x-clip" style={{ paddingBottom: 'calc(5.75rem + env(safe-area-inset-bottom))' }}>
      {/* Topo verde-escuro da marca, igual ao menu do escritório (repaginação 12/2026).
          No Início leva a saudação; nas outras abas fica só a faixa fina com o nome. */}
      <header className="bg-primary-800 text-white" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="max-w-lg mx-auto px-4">
          <div className="flex items-center gap-2.5 h-14">
            <img src="/logo.svg" alt="TIN" className="w-8 h-8 rounded-lg shrink-0" />
            <div className="min-w-0 flex-1 leading-none">
              <span className="block text-[17px] font-bold tracking-tight text-white leading-none" style={{ fontStretch: '85%' }}>TIN</span>
              <span className="block text-[11.5px] text-primary-300 truncate mt-1 leading-none">{tab === 'home' ? 'Portal do Nutricionista' : employeeName}</span>
            </div>
            <button onClick={() => setShowSenha(true)} aria-label="Trocar minha senha"
              className="h-11 px-2.5 inline-flex items-center gap-1.5 rounded-lg text-[13px] font-medium text-primary-100 hover:text-white hover:bg-white/10 transition-colors">
              <KeyRound size={16} strokeWidth={1.75} /> Senha
            </button>
            <button onClick={logout} aria-label="Sair"
              className="h-11 px-2.5 -mr-2.5 inline-flex items-center gap-1.5 rounded-lg text-[13px] font-medium text-primary-100 hover:text-white hover:bg-white/10 transition-colors">
              <LogOut size={16} strokeWidth={1.75} /> Sair
            </button>
          </div>
          {tab === 'home' && (
            <div className="pt-2 pb-6">
              <p className="text-[13px] text-primary-200 first-letter:uppercase">
                {new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}
              </p>
              <h1 className="mt-1 text-[26px] leading-8 font-semibold tracking-tight truncate !text-white">
                {saudacao()}, {employeeName.split(' ')[0] || ''}
              </h1>
            </div>
          )}
        </div>
      </header>

      {/* Barra de abas embaixo, onde o polegar alcança (respeita a área do iPhone) */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-line"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="max-w-lg mx-auto flex">
          {([
            ['home',    Home,          'Início',   null],
            ['folha',   Clock,         'Ponto',    null],
            ['agenda',  CalendarDays,  'Agenda',   null],
            ['gastos',  CreditCard,    'Gastos',   null],
            ['qualidade', ClipboardCheck, 'Qualidade', null],
            ['duvidas', MessageCircle, 'Chat',     unreadChats],
          ] as const).map(([key, Icon, label, badge]) => (
            <button
              key={key}
              aria-current={tab === key ? 'page' : undefined}
              onClick={() => {
                if (tab === key) setRecomecar(n => n + 1)
                setTab(key as Tab)
                if (key === 'duvidas') markChatSeen()
                window.scrollTo({ top: 0 })
              }}
              className={`flex-1 min-w-0 h-14 flex flex-col items-center justify-center gap-1 text-[11px] relative transition-colors ${tab === key ? 'text-primary-700 font-semibold' : 'text-ink-500 font-medium hover:text-ink-900'}`}
            >
              {tab === key && <span className="absolute top-0 inset-x-3 h-0.5 bg-primary-700" />}
              <Icon size={20} strokeWidth={tab === key ? 2 : 1.75} />
              <span className="leading-none truncate max-w-full px-0.5">{label}</span>
              {(badge ?? 0) > 0 && (
                <span className="absolute top-1.5 left-1/2 ml-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-amber-900 text-[10.5px] font-semibold flex items-center justify-center tnum">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </nav>

      <main className="max-w-lg mx-auto px-4 pt-5 space-y-5">

        {/* ─── HOME TAB ─── */}
        {tab === 'home' && (() => {
          const todayStr = hojeISO()
          const allVisits = (monthFolha?.visits as { client_id?: string; check_out?: string; is_unavailable?: boolean; visit_date?: string }[] | undefined) || []
          const daysWorkedTotal = allVisits.filter(v => v.check_out && !v.is_unavailable).length
          const pendingAll = (folhaLinks as FolhaLink[] | undefined)?.flatMap(l => getPendingDays(l)) ?? []
          const monthLabel = new Date(folhaMonth + '-15').toLocaleDateString('pt-BR', { month: 'long' })
          // Minigráfico: um traço por dia do mês — registrado, falta, pendente ou nada
          const dim = getDaysInMonth(new Date(folhaMonth + '-15'))
          const pendSet = new Set(pendingAll)
          const diasMes = Array.from({ length: dim }, (_, i) => {
            const ds = `${folhaMonth}-${String(i + 1).padStart(2, '0')}`
            const doDia = allVisits.filter(v => v.visit_date === ds)
            const estado = doDia.some(v => v.check_out && !v.is_unavailable) ? 'feito'
              : doDia.some(v => v.is_unavailable) ? 'falta'
              : pendSet.has(ds) ? 'pendente'
              : 'vazio'
            return { ds, estado }
          })
          const next = (agenda as { planned_date?: string; planned_time?: string; client?: { name: string }; notes?: string }[] | undefined)
            ?.filter(a => (a.planned_date || '') >= todayStr)
            .sort((a, b) => (a.planned_date || '').localeCompare(b.planned_date || ''))[0]
          // Repaginação 12/2026: os dias sem registro ficam só no número âmbar de "Seu mês"
          // (com o mais antigo embaixo); antes apareciam também como linha aqui.
          const avisos: { chave: string; icone: typeof Clock; titulo: string; sub: string; acao: () => void }[] = []
          if (unreadChats > 0) avisos.push({
            chave: 'chat', icone: MessageCircle,
            titulo: unreadChats === 1 ? 'Nova mensagem do RH' : `${unreadChats} mensagens do RH`, sub: 'Toque para ler',
            acao: () => { setTab('duvidas'); markChatSeen() },
          })
          if (next) avisos.push({
            chave: 'next', icone: CalendarDays,
            titulo: 'Próxima visita',
            sub: `${next.planned_date === todayStr ? 'Hoje' : new Date(next.planned_date + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}${next.planned_time ? ` às ${next.planned_time.slice(0, 5)}` : ''} · ${next.client?.name || next.notes || ''}`,
            acao: () => setTab('agenda'),
          })
          const temFeito = diasMes.some(d => d.estado === 'feito')
          const temFalta = diasMes.some(d => d.estado === 'falta')
          return (
            <>
              {/* A ação do dia: o destaque da tela */}
              <button onClick={() => abrirRegistro()}
                className="btn-primary w-full h-14 rounded-xl text-[17px] gap-2.5">
                <Plus size={20} strokeWidth={2} /> Registrar hoje
              </button>

              {/* Seu mês: números + minigráfico dos dias */}
              <section className="card overflow-hidden">
                <div className="card-head">
                  <h2 className="section-title">Seu mês <span className="font-normal text-ink-500">· {monthLabel}</span></h2>
                  <button onClick={() => setTab('folha')} className="link-action inline-flex items-center h-11 -my-3 -mr-1 px-1">Ver folha</button>
                </div>
                {/* 07/12/2026: "0 pendências" saiu; o número âmbar só aparece quando há pendência */}
                <Fatos className="border-0 rounded-none">
                  <Fato rotulo={daysWorkedTotal === 1 ? 'Dia registrado' : 'Dias registrados'} valor={daysWorkedTotal} />
                  {pendingAll.length > 0 && (
                    <Fato tom="attention" rotulo={pendingAll.length > 1 ? 'Pendentes' : 'Pendente'} valor={pendingAll.length}
                      dica={`O mais antigo: ${formatDate(pendingAll[0])}`} onClick={() => setTab('folha')} />
                  )}
                </Fatos>
                <div className="px-4 pb-4">
                  <div className="flex items-end gap-[3px] h-6" aria-hidden="true">
                    {diasMes.map(d => (
                      <span key={d.ds} className={`flex-1 rounded-[2px] ${
                        d.estado === 'feito' ? 'h-full bg-primary-600'
                        : d.estado === 'falta' ? 'h-full bg-red-500'
                        : d.estado === 'pendente' ? 'h-full bg-amber-400'
                        : d.ds === todayStr ? 'h-2/3 bg-ink-400'
                        : 'h-1/3 bg-ink-200'}`} />
                    ))}
                  </div>
                  {/* Legenda só com o que aparece no mês */}
                  {(temFeito || pendingAll.length > 0 || temFalta) && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2.5 text-[12px] text-ink-500">
                      {temFeito && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-[2px] bg-primary-600" />registrado</span>}
                      {pendingAll.length > 0 && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-[2px] bg-amber-400" />pendente</span>}
                      {temFalta && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-[2px] bg-red-500" />falta</span>}
                    </div>
                  )}
                </div>
              </section>

              {avisos.length > 0 ? (
                <div className="card divide-y divide-line-soft overflow-hidden">
                  {avisos.map(a => (
                    <button key={a.chave} onClick={a.acao} className="w-full min-h-[60px] flex items-center gap-3 px-4 py-3 text-left hover:bg-ink-50 active:bg-ink-50 transition-colors">
                      <a.icone size={18} className="shrink-0 text-ink-400" strokeWidth={1.75} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-ink-900">{a.titulo}</p>
                        <p className="text-[13px] text-ink-500 truncate">{a.sub}</p>
                      </div>
                      {a.chave === 'chat' && <span className="min-w-[22px] h-[22px] px-1.5 bg-amber-400 text-amber-900 text-[11.5px] font-semibold rounded-full flex items-center justify-center tnum">{unreadChats}</span>}
                      <ChevronRight size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
                    </button>
                  ))}
                </div>
              ) : pendingAll.length === 0 && (
                <div className="card px-4 py-3.5">
                  <Pill tom="done">Tudo em dia. Nenhuma pendência.</Pill>
                </div>
              )}
              <InstalarPortal variante="cartao" />
            </>
          )
        })()}

        {/* ─── FOLHA DE PONTO TAB ─── */}
        {tab === 'folha' && (
          <>
            <div className="space-y-3">
              <PageHeader title="Folha de ponto" actions={
                <button onClick={downloadFolha} className="btn-secondary" aria-label="Baixar PDF">
                  <Download size={16} strokeWidth={1.75} /> PDF
                </button>
              } />
              <MesSeletor value={folhaMonth} onChange={setFolhaMonth} />
              <button onClick={() => abrirRegistro()}
                className="btn-primary w-full h-12 text-[15px]">
                <Plus size={18} strokeWidth={2} /> Registrar dia
              </button>
            </div>

            {/* Resumo por cliente. Mostra o valor da visita por unidade (pedido em 29/09),
                mas não a soma "a receber" do mês (decisão de 23/09). */}
            {(() => {
              // Quem atende muitos clientes tinha um cartão zerado para cada um.
              // Cartão completo só para o cliente com movimento no mês (registro,
              // visita na agenda ou fixo com escala); o resto vai para uma lista curta.
              const todos = (folhaLinks as FolhaLink[] | undefined) || []
              const agendaMes = (agendaDaFolha || []) as { client_id?: string; planned_date: string }[]
              const temMovimento = (l: FolhaLink) => effectiveType(l) !== 'Consultoria'
                || (folhaVisits || []).some(v => v.client_id === l.client?.id)
                || agendaMes.some(a => a.client_id === l.client?.id)
              const comMovimento = todos.filter(temMovimento)
              const semMovimento = todos.filter(l => !temMovimento(l))
              const feitas = (folhaVisits || []).filter(v => v.check_out && !(v as { is_unavailable?: boolean }).is_unavailable)
              const clientesComRegistro = new Set(feitas.map(v => v.client_id)).size
              return (
                <>
                  {/* Faixa de destaques; número zero não aparece (o total de clientes sempre) */}
                  {todos.length > 3 && (
                    <Fatos className="[&>*]:basis-0 [&>*]:px-3.5">
                      {feitas.length > 0 && <Fato rotulo="Registros" valor={feitas.length} />}
                      {clientesComRegistro > 0 && <Fato rotulo="Atendidos" valor={clientesComRegistro} />}
                      <Fato rotulo="Clientes" valor={todos.length} />
                    </Fatos>
                  )}
            {comMovimento.map(link => {
              const client = link.client
              const clientVisits = folhaVisits?.filter(v => v.client_id === client?.id) ?? []
              const daysWorked = clientVisits.filter(v => v.check_out && !(v as { is_unavailable?: boolean }).is_unavailable).length
              const isConsultoria = effectiveType(link) === 'Consultoria'
              const pendingDays = !isConsultoria ? getPendingDays(link) : []
              const extraDays = !isConsultoria ? clientVisits.filter(v => (v as { is_extra?: boolean }).is_extra) : []
              const faltas = clientVisits.filter(v => (v as { is_unavailable?: boolean }).is_unavailable)
              const monthlyQuota = Number(link.monthly_hours_quota) || null
              const weeklyQuota = Number(link.weekly_hours_quota) || null
              const weeklyCapMins = weeklyQuota ? weeklyQuota * 60 : Infinity
              // Horas do dia descontando o intervalo (o do dia ou, sem ele, o do contrato)
              const liquido = (v: { check_in?: string; check_out?: string; break_start?: string; break_end?: string }) =>
                minutosLiquidos(v, link.break_minutes)
              const validas = clientVisits.filter(v => v.check_in && v.check_out && !(v as { is_unavailable?: boolean }).is_unavailable)
              const mensal = recebeMensal(link)
              const salario = salarioConsultoria(link)
              const folgas = clientVisits.filter(v => (v as { is_holiday?: boolean }).is_holiday && !(v as { is_unavailable?: boolean }).is_unavailable)
              // Fixo de consultoria: quantas consultorias a agenda do RH programou no mês
              const programadas = salario
                ? ((agendaDaFolha || []) as { client_id?: string; planned_date: string }[])
                    .filter(a => a.client_id === client?.id && vinculoValeNoDia(a.client_id, String(a.planned_date))).length
                : 0
              // Consultoria: cada visita conta no máximo a cota semanal (excesso vai para aprovação)
              const totalMins = validas.reduce((s, v) => s + (isConsultoria ? Math.min(liquido(v), weeklyCapMins) : liquido(v)), 0)
              // Horas a mais que ainda esperam o RH (migração 062). Depois que o RH
              // decide (paga ou não), o aviso sai daqui — antes ficava para sempre.
              const temDecisao = validas.some(v => 'excesso_status' in (v as object))
              const excessMins = isConsultoria && !salario
                ? validas.filter(v => !temDecisao || (v as { excesso_status?: string | null }).excesso_status === 'pendente')
                    .reduce((s, v) => s + Math.max(0, liquido(v) - weeklyCapMins), 0)
                : 0
              const monthHours = totalMins / 60
              const unidades = isConsultoria && client ? getLinkUnitsForClient(client.id) : []
              // Fixo: horas além da jornada diária
              const dailyHours = !isConsultoria ? (Number(link.daily_hours) || null) : null
              const extraHours = dailyHours
                ? validas.filter(v => !(v as { is_extra?: boolean }).is_extra)
                    .reduce((s, v) => s + Math.max(0, liquido(v) / 60 - dailyHours), 0)
                : 0
              const escala = (link as { work_schedule_type?: string }).work_schedule_type

              return (
                <section key={link.id} className="card overflow-hidden">
                  <div className="px-4 pt-4 pb-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-[15px] leading-[22px] font-semibold text-ink-900">{client?.name}</h3>
                      <p className="text-[13px] text-ink-500 mt-0.5">
                        {[salario ? 'Consultoria · salário mensal' : effectiveType(link), pagaPorDiaria(link) ? 'por diária' : null,
                          !isConsultoria ? (escala === 'horas' ? `${String(horasNaSemana(link as unknown as VinculoPerfil)).replace('.', ',')}h por semana` : escala === 'cliente' ? 'escala do cliente' : escala) : null].filter(Boolean).join(' · ')}
                      </p>
                      {(() => {
                        const fim = link.contract_end_date ? String(link.contract_end_date).slice(0, 10) : ''
                        const ate = link.ponto_liberado_ate ? String(link.ponto_liberado_ate).slice(0, 10) : ''
                        const soPelaLiberacao = !!fim && !!ate && !podeAcessarPortal({ contract_end_date: fim }, _today)
                        if (!soPelaLiberacao) return null
                        return (
                          <p className="text-[12.5px] text-ink-600 mt-1.5 leading-snug">
                            Folha liberada pelo RH até {formatDate(ate)}. Dá para lançar e corrigir até {formatDate(fim)}, o último dia do contrato.
                          </p>
                        )
                      })()}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[28px] font-semibold leading-none text-ink-900 tnum">{isConsultoria ? validas.length : daysWorked}</p>
                      <p className="lbl mt-1">{isConsultoria ? (validas.length === 1 ? 'visita' : 'visitas') : (daysWorked === 1 ? 'dia' : 'dias')}</p>
                    </div>
                  </div>

                  {/* Linhas com pontilhado até o valor, como no cartão de ponto */}
                  <div className="px-4 pb-1.5 text-sm">
                    {salario ? (
                      // Fixo de consultoria: acompanha o programado × realizado; não há valor por visita
                      <>
                        <div className="py-2.5 border-t border-line-soft">
                          <Linha rotulo="Consultorias no mês" semBorda valor={
                            <>{validas.length}{programadas > 0 ? <span className="font-normal text-ink-500"> de {programadas} programadas</span> : null}</>
                          } />
                          {programadas > 0 && <Barra pct={(validas.length / programadas) * 100} />}
                        </div>
                        <Linha rotulo="Horas no mês" valor={fmtHoras(validas.reduce((s, v) => s + liquido(v), 0))} />
                        {folgas.length > 0 && <Linha rotulo="Folgas" valor={folgas.length} />}
                        {faltas.length > 0 && <Linha rotulo="Faltas" valor={faltas.length} late />}
                        {unidades.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 py-3 border-t border-line-soft">
                            {unidades.map(u => <Unidade key={u.id} nome={u.name} />)}
                          </div>
                        )}
                      </>
                    ) : isConsultoria ? (
                      <>
                        <div className="py-2.5 border-t border-line-soft">
                          <Linha rotulo="Horas no mês" semBorda valor={
                            <>{fmtHoras(totalMins)}{monthlyQuota ? <span className="font-normal text-ink-500"> de {fmtHoras(monthlyQuota * 60)}</span> : null}</>
                          } />
                          {monthlyQuota && <Barra pct={(monthHours / monthlyQuota) * 100} />}
                          {(weeklyQuota || (link as { visit_frequency?: string }).visit_frequency) && (
                            <p className="text-[12.5px] text-ink-500 mt-1.5">
                              {[weeklyQuota ? `Até ${fmtHoras(weeklyQuota * 60)} por visita` : null,
                                (link as { visit_frequency?: string }).visit_frequency === 'Avulso' ? 'avulso'
                                  : (link as { visit_frequency?: string }).visit_frequency ? `frequência ${(link as { visit_frequency?: string }).visit_frequency!.toLowerCase()}` : null,
                              ].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </div>
                        {excessMins > 0 && (
                          <div className="notice mb-3">
                            <Hourglass size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                            <span>{fmtHoras(excessMins)} acima do combinado. A visita é paga pelo valor inteiro e o RH avalia as horas a mais.</span>
                          </div>
                        )}
                        {unidades.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 py-3 border-t border-line-soft">
                            {unidades.map(u => <Unidade key={u.id} nome={u.name} valor={u.visit_rate ? formatCurrency(u.visit_rate) : undefined} />)}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <Linha rotulo="Horas no mês" valor={fmtHoras(totalMins)} />
                        {escala === 'horas' && (() => {
                          // Ela escolhe os dias: o que conta é fechar as horas de seg a dom
                          const hojeStr = format(new Date(), 'yyyy-MM-dd')
                          const regs = [...(folhaVisits || []), ...(visitasVizinhas || [])] as RegistroPerfil[]
                          const semanas = semanasDeHoras({ ...(link as unknown as VinculoPerfil), client_id: client?.id || null }, folhaMonth, hojeStr, regs)
                            .filter(x => x.status !== 'futura')
                          if (!semanas.length) return null
                          return (
                            <div className="py-2.5 border-t border-line-soft">
                              <p className="text-ink-500 mb-1.5">Horas da semana</p>
                              <div className="space-y-1">
                                {semanas.map(x => (
                                  <div key={x.ini} className="flex justify-between gap-3 text-[13px]">
                                    <span className="text-ink-500 tnum">{x.ini.slice(8, 10)}/{x.ini.slice(5, 7)} a {x.fim.slice(8, 10)}/{x.fim.slice(5, 7)}</span>
                                    <span className={`tnum font-medium text-right ${x.status === 'cumpriu' ? 'text-primary-700' : x.status === 'faltou' ? 'text-red-600' : 'text-ink-900'}`}>
                                      {fmtHoras(x.feitoMin)} de {fmtHoras(x.metaMin)}
                                      {x.status === 'cumpriu' ? ' · fechou' : x.status === 'faltou' ? ` · faltaram ${fmtHoras(x.faltaMin)}` : ` · faltam ${fmtHoras(x.faltaMin)}`}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        })()}
                        {extraDays.length > 0 && <Linha rotulo="Dias extras" valor={extraDays.length} />}
                        {extraHours > 0.05 && <Linha rotulo="Hora extra" valor={fmtHoras(extraHours * 60)} />}
                        {mensal && folgas.length > 0 && <Linha rotulo="Folgas" valor={folgas.length} />}
                        {faltas.length > 0 && <Linha rotulo="Faltas" valor={faltas.length} late />}
                      </>
                    )}
                    {pendingDays.length > 0 && (
                      <div className="notice mb-3">
                        <AlertTriangle size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="font-semibold">{pendingDays.length} dia{pendingDays.length > 1 ? 's' : ''} da escala sem registro</p>
                          <p className="text-[12.5px] leading-[18px] mt-0.5">
                            {pendingDays.slice(0, 6).map(d => formatDate(d)).join(', ')}{pendingDays.length > 6 ? '…' : ''}. Registre o dia ou a falta com o motivo.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )
            })}
                  {semMovimento.length > 0 && (
                    <Secao titulo={`${comMovimento.length > 0 ? 'Outros clientes' : 'Seus clientes'} sem registro neste mês`}
                      resumo={semMovimento.length} semPadding className="[&>summary]:text-sm [&>summary]:font-medium">
                      <div className="divide-y divide-line-soft">
                        {semMovimento.map(l => (
                          <div key={l.id} className="flex items-center gap-3 px-4 py-2">
                            <span className="flex-1 min-w-0 text-sm text-ink-900 truncate">{l.client?.name}</span>
                            <button className="btn-secondary btn-sm shrink-0" onClick={() => {
                              const fim = l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : ''
                              const hoje = hojeISO()
                              abrirRegistro(fim && fim < hoje ? fim : hoje, l.client?.id)
                            }}>Registrar</button>
                          </div>
                        ))}
                      </div>
                    </Secao>
                  )}
                </>
              )
            })()}

            {/* Registros do mês */}
            {folhaVisits && folhaVisits.length > 0 && (
              <section className="card overflow-hidden">
                <div className="card-head"><h2 className="section-title">Registros</h2></div>
                <div className="divide-y divide-line-soft">
                {folhaVisits.map(v => {
                  const isHoliday = (v as { is_holiday?: boolean }).is_holiday
                  const isUnavailable = (v as { is_unavailable?: boolean }).is_unavailable
                  const unavailReason = (v as { unavailability_reason?: string }).unavailability_reason
                  const atestadoUrl = (v as { atestado_url?: string }).atestado_url
                  const breakStart = (v as { break_start?: string }).break_start
                  const breakEnd = (v as { break_end?: string }).break_end
                  // Líquido: desconta o intervalo do dia ou, sem ele, o do contrato
                  const dur = minutosLiquidos(v, getLinkForClient(v.client_id, v.visit_date)?.break_minutes)
                  const extraApproval = (v as { extra_approval?: string }).extra_approval
                  const abrirEdicao = () => {
                    setEditingPontoId(v.id)
                    setPontoForm({
                      visit_date: v.visit_date,
                      client_id: v.client_id,
                      day_type: isHoliday ? 'feriado' : isUnavailable ? 'indisponivel' : 'normal',
                      check_in: v.check_in?.slice(0,5) || '',
                      check_out: v.check_out?.slice(0,5) || '',
                      break_start: breakStart?.slice(0,5) || '',
                      break_end: breakEnd?.slice(0,5) || '',
                      unavailability_reason: unavailReason || '',
                      observations: (v as { observations?: string }).observations || '',
                      unit_id: (v as { unit_id?: string }).unit_id || '',
                      unit_name: v.unit_name || '',
                      is_extra: !!(v as { is_extra?: boolean }).is_extra,
                      is_swap: !!(v as { is_swap?: boolean }).is_swap,
                      swapped_from: (v as { swapped_from?: string }).swapped_from || '',
                    })
                    setAtestadoFile(null); setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false); setShowPontoModal(true)
                  }
                  // Relatório pendente: consultoria sempre; cobertura por diária também
                  const relatorioPendente = (() => {
                    if ((v as { report_url?: string }).report_url || isHoliday || isUnavailable || !v.check_in) return false
                    const vlink = getLinkForClient(v.client_id, v.visit_date)
                    return !!vlink && (vlink.service_type === 'Volante' || pagaPorDiaria(vlink) || effectiveType(vlink) === 'Consultoria')
                  })()
                  const dia = new Date(v.visit_date + 'T12:00:00')
                  return (
                    <div key={v.id} className={`px-4 py-3.5 flex gap-3 ${isUnavailable ? 'bg-red-50/50' : ''}`}>
                      {/* Data em bloco */}
                      <div className="w-10 shrink-0 text-center pt-0.5">
                        <p className="lbl !text-[10.5px] !leading-none">{dia.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</p>
                        <p className="text-xl font-semibold text-ink-900 tnum leading-tight mt-0.5">{dia.getDate()}</p>
                      </div>
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 pt-0.5">
                            <p className="text-sm font-semibold text-ink-900 truncate">{(v as { client?: { name: string } }).client?.name}</p>
                            {v.unit_name && <p className="text-[13px] text-ink-500 truncate">{v.unit_name}</p>}
                          </div>
                          <div className="flex items-center -mr-2.5 -mt-2.5 shrink-0">
                            <button className="btn-icon w-11 h-11" aria-label="Editar" onClick={abrirEdicao}>
                              <Pencil size={16} strokeWidth={1.75} />
                            </button>
                            <button className="btn-icon w-11 h-11 hover:!text-red-600" aria-label="Excluir"
                              onClick={async () => { if (await confirmar({ titulo: `Excluir o registro de ${formatDate(v.visit_date)}?`, texto: 'O RH deixa de ver esse dia.', perigo: true })) deletePonto.mutate(v.id) }}>
                              <Trash2 size={16} strokeWidth={1.75} />
                            </button>
                          </div>
                        </div>

                        {v.check_in && !isHoliday && !isUnavailable && (
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="text-[13px] text-ink-500 min-w-0">
                              <span className="stamp stamp-plain text-ink-900">{v.check_in.slice(0,5)}–{v.check_out?.slice(0,5) || '…'}</span>
                              {dur > 0 && <> · {fmtHoras(dur)}</>}
                              {breakStart && breakEnd && <> · intervalo {breakStart.slice(0,5)}–{breakEnd.slice(0,5)}</>}
                            </p>
                            {/* Valor da visita (já é o valor final gravado; o portal não recalcula) */}
                            {Number(v.visit_rate) > 0 && <Stamp className="shrink-0">{formatCurrency(Number(v.visit_rate))}</Stamp>}
                          </div>
                        )}

                        {/* Situação: um pontinho + texto por coisa (o motivo fica fora da etiqueta) */}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          {isHoliday && <span className="inline-flex items-center gap-1.5 min-w-0"><Pill>Folga</Pill>{unavailReason && <span className="text-[13px] text-ink-500">{unavailReason}</span>}</span>}
                          {isUnavailable && <span className="inline-flex items-center gap-1.5 min-w-0"><Pill tom="late">Falta</Pill>{unavailReason && <span className="text-[13px] text-ink-500">{unavailReason}</span>}</span>}
                          {(v as { is_extra?: boolean }).is_extra && <Pill>Dia extra</Pill>}
                          {(v as { is_swap?: boolean }).is_swap && <Pill>Troca{(v as { swapped_from?: string }).swapped_from ? ` de ${formatDate((v as { swapped_from?: string }).swapped_from!)}` : ''}</Pill>}
                          {extraApproval === 'pendente' && <Pill tom="attention">Aguardando gestor</Pill>}
                          {(v as { excesso_status?: string }).excesso_status === 'pendente' && <Pill tom="attention">Horas a mais em análise</Pill>}
                          {(v as { excesso_status?: string }).excesso_status === 'pago' && <Pill tom="done">Hora extra paga</Pill>}
                          {(v as { excesso_status?: string }).excesso_status === 'nao_pago' && <Pill tom="muted">Horas a mais não pagas</Pill>}
                          {extraApproval === 'aprovada' && <Pill tom="done">Extra aprovada</Pill>}
                          {extraApproval === 'negada' && <Pill tom="muted">Extra não remunerada</Pill>}
                          {atestadoUrl && <Pill tom="done">Atestado</Pill>}
                          {(v as { report_url?: string }).report_url && <Pill tom="done">Relatório</Pill>}
                          {relatorioPendente && (
                            <button onClick={abrirEdicao} className="inline-flex items-center gap-2 min-h-[40px] -my-2">
                              <Pill tom="attention">Relatório pendente</Pill>
                              <span className="link-action">anexar</span>
                            </button>
                          )}
                        </div>

                        {(v as { observations?: string }).observations && <p className="text-[13px] text-ink-500">{(v as { observations?: string }).observations}</p>}
                      </div>
                    </div>
                  )
                })}
                </div>
              </section>
            )}

            {folhaVisits?.length === 0 && (
              <EmptyState icon={Clock} title="Nenhum registro neste mês" hint="Toque em Registrar dia para começar." />
            )}

          </>
        )}

        {/* ─── GASTOS TAB ─── */}
        {tab === 'gastos' && (
          <>
            <div className="space-y-3">
              <PageHeader title="Gastos e reembolsos" />
              <MesSeletor value={folhaMonth} onChange={setFolhaMonth} />
              {!showExpForm && (
                <button className="btn-primary w-full h-12 text-[15px]" onClick={() => setShowExpForm(true)}>
                  <Plus size={18} strokeWidth={2} /> Pedir reembolso
                </button>
              )}
            </div>

            {/* Hidden file input for receipt upload */}
            <input ref={expReceiptRef} type="file" className="hidden" accept="image/*,application/pdf,.pdf"
              onChange={e => {
                const file = e.target.files?.[0]
                if (file && pendingExpenseUpload) uploadReceipt(pendingExpenseUpload, file)
                e.target.value = ''
              }}
            />

            {showExpForm && (
              <section className="card overflow-hidden">
                <div className="card-head !py-2">
                  <h3 className="section-title">Pedido de reembolso</h3>
                  <button className="btn-icon w-11 h-11 -mr-2.5" aria-label="Fechar" onClick={() => setShowExpForm(false)}><X size={18} strokeWidth={1.75} /></button>
                </div>
                <div className="p-4 space-y-4">
                <div>
                  <label className="label">Descrição</label>
                  <input className="input w-full !text-base" placeholder="Ex.: Uber até o cliente" value={expenseForm.description} onChange={e => setExpenseForm(p => ({ ...p, description: e.target.value }))} />
                </div>
                <div>
                  <div>
                    <label className="label">Valor (R$)</label>
                    <input className="input !text-base tnum" type="text" inputMode="decimal" placeholder="0,00" value={expenseForm.amount} onChange={e => setExpenseForm(p => ({ ...p, amount: e.target.value.replace(/[^0-9.,]/g, '') }))} />
                  </div>
                </div>
                <input ref={expFormFileRef} type="file" className="hidden" accept="image/*,application/pdf,.pdf"
                  onChange={e => { setExpenseFile(e.target.files?.[0] || null); e.target.value = '' }} />
                <Anexo rotulo="Comprovante" dica="Foto ou PDF da nota" alerta={!expenseFile}
                  arquivo={expenseFile} onEscolher={() => expFormFileRef.current?.click()} onRemover={() => setExpenseFile(null)} />
                <div>
                  <label className="label">Observação (opcional)</label>
                  <input className="input w-full !text-base" value={expenseForm.notes} onChange={e => setExpenseForm(p => ({ ...p, notes: e.target.value }))} />
                </div>
                <button className="btn-primary w-full h-12 text-[15px]" onClick={() => submitExpense.mutate()}
                  disabled={submitExpense.isPending || !expenseForm.description || !expenseForm.amount}>
                  {submitExpense.isPending ? 'Enviando…' : 'Pedir reembolso'}
                </button>
                </div>
              </section>
            )}

            {myExpenses && myExpenses.length > 0 ? (
              <section className="card overflow-hidden">
                <div className="divide-y divide-line-soft">
                {myExpenses.map(e => (
                  <div key={e.id} className="px-4 py-3.5 flex items-start gap-3">
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className="text-sm font-semibold text-ink-900 truncate">{e.description}</p>
                      <p className="text-[13px] text-ink-500 truncate">{[e.notes].filter(Boolean).join(' · ') || e.category}</p>
                      {/* Ela não vê se foi aprovado ou não — só que pediu (pedido do Gabriel) */}
                      <Pill className="!text-[12.5px]">Reembolso solicitado</Pill>
                    </div>
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <Stamp>{formatCurrency(Number(e.amount))}</Stamp>
                      {(e as { receipt_url?: string }).receipt_url ? (
                        <Pill tom="done" className="!text-[12.5px]">Comprovante</Pill>
                      ) : (
                        <button className="btn-secondary btn-sm"
                          disabled={uploadingExpId === e.id}
                          onClick={() => { setPendingExpenseUpload(e.id); expReceiptRef.current?.click() }}>
                          <Paperclip size={14} strokeWidth={1.75} /> {uploadingExpId === e.id ? 'Enviando…' : 'Anexar comprovante'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                </div>
                <div className="px-4 py-3 flex justify-between items-center bg-ink-50 border-t-[3px] border-double border-line-strong">
                  <span className="lbl">Total do mês</span>
                  <Stamp className="!text-[14px] font-semibold">{formatCurrency(myExpenses.reduce((s, e) => s + Number(e.amount), 0))}</Stamp>
                </div>
              </section>
            ) : !showExpForm && (
              <EmptyState icon={CreditCard} title="Nenhum gasto neste mês" />
            )}
          </>
        )}

        {/* ─── CHAT (DÚVIDAS) TAB ─── */}
        {/* ─── QUALIDADE (checklists; depois relatórios, rotulagem, ficha técnica) ─── */}
        {tab === 'qualidade' && token && (
          <PortalQualidade key={recomecar} token={token} rpc={rpc} clientes={(() => {
            const vistos = new Map<string, string>()
            for (const l of (links || [])) if (l?.client?.id) vistos.set(l.client.id, l.client.name)
            return Array.from(vistos, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
          })()} />
        )}

        {tab === 'duvidas' && (
          <>
            <PageHeader title="Chat com o RH" />

            {/* Histórico de mensagens — bolhas estilo chat */}
            {myDuvidas && myDuvidas.length > 0 ? (
              <div className="space-y-4">
                {linhaDoTempo(myDuvidas).map(m => {
                  const fmtTs = (ts: string) => new Date(ts).toLocaleString('pt-BR', // fuso-ok: created_at é carimbo real
                     { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                  return m.de === 'pessoa' ? (
                    <div key={m.chave} className="flex flex-col items-end gap-1">
                      <div className="max-w-[82%] space-y-1">
                        <div className="bg-primary-700 text-white rounded-xl rounded-br-[4px] px-4 py-2.5">
                          <p className="text-[15px] leading-[22px] whitespace-pre-wrap break-words">{m.texto}</p>
                        </div>
                        <p className="text-[11px] text-ink-400 text-right px-1 tnum">{fmtTs(m.quando)}</p>
                      </div>
                      {m.semResposta && <Pill tom="attention" className="!text-[12px] px-1">aguardando resposta</Pill>}
                    </div>
                  ) : (
                    <div key={m.chave} className="flex justify-start gap-2">
                      <div className="w-7 h-7 rounded-full bg-white border border-line flex items-center justify-center text-ink-500 font-semibold text-[10.5px] flex-shrink-0 mt-1">RH</div>
                      <div className="max-w-[82%] space-y-1">
                        <div className="bg-white border border-line rounded-xl rounded-bl-[4px] px-4 py-2.5">
                          <p className="text-[15px] leading-[22px] text-ink-900 whitespace-pre-wrap break-words">{m.texto}</p>
                        </div>
                        <p className="text-[11px] text-ink-400 px-1 tnum">{fmtTs(m.quando)}</p>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <EmptyState icon={MessageCircle} title="Nenhuma mensagem ainda." hint="Envie uma mensagem para o RH abaixo." />
            )}

            {/* Caixa de envio — flutua acima da barra de abas (por isso tem sombra) */}
            <div className="sticky bg-white border border-line rounded-xl shadow-lift p-1.5 flex items-end gap-1.5" style={{ bottom: "calc(4.75rem + env(safe-area-inset-bottom))" }}>
              <textarea
                className="input flex-1 resize-none !text-base !border-0 !shadow-none focus:!shadow-none"
                rows={1}
                placeholder="Mensagem para o RH"
                aria-label="Mensagem para o RH"
                value={duvidaText}
                onChange={e => setDuvidaText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && duvidaText.trim()) { e.preventDefault(); enviarDuvida.mutate(duvidaText.trim()) } }}
              />
              <button
                className="btn-primary !h-11 !w-11 !min-h-0 !p-0 shrink-0"
                aria-label="Enviar"
                disabled={!duvidaText.trim() || enviarDuvida.isPending}
                onClick={() => { if (duvidaText.trim()) enviarDuvida.mutate(duvidaText.trim()) }}
              >
                <Send size={18} strokeWidth={1.75} />
              </button>
            </div>
          </>
        )}

        {/* ─── AGENDA TAB ─── */}
        {tab === 'agenda' && (() => {
          // ── UM calendário só (antes eram um por vínculo + a lista de planejadas) ──
          // Mostra tudo dela no mês: dias de escala, visitas da agenda, o que já
          // registrou, faltas e trocas. Filtra por cliente. Toque num dia para ver
          // o cliente, o horário (se tiver) e registrar ou trocar.
          const monthDate = new Date(agendaMonth + '-15')
          const daysInMonth = getDaysInMonth(monthDate)
          const firstDow = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1).getDay()
          const hojeStr = hojeISO()
          const vinculos = (folhaLinks as FolhaLink[] | undefined) || []
          const clientesDela = Array.from(new Map(vinculos.filter(l => l.client).map(l => [l.client!.id, l.client!.name])).entries())
          const nomeDoCliente = (id?: string | null) => {
            if (!id) return ''
            const l = ((links as FolhaLink[] | undefined) || []).find(x => x.client?.id === id)
            return l?.client?.name || 'Cliente'
          }
          const filtroOk = (clientId?: string | null) => !agendaCliente || clientId === agendaCliente
          const itensDoDia = (ds: string): ItemAgenda[] => {
            const out: ItemAgenda[] = []
            // Escala (fixo com escala cadastrada)
            for (const l of vinculos) {
              if (!hasKnownSchedule(l) || effectiveType(l) === 'Consultoria' || !filtroOk(l.client?.id)) continue
              if ((l.start_date && ds < l.start_date) || (l.contract_end_date && ds > l.contract_end_date)) continue
              if (!isDayOff(l, ds)) out.push({ tipo: 'escala', clientId: l.client?.id || '', linkId: l.id })
            }
            // Visitas da agenda
            for (const a of (agenda || []) as AgendaItem[]) {
              if (a.planned_date !== ds || !filtroOk(a.client_id)) continue
              const feita = (agendaVisits || []).some(v => v.visit_date === ds && v.client_id === a.client_id && v.check_out && !v.is_unavailable)
              const alterada = !!a.original_client_id || (!!a.original_date && a.original_date !== a.planned_date)
              out.push({ tipo: 'visita', clientId: a.client_id || '', agenda: a, feita, alterada })
            }
            // O que ela registrou (e não está na agenda)
            for (const v of (agendaVisits || []) as { id: string; visit_date: string; client_id: string; check_in?: string; check_out?: string; is_unavailable?: boolean }[]) {
              if (v.visit_date !== ds || !filtroOk(v.client_id)) continue
              if (v.is_unavailable) { out.push({ tipo: 'falta', clientId: v.client_id }); continue }
              if (!v.check_out) continue
              if (out.some(i => i.tipo === 'visita' && i.clientId === v.client_id)) continue
              out.push({ tipo: 'feita', clientId: v.client_id, horario: `${v.check_in?.slice(0, 5) || ''}–${v.check_out?.slice(0, 5) || ''}` })
            }
            // Avisos: falta e troca de dia da escala
            for (const n of (notices as Notice[] | undefined) || []) {
              if (!filtroOk(n.client_id)) continue
              if (n.type === 'falta' && n.notice_date === ds && !out.some(i => i.tipo === 'falta' && i.clientId === n.client_id)) out.push({ tipo: 'falta', clientId: n.client_id, aviso: n })
              if (n.type === 'troca' && (n.notice_date === ds || n.swap_work_date === ds)) out.push({ tipo: 'troca', clientId: n.client_id, aviso: n })
            }
            // Mesmo cliente no mesmo dia já na agenda (ex.: "Primeiro dia no cliente")
            // ou já registrado: o dia da escala é o mesmo compromisso, não aparece de novo
            return out.filter(i => i.tipo !== 'escala'
              || !out.some(o => (o.tipo === 'visita' || o.tipo === 'feita') && o.clientId === i.clientId))
          }
          // Repaginação 12/2026: as duas trocas eram quase a mesma cor (argila) — a troca de
          // folga virou o pontinho vazado; auditoria saiu do violeta (violeta é só carimbo)
          const corDoItem = (i: ItemAgenda) =>
            i.tipo === 'visita' ? (i.feita ? 'bg-green-600' : i.alterada ? 'bg-orange-500' : 'bg-amber-400')
            : i.tipo === 'feita' ? 'bg-green-600'
            : i.tipo === 'falta' ? 'bg-red-600'
            : i.tipo === 'troca' ? 'bg-white ring-[1.5px] ring-inset ring-orange-500'
            : 'bg-sky-500'
          // 07/12/2026 (varredura "sistema poluído"): a legenda mostra só as cores que aparecem no mês dela
          // (a consultora via "Dia de escala" e "Troca de folga", que nunca acontecem com ela)
          const coresNoMes = new Set<string>()
          for (let d = 1; d <= daysInMonth; d++) itensDoDia(`${agendaMonth}-${String(d).padStart(2, '0')}`).forEach(i => coresNoMes.add(corDoItem(i)))
          const podeAgendar = vinculos.some(l => effectiveType(l) === 'Consultoria' && (l as { agenda_mode?: string }).agenda_mode !== 'gestor' && contratoEmVigor(l))

          return (
            <>
              <div className="space-y-3">
                <PageHeader title="Minha agenda" actions={podeAgendar && (
                  <button className="btn-primary" onClick={() => {
                    const l = vinculos.find(x => effectiveType(x) === 'Consultoria' && (x as { agenda_mode?: string }).agenda_mode !== 'gestor' && contratoEmVigor(x))
                    if (l?.client) { setAgendaForm({ clientId: l.client.id, clientName: l.client.name }); setAgendaEntry(p => ({ ...p, planned_date: '' })) }
                  }}><Plus size={16} strokeWidth={2} /> Agendar</button>
                )} />
                <MesSeletor value={agendaMonth} onChange={setAgendaMonth} />
                {clientesDela.length > 1 && (
                  <select className="input !text-base w-full" aria-label="Filtrar por cliente" value={agendaCliente} onChange={e => setAgendaCliente(e.target.value)}>
                    <option value="">Todos os clientes</option>
                    {clientesDela.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
                  </select>
                )}
              </div>

              <section className="card p-3">
                <div className="grid grid-cols-7 gap-1 mb-1.5">
                  {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d, i) => <div key={i} className="lbl text-center !text-primary-700">{d}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: firstDow }).map((_, i) => <div key={`b${i}`} />)}
                  {Array.from({ length: daysInMonth }).map((_, i) => {
                    const ds = `${agendaMonth}-${String(i + 1).padStart(2, '0')}`
                    const itens = itensDoDia(ds)
                    const auds = (auditoriasGR || []).filter(a => a.data === ds)
                    const tem = itens.length + auds.length > 0
                    const ehHoje = ds === hojeStr
                    return (
                      <button key={ds} onClick={() => setDiaAgenda(ds)} aria-current={ehHoje ? 'date' : undefined}
                        className={`aspect-square min-h-[40px] rounded-lg border flex flex-col items-center justify-center gap-1 transition-colors ${ehHoje ? 'border-primary-700 bg-[#EAF2ED]' : tem ? 'border-line bg-white hover:border-line-strong' : 'border-transparent bg-ink-50 hover:border-line'}`}>
                        <span className={`text-[13px] tnum leading-none ${ehHoje ? 'font-bold text-primary-700' : tem ? 'font-semibold text-ink-900' : 'text-ink-400'}`}>{i + 1}</span>
                        {tem && (
                          <span className="flex gap-[3px]">
                            {auds.slice(0, 2).map((_, k) => <span key={`a${k}`} className="w-1.5 h-1.5 rounded-full bg-ink-800" />)}
                            {itens.slice(0, 3 - Math.min(auds.length, 2)).map((it, k) => <span key={k} className={`w-1.5 h-1.5 rounded-full ${corDoItem(it)}`} />)}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                {/* Legenda só com as cores que aparecem no mês dela */}
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 mt-3 px-1 text-[12px] text-ink-500">
                  {([['bg-amber-400', 'Visita marcada'], ['bg-green-600', 'Feita'], ['bg-orange-500', 'Trocada'], ['bg-sky-500', 'Dia de escala'], ['bg-red-600', 'Falta'], ['bg-white ring-[1.5px] ring-inset ring-orange-500', 'Troca de folga']] as const)
                    .filter(([cor]) => coresNoMes.has(cor))
                    .map(([cor, rot]) => <span key={cor} className="flex items-center gap-1.5"><span className={`w-2 h-2 rounded-full ${cor}`} />{rot}</span>)}
                  {(auditoriasGR || []).length > 0 && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-ink-800" />Auditoria</span>}
                </div>
              </section>

              {vinculos.length === 0 && (
                <EmptyState icon={CalendarDays} title="Você ainda não tem agenda." hint="O RH vai montar os seus dias." />
              )}

              {/* Dia aberto */}
              {diaAgenda && (() => {
                const ds = diaAgenda
                const itens = itensDoDia(ds)
                const futuro = ds > hojeStr
                const registrarNoDia = (clientId: string, a?: AgendaItem) => {
                  setEditingPontoId(null)
                  setPontoForm({ ...EMPTY_PONTO, visit_date: ds, client_id: clientId, unit_id: a?.unit_id || '', unit_name: a?.unit?.name || '',
                    ...horarioDoContrato(clientId, ds), ...(a?.planned_time ? { check_in: a.planned_time.slice(0, 5) } : {}) })
                  setAtestadoFile(null); setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false)
                  setDiaAgenda(null)
                  setShowPontoModal(true)
                }
                return (
                  <div className="modal-overlay" onClick={() => setDiaAgenda(null)}>
                    <div className="modal-box max-w-sm space-y-4" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center justify-between gap-3">
                        <h3 className="text-[15px] leading-[22px] font-semibold text-ink-900 first-letter:uppercase">
                          {new Date(ds + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}
                        </h3>
                        <button onClick={() => setDiaAgenda(null)} className="btn-icon w-11 h-11 -mr-2.5 shrink-0" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
                      </div>
                      {itens.length === 0 && !(auditoriasGR || []).some(a => a.data === ds) && <p className="text-sm text-ink-500">Nada neste dia.</p>}
                      {(auditoriasGR || []).filter(a => a.data === ds).map(a => (
                        <div key={a.id} className="rounded-lg border border-line bg-white p-3 flex items-start gap-2.5">
                          <span className="mt-1.5 w-2 h-2 rounded-full shrink-0 bg-ink-800" />
                          <div className="flex-1 min-w-0 space-y-0.5">
                            <p className="lbl">Auditoria{a.realizada_em ? ' · realizada' : ''}</p>
                            <p className="text-sm font-semibold text-ink-900">{a.fornecedor}{a.planta ? ` · ${a.planta}` : ''}</p>
                            <p className="text-[13px] text-ink-700">{[a.horario ? `às ${a.horario}` : 'Horário a confirmar', a.local || [a.cidade, a.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ')}</p>
                            {a.endereco && <p className="text-[13px] text-ink-500">{a.endereco}</p>}
                            {(a.contato || a.telefone) && <p className="text-[13px] text-ink-500">Contato: {[a.contato, a.telefone].filter(Boolean).join(' · ')}</p>}
                            {a.produtos && <p className="text-[13px] text-ink-500">Produtos: {a.produtos}</p>}
                          </div>
                        </div>
                      ))}
                      <div className="space-y-2">
                        {itens.map((it, k) => {
                          const nome = nomeDoCliente(it.clientId)
                          if (it.tipo === 'visita' && it.agenda) {
                            const a = it.agenda
                            return (
                              <div key={k} className={`rounded-lg border p-3 space-y-3 ${it.alterada ? 'border-orange-200 bg-orange-50/60' : 'border-line bg-white'}`}>
                                <div className="flex items-start gap-2.5">
                                  <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${corDoItem(it)}`} />
                                  <div className="flex-1 min-w-0 space-y-0.5">
                                    <p className="text-sm font-semibold text-ink-900">{nome}</p>
                                    <p className="text-[13px] text-ink-500">
                                      {[a.unit?.name, a.planned_time ? `às ${a.planned_time.slice(0, 5)}` : null, a.hours_expected ? `${a.hours_expected}h` : null].filter(Boolean).join(' · ') || 'Sem horário definido'}
                                    </p>
                                    {a.notes && a.notes !== a.unit?.name && <p className="text-[13px] text-ink-500">{a.notes}</p>}
                                    {it.alterada && (
                                      <p className="text-[13px] text-orange-700">
                                        Trocada{a.original_client_id ? ` — antes: ${nomeDoCliente(a.original_client_id)}` : ''}
                                        {a.original_date && a.original_date !== a.planned_date ? ` — era ${formatDate(a.original_date)}` : ''}
                                      </p>
                                    )}
                                    {it.feita && <Pill tom="done" className="pt-0.5">Registrada</Pill>}
                                  </div>
                                </div>
                                {!it.feita && (
                                  <div className="flex gap-2">
                                    <button className="btn-primary flex-1" disabled={futuro}
                                      title={futuro ? 'Disponível no dia da visita' : undefined}
                                      onClick={() => registrarNoDia(a.client_id || '', a)}>Registrar</button>
                                    <button className="btn-secondary flex-1" onClick={() => {
                                      setDiaAgenda(null)
                                      setTroca({ agenda: a, modo: 'cliente', cliente: '', unidade: '', data: a.planned_date, motivo: '' })
                                    }}>Trocar</button>
                                    {!a.created_by_admin && (
                                      <button className="btn-icon w-11 h-11 shrink-0 !text-red-600 hover:!bg-red-50" aria-label="Excluir"
                                        onClick={async () => { if (await confirmar({ titulo: 'Tirar esta visita da agenda?', perigo: true, confirmar: 'Tirar' })) deleteAgenda.mutate(a.id) }}>
                                        <Trash2 size={16} strokeWidth={1.75} />
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )
                          }
                          if (it.tipo === 'escala') {
                            return (
                              <div key={k} className="rounded-lg border border-line bg-white p-3 space-y-3">
                                <div className="flex items-start gap-2.5">
                                  <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${corDoItem(it)}`} />
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-semibold text-ink-900">{nome}</p>
                                    <p className="text-[13px] text-ink-500">Dia de trabalho pela escala</p>
                                  </div>
                                </div>
                                <div className="flex gap-2">
                                  <button className="btn-primary flex-1" disabled={futuro} onClick={() => registrarNoDia(it.clientId)}>Registrar</button>
                                  <button className="btn-secondary flex-1" onClick={() => {
                                    setDiaAgenda(null)
                                    setDayModal({ date: ds, linkId: it.linkId! }); setNoticeAction(''); setNoticeForm({ reason: '', otherDate: '' })
                                  }}>Trocar dia</button>
                                </div>
                              </div>
                            )
                          }
                          return (
                            <div key={k} className={`rounded-lg border px-3 py-2.5 flex items-start gap-2.5 ${it.tipo === 'falta' ? 'border-red-200 bg-red-50' : 'border-line-soft bg-ink-50'}`}>
                              <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${corDoItem(it)}`} />
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-ink-900">{nome}</p>
                                <p className="text-[13px] text-ink-500">
                                  {it.tipo === 'feita' ? `Registrado ${it.horario || ''}`
                                    : it.tipo === 'falta' ? `Falta${it.aviso?.reason ? ` — ${it.aviso.reason}` : ''}`
                                    : it.aviso?.notice_date === ds ? `Folga por troca — trabalha em ${it.aviso?.swap_work_date ? formatDate(it.aviso.swap_work_date) : '?'}`
                                    : `Trabalha no lugar de ${it.aviso ? formatDate(it.aviso.notice_date) : ''}`}
                                </p>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      {podeAgendar && ds >= hojeStr && (
                        <button className="btn-ghost w-full h-11 text-primary-700" onClick={() => {
                          const l = vinculos.find(x => effectiveType(x) === 'Consultoria' && (x as { agenda_mode?: string }).agenda_mode !== 'gestor' && contratoEmVigor(x))
                          if (l?.client) { setAgendaForm({ clientId: l.client.id, clientName: l.client.name }); setAgendaEntry(p => ({ ...p, planned_date: ds })); setDiaAgenda(null) }
                        }}><Plus size={16} strokeWidth={1.75} /> Agendar visita neste dia</button>
                      )}
                    </div>
                  </div>
                )
              })()}
            </>
          )
        })()}
      </main>

      {/* ── Trocar visita (cliente/unidade ou dia) — só para vínculos dela ── */}
      {troca && (() => {
        const a = troca.agenda
        const vinculosNoDia = ((folhaLinks as FolhaLink[] | undefined) || []).filter(l => l.client
          && (!l.start_date || troca.data >= l.start_date) && (!l.contract_end_date || troca.data <= l.contract_end_date))
        const clientesTroca = Array.from(new Map(vinculosNoDia.map(l => [l.client!.id, l.client!.name])).entries())
        const clienteAlvo = troca.modo === 'cliente' ? troca.cliente : (a.client_id || '')
        const unidades = clienteAlvo ? getLinkUnitsForClient(clienteAlvo) : []
        const nomeAtual = ((links as FolhaLink[] | undefined) || []).find(l => l.client?.id === a.client_id)?.client?.name || 'Cliente'
        const valido = troca.modo === 'cliente'
          ? !!troca.cliente && (troca.cliente !== a.client_id || (!!troca.unidade && troca.unidade !== a.unit_id))
          : !!troca.data && troca.data !== a.planned_date
        return (
          <div className="modal-overlay" onClick={() => setTroca(null)}>
            <div className="modal-box max-w-sm space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="section-title">Trocar visita</h3>
                  <p className="text-[13px] text-ink-500 mt-0.5">{nomeAtual}{a.unit?.name ? ` · ${a.unit.name}` : ''} · {formatDate(a.planned_date)}</p>
                </div>
                <button type="button" onClick={() => setTroca(null)} className="btn-icon w-11 h-11 -mr-2.5 -mt-2 shrink-0" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
              </div>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Tipo de troca">
                {([['cliente', 'Outro cliente', 'no mesmo dia'], ['dia', 'Outro dia', 'mesmo cliente']] as const).map(([m, t, d]) => (
                  <button key={m} type="button" aria-pressed={troca.modo === m} onClick={() => setTroca(p => p ? { ...p, modo: m, data: m === 'cliente' ? a.planned_date : p.data } : p)}
                    className={`text-left px-3 py-2.5 rounded-lg border transition-colors ${troca.modo === m ? 'border-primary-700 bg-primary-50 ring-1 ring-inset ring-primary-700' : 'border-line bg-white hover:border-line-strong'}`}>
                    <p className="text-sm font-semibold text-ink-900">{t}</p>
                    <p className="text-[12.5px] text-ink-500">{d}</p>
                  </button>
                ))}
              </div>

              {troca.modo === 'cliente' ? (
                <>
                  <div>
                    <label className="label">Vai para qual cliente? *</label>
                    <select className="input" value={troca.cliente} onChange={e => setTroca(p => p ? { ...p, cliente: e.target.value, unidade: '' } : p)}>
                      <option value="">Escolha…</option>
                      {clientesTroca.map(([id, nome]) => <option key={id} value={id}>{nome}{id === a.client_id ? ' (mesmo cliente, outra unidade)' : ''}</option>)}
                    </select>
                    <p className="hint">Só aparecem os clientes em que você atua.</p>
                  </div>
                  {troca.cliente && unidades.length > 0 && (
                    <div>
                      <label className="label">Unidade{troca.cliente === a.client_id ? ' *' : ''}</label>
                      <select className="input" value={troca.unidade} onChange={e => setTroca(p => p ? { ...p, unidade: e.target.value } : p)}>
                        <option value="">{troca.cliente === a.client_id ? 'Escolha…' : 'Qualquer unidade'}</option>
                        {unidades.filter(u => troca.cliente !== a.client_id || u.id !== a.unit_id).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <label className="label">Novo dia *</label>
                  <input type="date" className="input" min={hojeISO()} value={troca.data} onChange={e => setTroca(p => p ? { ...p, data: e.target.value } : p)} />
                </div>
              )}

              <div>
                <label className="label">Motivo</label>
                <textarea className="input" rows={2} placeholder="Opcional" value={troca.motivo} onChange={e => setTroca(p => p ? { ...p, motivo: e.target.value } : p)} />
              </div>

              <div className="notice">Essa troca será notificada aos responsáveis no sistema.</div>

              <div className="flex flex-col-reverse sm:flex-row gap-2">
                <button className="btn-secondary flex-1" onClick={() => setTroca(null)}>Cancelar</button>
                <button className="btn-primary flex-1" disabled={!valido || trocarVisita.isPending} onClick={() => trocarVisita.mutate()}>
                  {trocarVisita.isPending ? 'Salvando…' : 'Confirmar troca'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ─── AGENDA ADD MODAL ─── */}
      {agendaForm && (
        <div className="modal-overlay">
          <div className="modal-box max-w-sm space-y-4">
            <div>
              <h3 className="section-title">Planejar visita</h3>
              <p className="text-[13px] text-ink-500 mt-0.5">Escolha só o dia que pretende ir. O horário você lança no dia, ao registrar.</p>
              <div className="flex gap-2 mt-3 flex-wrap">
                {/* Só cliente de consultoria e ainda em vigor: `links` cru trazia
                    cliente de onde ela já saiu e cliente de escala fixa, onde
                    planejar visita não existe. */}
                {(folhaLinks as FolhaLink[] | undefined)?.filter(l =>
                  effectiveType(l) === 'Consultoria' && (l as { agenda_mode?: string }).agenda_mode !== 'gestor' && contratoEmVigor(l)
                ).map(l => {
                  const c = (l as { client?: { id: string; name: string } }).client
                  if (!c) return null
                  return (
                    <Chip key={l.id} ativo={agendaForm.clientId === c.id} onClick={() => setAgendaForm({ clientId: c.id, clientName: c.name })}>
                      {c.name}
                    </Chip>
                  )
                })}
              </div>
            </div>

            {getUnitsForClient(agendaForm.clientId).length > 0 && (
              <div>
                <label className="label">Unidade</label>
                <select className="input" value={agendaEntry.unit_id} onChange={e => setAgendaEntry(p => ({ ...p, unit_id: e.target.value }))}>
                  <option value="">Qualquer unidade</option>
                  {getUnitsForClient(agendaForm.clientId).map(u => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="label">Dia *</label>
              <input className="input" type="date" value={agendaEntry.planned_date} onChange={e => setAgendaEntry(p => ({ ...p, planned_date: e.target.value }))} />
            </div>

            <div>
              <label className="label">Observação <span className="text-ink-500 font-normal">— opcional</span></label>
              <input className="input" placeholder="Ex: aula de cozinha, avaliação..." value={agendaEntry.notes} onChange={e => setAgendaEntry(p => ({ ...p, notes: e.target.value }))} />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
              <button className="btn-secondary" onClick={() => setAgendaForm(null)}>Cancelar</button>
              <button
                className="btn-primary sm:flex-1"
                onClick={() => addAgenda.mutate()}
                disabled={addAgenda.isPending || !agendaEntry.planned_date}
              >
                {addAgenda.isPending ? 'Salvando...' : 'Salvar na agenda'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Dia da agenda (avisar falta / trocar dia) ── */}
      {dayModal && (() => {
        const link = (folhaLinks as FolhaLink[] | undefined)?.find(l => l.id === dayModal.linkId)
        const off = link ? isDayOff(link, dayModal.date) : false
        const existing = (notices as Notice[] | undefined)?.find(n =>
          n.client_id === link?.client?.id && (n.notice_date === dayModal.date || n.swap_work_date === dayModal.date))
        return (
          <div className="modal-overlay">
            <div className="modal-box max-w-sm space-y-4">
              <div>
                <h3 className="section-title">{formatDate(dayModal.date)}</h3>
                <p className="text-[13px] text-ink-500 mt-0.5">{link?.client?.name} · {off ? 'Dia de folga pela escala' : 'Dia de trabalho pela escala'}</p>
              </div>

              {existing ? (
                <div className={`notice flex-col !gap-1 ${existing.type === 'falta' ? 'notice-late' : ''}`}>
                  {existing.type === 'falta'
                    ? <p>Você já avisou que vai <strong>faltar</strong> neste dia.</p>
                    : <p>Troca combinada: folga em <strong>{formatDate(existing.notice_date)}</strong> e trabalha em <strong>{existing.swap_work_date ? formatDate(existing.swap_work_date) : '?'}</strong>.</p>}
                  <button className="text-[13px] font-semibold underline underline-offset-2 min-h-[40px] -mb-2" onClick={() => deleteNotice.mutate(existing.id)}>Cancelar este aviso</button>
                </div>
              ) : noticeAction === '' ? (
                <div className="space-y-2">
                  {!off && (
                    <>
                      <button className="w-full text-left px-4 py-3 rounded-lg border border-line bg-white hover:border-line-strong hover:bg-ink-50 transition-colors"
                        onClick={() => setNoticeAction('troca-folgar')}>
                        <span className="block text-sm font-semibold text-ink-900">Quero trocar este dia</span>
                        <span className="block text-[13px] text-ink-500">Folgo aqui e trabalho em outro dia no lugar</span>
                      </button>
                    </>
                  )}
                  {off && (
                    <button className="w-full text-left px-4 py-3 rounded-lg border border-line bg-white hover:border-line-strong hover:bg-ink-50 transition-colors"
                      onClick={() => setNoticeAction('troca-trabalhar')}>
                      <span className="block text-sm font-semibold text-ink-900">Vou trabalhar nesta folga</span>
                      <span className="block text-[13px] text-ink-500">No lugar de um dia de trabalho da escala</span>
                    </button>
                  )}
                </div>
              ) : noticeAction === 'falta' ? (
                <div className="space-y-3">
                  <div>
                    <label className="label">Motivo da falta *</label>
                    <select className="input" value={noticeForm.reason} onChange={e => setNoticeForm(p => ({ ...p, reason: e.target.value }))}>
                      <option value="">Selecionar...</option>
                      <option value="Atestado médico">Atestado médico</option>
                      <option value="Consulta médica">Consulta médica</option>
                      <option value="Emergência familiar">Emergência familiar</option>
                      <option value="Compromisso pessoal">Compromisso pessoal</option>
                      <option value="Outro">Outro</option>
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn-danger flex-1" disabled={!noticeForm.reason || addNotice.isPending}
                      onClick={() => addNotice.mutate({ client_id: link!.client!.id, type: 'falta', notice_date: dayModal.date, reason: noticeForm.reason })}>
                      {addNotice.isPending ? 'Enviando...' : 'Avisar falta'}
                    </button>
                    <button className="btn-ghost h-11 px-4" onClick={() => setNoticeAction('')}>Voltar</button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-ink-700">
                    {noticeAction === 'troca-folgar'
                      ? <>Você folga em <strong>{formatDate(dayModal.date)}</strong>. Qual dia vai <strong>trabalhar</strong> no lugar?</>
                      : <>Você trabalha em <strong>{formatDate(dayModal.date)}</strong>. Qual dia de trabalho vai <strong>folgar</strong> no lugar?</>}
                  </p>
                  <input className="input" type="date" aria-label="Outro dia" value={noticeForm.otherDate} onChange={e => setNoticeForm(p => ({ ...p, otherDate: e.target.value }))} />
                  <p className="text-[13px] text-amber-700">Troca não gera pagamento extra — é só um remanejamento da escala.</p>
                  <div className="flex gap-2">
                    <button className="btn-primary flex-1" disabled={!noticeForm.otherDate || addNotice.isPending}
                      onClick={() => {
                        const folgaDate = noticeAction === 'troca-folgar' ? dayModal.date : noticeForm.otherDate
                        const workDate = noticeAction === 'troca-folgar' ? noticeForm.otherDate : dayModal.date
                        addNotice.mutate({ client_id: link!.client!.id, type: 'troca', notice_date: folgaDate, swap_work_date: workDate })
                      }}>
                      {addNotice.isPending ? 'Salvando...' : 'Registrar troca'}
                    </button>
                    <button className="btn-ghost h-11 px-4" onClick={() => setNoticeAction('')}>Voltar</button>
                  </div>
                </div>
              )}

              <button className="btn-ghost w-full h-11" onClick={() => { setDayModal(null); setNoticeAction('') }}>Fechar</button>
            </div>
          </div>
        )
      })()}

      {showSenha && <TrocarSenha token={token || ''} onClose={() => setShowSenha(false)} />}

      {/* ── Registrar dia: tela única, cabeçalho e botão fixos (redesenho de 30/09) ──
          Fixo: trabalhei / folga / falta + dia extra · Consultoria: visita com unidade */}
      {showPontoModal && (() => {
        const modalLink = getLinkForClient(pontoForm.client_id, pontoForm.visit_date)
        const isConsultoria = effectiveType(modalLink) === 'Consultoria'
        // Falta saiu do portal (Gabriel, 30/09/2026): pagamos por dia trabalhado.
        // Folga voltou (14/10/2026) para o Fixo mensal: dia em que o cliente ou o
        // gestor dispensou. Sem a palavra "feriado": cada contrato decide se
        // feriado é folga. Registro antigo de falta aberto pelo lápis ainda mostra o que era.
        const mensal = recebeMensal(modalLink) && pontoForm.day_type !== 'normal'
        // "Trabalho" = registro com horário. Quem não recebe mensal só registra trabalho.
        const trabalho = !mensal || pontoForm.day_type === 'normal'
        const folgaDaEscala = !!modalLink && !isConsultoria && isDayOff(modalLink, pontoForm.visit_date)
        const dayIsOff = trabalho && folgaDaEscala
        // Escala do cliente (15/10/2026): só preenche o ponto, não existe dia extra
        const noFixedSchedule = !isConsultoria && !!modalLink && !hasKnownSchedule(modalLink) && modalLink.work_schedule_type !== 'cliente'
        const unidades = pontoForm.client_id ? getLinkUnitsForClient(pontoForm.client_id) : []
        const precisaUnidade = isConsultoria && trabalho && unidades.length > 0
        const hoje = hojeISO()
        const ehHoje = pontoForm.visit_date === hoje
        const ontem = (() => { const d = new Date(hoje + 'T12:00:00'); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
        const contrato = pontoForm.client_id ? horarioDoContrato(pontoForm.client_id, pontoForm.visit_date) as { check_in?: string; check_out?: string } : {}
        const temHorario = !!pontoForm.check_in && !!pontoForm.check_out && pontoForm.check_in !== pontoForm.check_out
        const intervalo = !isConsultoria ? Number(modalLink?.break_minutes) || 0 : 0
        const liquido = temHorario ? minutosLiquidos({ check_in: pontoForm.check_in, check_out: pontoForm.check_out }, intervalo) : 0
        const existente = editingPontoId ? ((folhaVisits || []) as { id: string; report_url?: string; atestado_url?: string }[]).find(v => v.id === editingPontoId) : undefined
        const pedeRelatorio = trabalho && (isConsultoria || modalLink?.service_type === 'Volante' || pagaPorDiaria(modalLink))
        const nomeCliente = clientesDoDia(pontoForm.visit_date).find(c => c.id === pontoForm.client_id)?.name
          || ((links as FolhaLink[] | undefined) || []).find(l => l.client?.id === pontoForm.client_id)?.client?.name || ''
        const agora = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
        const fechar = () => { setShowPontoModal(false); setPontoForm(EMPTY_PONTO); setAtestadoFile(null); setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false); setEditingPontoId(null); setMostrarObs(false) }
        const motivos = pontoForm.day_type === 'feriado'
          ? ['Folga dada pelo cliente', 'Cliente fechado', 'Liberada pelo gestor', 'Outro']
          : ['Atestado médico', 'Doença sem atestado', 'Emergência familiar', 'Licença maternidade/paternidade', 'Licença especial', 'Problema no transporte', 'Outro']

        // O que falta para salvar — aparece no rodapé, em vez de um erro depois
        const falta = !pontoForm.client_id ? 'Escolha o cliente'
          : !trabalho && folgaDaEscala ? 'Este dia já é folga pela escala'
          : !trabalho && !pontoForm.unavailability_reason ? 'Escolha o motivo'
          : precisaUnidade && !pontoForm.unit_id ? 'Escolha a unidade'
          : trabalho && !pontoForm.check_in ? `Informe ${isConsultoria ? 'o início' : 'a entrada'}`
          : trabalho && !pontoForm.check_out ? `Informe ${isConsultoria ? 'o fim' : 'a saída'}`
          : trabalho && !temHorario ? 'Entrada e saída estão iguais'
          : trabalho && pontoForm.is_swap && !pontoForm.swapped_from ? 'Informe o dia que você trocou'
          : null
        const resumo = falta ? null
          : trabalho
            ? [nomeCliente, isConsultoria ? pontoForm.unit_name : null, `${pontoForm.check_in}–${pontoForm.check_out}`, fmtHoras(liquido)].filter(Boolean).join(' · ')
            : `${pontoForm.day_type === 'feriado' ? 'Folga' : 'Falta'} · ${pontoForm.unavailability_reason}${atestadoFile ? ' · com atestado' : ''}`
        const rotuloSalvar = registrarPonto.isPending ? 'Salvando…'
          : editingPontoId ? 'Salvar alterações'
          : !trabalho ? (pontoForm.day_type === 'feriado' ? 'Registrar folga' : 'Registrar falta')
          : 'Salvar'

        return (
        // Altura fixa no celular e sem fechar ao tocar fora: arrastar o dedo não
        // pode sumir com o que ela já preencheu. Fecha só no X.
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-ink-900/40 animate-fade-in overscroll-none">
          <div className="w-full sm:max-w-md bg-ground rounded-t-xl sm:rounded-xl shadow-lift flex flex-col h-[92dvh] sm:h-auto sm:max-h-[90vh] overflow-hidden">

            {/* Cabeçalho fixo: o dia em destaque */}
            <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 bg-white border-b border-line">
              <div className="min-w-0">
                <h3 className="text-[22px] font-semibold tracking-tight leading-7 text-ink-900 first-letter:uppercase truncate">
                  {new Date(pontoForm.visit_date + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}
                </h3>
                {editingPontoId && <p className="text-[13px] text-ink-500 mt-0.5">Editar registro</p>}
              </div>
              <button type="button" onClick={fechar} aria-label="Fechar" className="btn-icon w-11 h-11 -mr-2.5 -mt-1.5 shrink-0">
                <X size={20} strokeWidth={1.75} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-5 space-y-5">
              {/* Quando */}
              <div className="flex gap-2">
                <Chip ativo={ehHoje} onClick={() => setPontoForm(p => ({ ...p, visit_date: hoje }))}>Hoje</Chip>
                <Chip ativo={pontoForm.visit_date === ontem} onClick={() => setPontoForm(p => ({ ...p, visit_date: ontem }))}>Ontem</Chip>
                <label className={`relative inline-flex items-center gap-1.5 px-4 h-11 rounded-full border text-sm font-medium cursor-pointer transition-colors ${!ehHoje && pontoForm.visit_date !== ontem ? 'border-primary-700 bg-primary-700 text-white' : 'border-line bg-white text-ink-700 hover:border-line-strong'}`}>
                  <CalendarDays size={16} strokeWidth={1.75} />
                  {!ehHoje && pontoForm.visit_date !== ontem ? formatDate(pontoForm.visit_date) : 'Outro dia'}
                  <input type="date" value={pontoForm.visit_date} max={hoje}
                    onChange={e => e.target.value && setPontoForm(p => ({ ...p, visit_date: e.target.value }))}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-[16px]" aria-label="Escolher outro dia" />
                </label>
              </div>

              {/* Onde */}
              {(() => {
                const opcoes = clientesDoDia(pontoForm.visit_date)
                // Registro em edição pode ser de um cliente que já não está na lista
                const lista = pontoForm.client_id && !opcoes.some(c => c.id === pontoForm.client_id)
                  ? [...opcoes, { id: pontoForm.client_id, name: nomeCliente || 'Cliente' }] : opcoes
                const escolher = (cid: string) => setPontoForm(p => {
                  if (p.client_id === cid) return p
                  // Horário do contrato só quando ela ainda não digitou nada
                  const horario = !p.check_in && !p.check_out ? horarioDoContrato(cid, p.visit_date) : {}
                  const ag = ((agenda || []) as AgendaItem[]).find(a => a.client_id === cid && a.planned_date === p.visit_date)
                  return { ...p, client_id: cid, unit_id: ag?.unit_id || '', unit_name: ag?.unit?.name || '', ...(ag?.unit_id ? {} : unidadeUnica(cid)), is_extra: false, is_swap: false, swapped_from: '',
                    day_type: 'normal', unavailability_reason: '', ...horario,
                    ...(ag?.planned_time && !p.check_in ? { check_in: ag.planned_time.slice(0, 5) } : {}) }
                })
                return (
                  <div>
                    <p className="label">Onde</p>
                    {lista.length === 0 ? (
                      <p className="text-sm text-ink-500 bg-white border border-line rounded-lg px-3.5 py-3">
                        {(() => {
                          const fins = ((folhaLinks as FolhaLink[] | undefined) || [])
                            .map(l => l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : '')
                            .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f))
                            .sort()
                          const ultimo = fins[fins.length - 1] || ''
                          return ultimo && pontoForm.visit_date > ultimo
                            ? `Esse dia é depois do fim do contrato. Dá para lançar até ${formatDate(ultimo)}.`
                            : 'Nenhum cliente com vínculo valendo nesse dia.'
                        })()}
                      </p>
                    ) : (
                      // Campo que abre a lista dos clientes (com busca): ocupa uma
                      // linha só, tenha ela 1 ou 18 clientes
                      <CampoBusca titulo="Cliente" vazio="Escolha o cliente" valor={pontoForm.client_id}
                        itens={lista.map(c => ({ id: c.id, nome: c.name }))} onEscolher={escolher} />
                    )}
                    {modalLink && (
                      <p className="text-[12.5px] text-ink-500 mt-2">
                        {isConsultoria
                          ? (salarioConsultoria(modalLink) ? 'Consultoria · salário mensal' : 'Consultoria · por visita')
                          : [
                              pagaPorDiaria(modalLink) ? 'Fixo · por diária' : 'Fixo',
                              modalLink.work_schedule_type === 'cliente' ? 'escala do cliente' : modalLink.work_schedule_type ? `escala ${modalLink.work_schedule_type}` : null,
                              Number(modalLink.daily_hours) > 0 ? `${modalLink.daily_hours}h por dia` : null,
                              modalLink.work_start && modalLink.work_end ? `${modalLink.work_start.slice(0, 5)}–${modalLink.work_end.slice(0, 5)}` : null,
                              intervalo > 0 ? `${fmtHoras(intervalo)} de intervalo` : null,
                            ].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                )
              })()}

              {/* Trabalhei / Folga / Faltei: só aparece ao corrigir um registro antigo de folga ou falta.
                  Registro novo é ponto normal; folga fica num link discreto embaixo (pedido de 14/10) */}
              {modalLink && mensal && editingPontoId && (
                <div className="segmented grid grid-cols-3 w-full" role="group" aria-label="O que foi o dia">
                  {([['normal', 'Trabalhei', 'text-ink-900'], ['feriado', 'Folga', 'text-amber-700'], ['indisponivel', 'Faltei', 'text-red-700']] as const).map(([v, t, cor]) => (
                    <button key={v} type="button" aria-pressed={pontoForm.day_type === v}
                      onClick={() => setPontoForm(p => ({ ...p, day_type: v, is_extra: v === 'normal' ? p.is_extra : false, is_swap: v === 'normal' ? p.is_swap : false, unavailability_reason: v === p.day_type ? p.unavailability_reason : '' }))}
                      className={`!h-10 justify-center !text-sm ${pontoForm.day_type === v ? `${cor} !font-semibold` : ''}`}>
                      {t}
                    </button>
                  ))}
                </div>
              )}

              {/* Folga / falta num dia que já é folga pela escala */}
              {modalLink && !trabalho && folgaDaEscala && (
                <p className="notice">Este dia já é sua folga pela escala — não precisa registrar folga nem falta.</p>
              )}

              {/* Folga ou falta: motivo em um toque */}
              {modalLink && !trabalho && !folgaDaEscala && (
                <div className="space-y-4">
                  {!editingPontoId && (
                    <div className="notice items-center justify-between !py-1.5 !pr-1.5">
                      <p className="font-semibold">Registrando folga</p>
                      <button type="button" className="link-action h-10 px-2.5"
                        onClick={() => setPontoForm(p => ({ ...p, day_type: 'normal', unavailability_reason: '' }))}>Não, eu trabalhei</button>
                    </div>
                  )}
                  <div>
                    <p className="label">{pontoForm.day_type === 'feriado' ? 'Por que foi folga?' : 'Motivo da falta'}</p>
                    <div className="flex flex-wrap gap-2">
                      {motivos.map(m => (
                        <Chip key={m} ativo={pontoForm.unavailability_reason === m} onClick={() => { setPontoForm(p => ({ ...p, unavailability_reason: m })); if (m === 'Outro') setMostrarObs(true) }}>{m}</Chip>
                      ))}
                    </div>
                  </div>
                  {pontoForm.day_type === 'feriado' ? (
                    <p className="text-[13px] text-ink-500 leading-5">Folga é quando o cliente ou o gestor te dispensou nesse dia. Se foi você que não pôde ir, fale com o RH.</p>
                  ) : (
                    <Anexo rotulo="Atestado ou comprovante" dica={existente?.atestado_url ? 'Já anexado — toque para trocar' : 'Opcional'}
                      arquivo={atestadoFile} onEscolher={() => atestadoRef.current?.click()} onRemover={() => setAtestadoFile(null)} />
                  )}
                </div>
              )}

              {/* Trabalhou num dia de folga da escala: dia extra ou troca */}
              {modalLink && dayIsOff && (
                <div className="card p-4 space-y-3">
                  <p className="text-sm text-ink-900">Este dia é sua <strong>folga</strong> pela escala. O que foi?</p>
                  <div className="segmented grid grid-cols-2 w-full" role="group" aria-label="O que foi">
                    {([['extra', 'Dia extra'], ['troca', 'Troquei o dia']] as const).map(([v, t]) => {
                      const on = v === 'extra' ? pontoForm.is_extra : pontoForm.is_swap
                      return (
                        <button key={v} type="button" aria-pressed={on}
                          onClick={() => setPontoForm(p => v === 'extra' ? ({ ...p, is_extra: !p.is_extra, is_swap: false, swapped_from: '' }) : ({ ...p, is_swap: !p.is_swap, is_extra: false }))}
                          className="!h-10 justify-center !text-sm">
                          {t}
                        </button>
                      )
                    })}
                  </div>
                  {pontoForm.is_extra && <p className="text-[13px] text-ink-500">O RH é avisado e confere.</p>}
                  {pontoForm.is_swap && (
                    <div>
                      <label className="label">Qual dia da escala você trocou?</label>
                      <input className="input" type="date" value={pontoForm.swapped_from} onChange={e => setPontoForm(p => ({ ...p, swapped_from: e.target.value }))} />
                      <p className="hint">O dia trocado não fica pendente. Troca não gera pagamento a mais.</p>
                    </div>
                  )}
                  {!pontoForm.is_extra && !pontoForm.is_swap && <p className="text-[13px] text-ink-500">Sem escolher, fica como trabalho normal.</p>}
                </div>
              )}

              {/* Unidade (consultoria) */}
              {precisaUnidade && (
                <div>
                  <p className="label">Unidade</p>
                  <CampoBusca titulo="Unidade" vazio="Escolha a unidade" valor={pontoForm.unit_id}
                    itens={unidades.map(u => ({ id: u.id, nome: u.name, detalhe: u.visit_rate ? formatCurrency(u.visit_rate) : undefined }))}
                    onEscolher={id => { const u = unidades.find(x => x.id === id); setPontoForm(p => ({ ...p, unit_id: id, unit_name: u?.name || '' })) }} />
                </div>
              )}

              {/* Horários */}
              {modalLink && trabalho && (
                <div>
                  <div className="flex gap-2">
                    <CampoHora digitar={digitarHora} rotulo={isConsultoria ? 'Início' : 'Entrada'} valor={pontoForm.check_in} onChange={v => setPontoForm(p => ({ ...p, check_in: v }))} />
                    <CampoHora digitar={digitarHora} rotulo={isConsultoria ? 'Fim' : 'Saída'} valor={pontoForm.check_out} onChange={v => setPontoForm(p => ({ ...p, check_out: v }))} />
                  </div>
                  <div className="flex flex-wrap gap-2 mt-2.5">
                    {contrato.check_in && contrato.check_out && (pontoForm.check_in !== contrato.check_in || pontoForm.check_out !== contrato.check_out) && (
                      <Chip pequeno onClick={() => setPontoForm(p => ({ ...p, check_in: contrato.check_in!, check_out: contrato.check_out! }))}>
                        Horário do contrato {contrato.check_in}–{contrato.check_out}
                      </Chip>
                    )}
                    {temRelogioNativo && (
                      <Chip pequeno onClick={() => setDigitarHora(d => !d)}>
                        <Pencil size={14} strokeWidth={1.75} /> {digitarHora ? 'Usar o relógio' : 'Digitar o horário'}
                      </Chip>
                    )}
                    {ehHoje && (!pontoForm.check_in || !pontoForm.check_out) && (
                      <Chip pequeno onClick={() => setPontoForm(p => !p.check_in ? ({ ...p, check_in: agora() }) : ({ ...p, check_out: agora() }))}>
                        <Clock size={14} strokeWidth={1.75} /> {!pontoForm.check_in ? (isConsultoria ? 'Início agora' : 'Entrada agora') : (isConsultoria ? 'Fim agora' : 'Saída agora')}
                      </Chip>
                    )}
                  </div>

                  {/* O que o horário representa */}
                  {temHorario && (
                    <div className="mt-3 space-y-1">
                      <p className="text-sm text-ink-700 tnum">
                        <strong className="font-semibold text-ink-900">{fmtHoras(liquido)}</strong> de {isConsultoria ? 'visita' : 'trabalho'}
                        {intervalo > 0 && <span className="text-ink-500"> (já sem {fmtHoras(intervalo)} de intervalo)</span>}
                        {(() => {
                          if (!isConsultoria) return null
                          const unit = unidades.find(u => u.id === pontoForm.unit_id)
                          const valor = calcVisitAmount(unit?.visit_rate ?? null, pontoForm.check_in, pontoForm.check_out, Number(modalLink?.weekly_hours_quota) || null)
                          return valor != null ? <span className="text-ink-900 font-semibold"> · {formatCurrency(valor)}</span> : null
                        })()}
                      </p>
                      {(() => {
                        // Consultoria por visita: horas combinadas no mês
                        const quota = !salarioConsultoria(modalLink) ? Number((modalLink as { monthly_hours_quota?: number } | undefined)?.monthly_hours_quota) || null : null
                        if (!isConsultoria || !quota) return null
                        const mPrefix = pontoForm.visit_date.slice(0, 7)
                        const antes = (folhaVisits || []).filter(v => v.client_id === pontoForm.client_id && v.visit_date.slice(0, 7) === mPrefix && v.id !== editingPontoId)
                          .reduce((s, v) => s + calcDurationMin((v.check_in || '').slice(0, 5), (v.check_out || '').slice(0, 5)) / 60, 0)
                        const total = antes + calcDurationMin(pontoForm.check_in, pontoForm.check_out) / 60
                        return (
                          <p className={`text-[13px] ${total > quota + 1 ? 'text-amber-700' : 'text-ink-500'}`}>
                            {fmtHoras(total * 60)} de {fmtHoras(quota * 60)} combinadas no mês{total > quota + 1 ? ' — o que passar vai para aprovação do RH' : ''}
                          </p>
                        )
                      })()}
                      <JornadaAviso vinculo={modalLink} entrada={pontoForm.check_in} saida={pontoForm.check_out} />
                    </div>
                  )}
                </div>
              )}

              {/* Escala sem dias conhecidos: ela marca o dia extra */}
              {modalLink && trabalho && !dayIsOff && noFixedSchedule && (
                <label className="flex items-center justify-between gap-3 rounded-lg bg-white border border-line px-4 min-h-[52px] cursor-pointer hover:border-line-strong">
                  <span className="text-sm text-ink-900">Dia extra — fora da minha escala</span>
                  <input type="checkbox" className="w-5 h-5 rounded accent-primary-700 shrink-0" checked={pontoForm.is_extra} onChange={e => setPontoForm(p => ({ ...p, is_extra: e.target.checked }))} />
                </label>
              )}

              {/* Relatório */}
              {modalLink && pedeRelatorio && (
                <div className="space-y-1.5">
                  <Anexo rotulo={isConsultoria ? 'Relatório da visita' : 'Relatório do dia'}
                    dica={existente?.report_url ? 'Já anexado' : 'Obrigatório · pode anexar depois'}
                    alerta={!existente?.report_url && !reportFile && !reportSistema}
                    arquivo={reportFile} escolhido={reportSistema ? reportSistema.titulo : null}
                    onEscolher={() => reportRef.current?.click()} onRemover={() => { setReportFile(null); setReportSistema(null); setEscolhendoRelatorio(false) }}
                    onSistema={(relatoriosProntos || []).some(r => r.client_id === pontoForm.client_id) ? () => setEscolhendoRelatorio(v => !v) : undefined} />
                  {/* Relatórios feitos no sistema para este cliente (o do mesmo dia primeiro) */}
                  {escolhendoRelatorio && !reportFile && !reportSistema && (
                    <div className="rounded-lg border border-line bg-white divide-y divide-line-soft overflow-hidden">
                      {(relatoriosProntos || []).filter(r => r.client_id === pontoForm.client_id)
                        .sort((a, b) => Number(b.data === pontoForm.visit_date) - Number(a.data === pontoForm.visit_date) || b.data.localeCompare(a.data))
                        .slice(0, 8).map(r => (
                          <button key={r.id} type="button" className="w-full text-left px-3.5 min-h-[48px] hover:bg-ink-50 active:bg-ink-50 flex items-center gap-2.5"
                            onClick={() => { setReportSistema({ pdf: r.pdf_url!, titulo: r.titulo || `Visita do dia ${formatDate(r.data)}` }); setEscolhendoRelatorio(false) }}>
                            <FileText size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
                            <span className="flex-1 min-w-0 text-sm text-ink-900 truncate">{r.titulo || `Visita do dia ${formatDate(r.data)}`}</span>
                            {r.data === pontoForm.visit_date && <Pill tom="today" className="!text-[12px] shrink-0">mesmo dia</Pill>}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {/* Observação: só abre quando ela quer */}
              {modalLink && (mostrarObs || pontoForm.observations ? (
                <div>
                  <label className="label" htmlFor="ponto-obs">Observação</label>
                  <textarea id="ponto-obs" className="input resize-none" rows={2} autoFocus={mostrarObs && !pontoForm.observations}
                    placeholder="Ex.: saí mais cedo, cliente pediu reunião…"
                    value={pontoForm.observations} onChange={e => setPontoForm(p => ({ ...p, observations: e.target.value }))} />
                </div>
              ) : (
                <button type="button" onClick={() => setMostrarObs(true)} className="link-action inline-flex items-center gap-1 h-10 -my-1.5 no-underline">
                  <Plus size={15} strokeWidth={2} /> Adicionar observação
                </button>
              ))}

              {/* Folga (Fixo mensal): o cliente ou o gestor dispensou. Sem falar em feriado: cada contrato decide */}
              {modalLink && trabalho && !editingPontoId && !isConsultoria && recebeMensal(modalLink) && !folgaDaEscala && (
                <button type="button" className="block h-10 -my-1.5 text-sm text-ink-500 underline underline-offset-2 hover:text-ink-900"
                  onClick={() => setPontoForm(p => ({ ...p, day_type: 'feriado', is_extra: false, is_swap: false, swapped_from: '', unavailability_reason: '' }))}>
                  Não trabalhei, foi folga
                </button>
              )}

              {/* Entradas de arquivo (escondidas) */}
              <input ref={reportRef} type="file" accept="image/*,application/pdf,.pdf,.doc,.docx" className="hidden" onChange={e => setReportFile(e.target.files?.[0] || null)} />
              <input ref={atestadoRef} type="file" accept="image/*,application/pdf,.pdf" className="hidden" onChange={e => setAtestadoFile(e.target.files?.[0] || null)} />
            </div>

            {/* Rodapé fixo: o que vai ser salvo e o botão */}
            <div className="border-t border-line bg-white px-5 pt-3" style={{ paddingBottom: 'max(0.875rem, env(safe-area-inset-bottom))' }}>
              <p className={`text-[13px] text-center mb-2.5 truncate tnum ${falta ? 'text-ink-500' : 'text-ink-900 font-medium'}`}>{falta || resumo}</p>
              <button type="button" className="btn-primary w-full h-12 text-base"
                onClick={() => registrarPonto.mutate()}
                disabled={registrarPonto.isPending || !!falta}>
                {rotuloSalvar}
              </button>
            </div>
          </div>
        </div>
        )
      })()}
    </div>
  )
}

// ── Peças visuais do portal ────────────────────────────────────────────────

// Etiqueta de escolha (dia, cliente, unidade, motivo)
function Chip({ ativo, pequeno, onClick, children }: { ativo?: boolean; pequeno?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={ativo}
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium transition-colors ${pequeno ? 'h-10 px-3.5 text-[13px]' : 'h-11 px-4 text-sm'} ${ativo
        ? 'border-primary-700 bg-primary-700 text-white'
        : 'border-line bg-white text-ink-700 hover:border-line-strong active:bg-ink-50'}`}>
      {children}
    </button>
  )
}

// Linha com pontilhado até o valor (o cartão de ponto: rótulo ......... valor)
function Linha({ rotulo, valor, late, semBorda }: { rotulo: string; valor: React.ReactNode; late?: boolean; semBorda?: boolean }) {
  return (
    <div className={`leader ${semBorda ? 'border-0 py-0' : ''}`}>
      <span className="text-ink-500">{rotulo}</span><i />
      <b className={late ? 'text-red-600' : 'text-ink-900'}>{valor}</b>
    </div>
  )
}

// Barrinha de progresso (realizado × combinado)
function Barra({ pct }: { pct: number }) {
  return (
    <div className="h-1.5 bg-ink-100 rounded-full overflow-hidden mt-2" aria-hidden="true">
      <div className="h-full bg-primary-600 rounded-full" style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

// Unidade do vínculo (com o valor da visita quando tem)
function Unidade({ nome, valor }: { nome: string; valor?: string }) {
  return (
    <span className="inline-flex items-center text-[12.5px] text-ink-700 bg-ink-50 border border-line px-2.5 py-1 rounded-md">
      {nome}{valor && <span className="text-ink-900 font-semibold tnum">&nbsp;· {valor}</span>}
    </span>
  )
}

// Campo de escolha com busca: toca, abre a lista em tela cheia, digita para
// filtrar (sem ligar para acento/maiúscula) e toca no item.
function CampoBusca({ titulo, vazio, valor, itens, onEscolher }: {
  titulo: string; vazio: string; valor: string
  itens: { id: string; nome: string; detalhe?: string }[]; onEscolher: (id: string) => void
}) {
  const [aberto, setAberto] = useState(false)
  const [busca, setBusca] = useState('')
  const norm = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const atual = itens.find(i => i.id === valor)
  const filtrados = busca ? itens.filter(i => norm(i.nome).includes(norm(busca))) : itens
  const fechar = () => { setAberto(false); setBusca('') }
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}
        className="w-full flex items-center justify-between gap-2 rounded-lg border border-line bg-white px-4 h-12 text-left hover:border-line-strong active:bg-ink-50">
        <span className={`truncate text-[15px] ${atual ? 'text-ink-900 font-medium' : 'text-ink-500'}`}>
          {atual ? atual.nome : vazio}{atual?.detalhe && <span className="text-ink-500 font-normal tnum"> · {atual.detalhe}</span>}
        </span>
        <ChevronDown size={18} strokeWidth={1.75} className="text-ink-400 shrink-0" />
      </button>
      {aberto && createPortal(
        <div className="fixed inset-0 z-[60] bg-ground flex flex-col animate-fade-in">
          <div className="flex items-center gap-1 px-2 pb-2 bg-white border-b border-line" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
            <button type="button" onClick={fechar} aria-label="Voltar" className="btn-icon w-11 h-11"><ChevronLeft size={22} strokeWidth={1.75} /></button>
            <p className="section-title">{titulo}</p>
          </div>
          <div className="px-4 py-3">
            <input autoFocus className="input h-12 !text-[16px]" placeholder="Buscar pelo nome…" aria-label={`Buscar ${titulo.toLowerCase()}`} value={busca} onChange={e => setBusca(e.target.value)} />
          </div>
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
            {filtrados.length === 0 && <p className="text-sm text-ink-500 px-1 py-4">Nada encontrado com “{busca}”.</p>}
            {filtrados.length > 0 && (
              <div className="card divide-y divide-line-soft overflow-hidden">
                {filtrados.map(i => (
                  <button key={i.id} type="button" onClick={() => { onEscolher(i.id); fechar() }}
                    className={`w-full flex items-center justify-between gap-3 px-4 min-h-[52px] py-2 text-left hover:bg-ink-50 active:bg-ink-50 ${i.id === valor ? 'bg-[#EAF2ED] text-primary-800 font-semibold' : 'text-ink-900'}`}>
                    <span className="text-[15px]">{i.nome}{i.detalhe && <span className="text-ink-500 font-normal tnum"> · {i.detalhe}</span>}</span>
                    {i.id === valor && <Check size={18} strokeWidth={2} className="text-primary-700 shrink-0" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

// A nutricionista troca a própria senha (migração 069). O RH continua podendo
// trocar ou voltar para a padrão pela ficha.
function TrocarSenha({ token, onClose }: { token: string; onClose: () => void }) {
  const [atual, setAtual] = useState('')
  const [nova, setNova] = useState('')
  const [repetir, setRepetir] = useState('')
  const [ver, setVer] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const problema = nova && nova.trim().length < 6 ? 'A nova senha precisa ter pelo menos 6 caracteres'
    : repetir && nova !== repetir ? 'As duas senhas novas não estão iguais' : null
  const salvar = async () => {
    setSalvando(true)
    try {
      const { error } = await supabase.rpc('portal_trocar_senha', { p_token: token, p_atual: atual, p_nova: nova })
      if (error) {
        const naoExiste = (error as { code?: string }).code === 'PGRST202' || /could not find|does not exist/i.test(error.message)
        toast.error(naoExiste ? 'A troca de senha ainda não foi ativada. Fale com o RH.' : error.message)
        return
      }
      toast.success('Senha trocada! Use a nova senha no próximo acesso.')
      onClose()
    } finally { setSalvando(false) }
  }
  const campo = (rotulo: string, valor: string, set: (v: string) => void, auto: string) => (
    <div>
      <label className="label">{rotulo}</label>
      <input className="input !text-base py-3" type={ver ? 'text' : 'password'} autoComplete={auto} value={valor} onChange={e => set(e.target.value)} />
    </div>
  )
  return (
    <div className="modal-overlay">
      <div className="modal-box max-w-sm space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="section-title">Trocar minha senha</h3>
            <p className="text-[13px] text-ink-500 mt-0.5">Depois de trocar, só você sabe a sua senha.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="btn-icon w-11 h-11 -mr-2.5 -mt-2 shrink-0"><X size={20} strokeWidth={1.75} /></button>
        </div>
        {campo('Senha atual', atual, setAtual, 'current-password')}
        {campo('Nova senha', nova, setNova, 'new-password')}
        {campo('Repita a nova senha', repetir, setRepetir, 'new-password')}
        <button type="button" onClick={() => setVer(v => !v)} className="flex items-center gap-1.5 h-10 -my-1.5 text-sm text-ink-500 hover:text-ink-900">
          {ver ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />} {ver ? 'Esconder senhas' : 'Mostrar senhas'}
        </button>
        {problema && <p className="notice">{problema}</p>}
        <button type="button" className="btn-primary w-full h-12 text-base" onClick={salvar}
          disabled={salvando || !atual || !nova || !repetir || !!problema}>
          {salvando ? 'Salvando…' : 'Trocar senha'}
        </button>
      </div>
    </div>
  )
}

// Linha de anexo (relatório / atestado)
function Anexo({ rotulo, dica, alerta, arquivo, escolhido, onEscolher, onRemover, onSistema }: {
  rotulo: string; dica: string; alerta?: boolean; arquivo: File | null; escolhido?: string | null
  onEscolher: () => void; onRemover: () => void; onSistema?: () => void
}) {
  const pronto = !!arquivo || !!escolhido
  return (
    <div className={`flex items-center gap-3 rounded-lg bg-white border px-3.5 py-3 ${alerta && !pronto ? 'border-amber-200' : 'border-line'}`}>
      {pronto
        ? <Check size={18} strokeWidth={2} className="shrink-0 text-primary-700" />
        : <Paperclip size={18} strokeWidth={1.75} className="shrink-0 text-ink-400" />}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink-900">{rotulo}</p>
        <p className={`text-[12.5px] truncate ${pronto ? 'text-primary-700' : alerta ? 'text-amber-700' : 'text-ink-500'}`}>{arquivo ? arquivo.name : escolhido ? `Do sistema: ${escolhido}` : dica}</p>
      </div>
      {pronto
        ? <button type="button" onClick={onRemover} className="btn-ghost btn-sm h-10 shrink-0">Remover</button>
        : <div className="flex flex-col items-end gap-0.5 shrink-0">
            <button type="button" onClick={onEscolher} className="btn-secondary btn-sm">Anexar</button>
            {onSistema && <button type="button" onClick={onSistema} className="text-[12px] text-ink-500 underline underline-offset-2 h-7 px-1 hover:text-ink-900">do sistema</button>}
          </div>}
    </div>
  )
}

function saudacao() {
  const h = new Date().getHours()
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'
}

// Minutos → "4h30", "2h", "0h" (antes aparecia "2.5h" e "4h30min")
function fmtHoras(mins: number) {
  const m = Math.round(mins)
  const h = Math.floor(m / 60), r = m % 60
  return r ? `${h}h${String(r).padStart(2, '0')}` : `${h}h`
}

// Algum dia deste mês cabe no contrato de algum vínculo visível?
function mesTemDiaNoContrato(links: { start_date?: string; contract_end_date?: string }[], mes: string) {
  const [y, m] = mes.split('-').map(Number)
  if (!y || !m) return true
  const ultimo = new Date(y, m, 0).getDate()
  for (let d = 1; d <= ultimo; d++) {
    const ds = `${mes}-${String(d).padStart(2, '0')}`
    for (const l of links) {
      const ini = l.start_date ? String(l.start_date).slice(0, 10) : ''
      const fim = l.contract_end_date ? String(l.contract_end_date).slice(0, 10) : ''
      if (ini && ds < ini) continue
      if (fim && ds > fim) continue
      return true
    }
  }
  return false
}

// Troca de mês com setas. O <input type="month"> do iPhone empurrava o título
// e saía da tela.
function MesSeletor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const d = new Date(value + '-15')
  const mover = (n: number) => onChange(format(new Date(d.getFullYear(), d.getMonth() + n, 15), 'yyyy-MM'))
  return (
    <div className="flex items-center w-full min-w-0 h-11 bg-white border border-line rounded-lg">
      <button type="button" className="w-11 h-full flex items-center justify-center text-ink-500 hover:bg-ink-50 hover:text-ink-900 active:bg-ink-50 rounded-l-lg" aria-label="Mês anterior" onClick={() => mover(-1)}><ChevronLeft size={18} strokeWidth={1.75} /></button>
      <span className="flex-1 text-center text-[15px] font-semibold text-ink-900 first-letter:uppercase truncate">
        {d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
      </span>
      <button type="button" className="w-11 h-full flex items-center justify-center text-ink-500 hover:bg-ink-50 hover:text-ink-900 active:bg-ink-50 rounded-r-lg" aria-label="Próximo mês" onClick={() => mover(1)}><ChevronRight size={18} strokeWidth={1.75} /></button>
    </div>
  )
}
