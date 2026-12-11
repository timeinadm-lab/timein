import { useState, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight, X, FileText, Clock, Plus, Cake, Repeat } from 'lucide-react'
import { supabase, fetchAll } from '../../lib/supabase'
import { formatDate, formatLocalTime, hojeISO } from '../../lib/utils'
import toast from 'react-hot-toast'

import { format, startOfMonth, endOfMonth, getDaysInMonth, getDay, addMonths, subMonths } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { SignedLink } from '../../components/ui/SignedFile'
import { aniversariantesDoMes } from '../../lib/aniversario'
import { ROTULO_TIPO_VISITA, tipoDaVisita, ehPaga, minutosDaVisita } from '../../lib/equipe'
import { PageHeader, Pill } from '../../components/ui/kit'

type EventKind = 'realizada' | 'planejada' | 'alterada' | 'ausencia' | 'troca' | 'supervisao' | 'equipe' | 'auditoria' | 'reuniao' | 'compromisso' | 'aniversario'
type Ev = {
  kind: EventKind
  date: string
  employee: string
  client?: string
  unit?: string
  time?: string | null
  hours?: number | null
  note?: string | null
  reportUrl?: string | null
  employeeId?: string
  // Compromisso/visita de alguém da equipe de RH (interviews com responsável
  // ou participantes). Serve pro filtro "Só do RH": sem ele o calendário
  // afoga em ponto de 12x36 lançado todo dia.
  isRh?: boolean
  // Visita da agenda trocada pela pessoa no portal (cliente/unidade ou dia)
  agendaId?: string
  trocaNaoVista?: boolean
  // Situação crua do registro (supervisão, auditoria, reunião): só decide a cor
  // do ponto no dia (repaginação 12/2026)
  status?: string | null
}

const KIND_META: Record<EventKind, { label: string }> = {
  realizada:    { label: 'Visita realizada' },
  planejada:    { label: 'Visita planejada' },
  // Visita trocada no portal: a linha do dia diz "trocou" em negrito
  alterada:     { label: 'Visita trocada' },
  ausencia:     { label: 'Ausência' },
  // Troca de dia NÃO é falta: a pessoa folga num dia e trabalha em outro
  troca:        { label: 'Troca / feriado' },
  supervisao:   { label: 'Supervisão' },
  // Visita, supervisão ou vistoria que alguém do administrativo registrou em
  // "Meu trabalho" (migração 076/099). Cada um vê as suas; a contabilidade, todas.
  equipe:       { label: 'Visita da equipe' },
  // Auditoria GR agendada (105): lida direto da ficha, então muda junto com ela.
  // Não é visita da agenda: não entra em pagamento nem em cobrança de registro.
  auditoria:    { label: 'Auditoria GR' },
  reuniao:      { label: 'Reunião' },
  // Compromisso NAO e reuniao: e qualquer coisa que a equipe precisa saber que
  // vai acontecer (viagem, consulta medica, visita a um cliente sem ser vistoria).
  // Nao exige cliente.
  compromisso:  { label: 'Compromisso' },
  // Aniversário de colaborador ativo: bolo no canto do dia
  aniversario:  { label: 'Aniversário' },
}

// Repaginação 12/2026 (pedido do Gabriel: "reduzir cores"): o ponto ao lado do
// nome diz a SITUAÇÃO, como no calendário da Supervisão — âmbar agendada, verde
// feita, vermelho ausência/não realizada, cinza troca/feriado/cancelada. O tipo
// (visita, reunião, supervisão…) já está escrito na linha. Antes eram 6 cores
// por tipo, e três delas viravam o mesmo azul.
type Sit = 'nao' | 'agendada' | 'feita' | 'neutra'
const SIT_META: Record<Sit, { dot: string; legenda: string }> = {
  nao:      { dot: 'dot-late',      legenda: 'ausência ou não realizada' },
  agendada: { dot: 'dot-attention', legenda: 'agendada' },
  feita:    { dot: 'dot-done',      legenda: 'feita' },
  neutra:   { dot: 'dot-muted',     legenda: 'troca de dia, feriado ou cancelada' },
}
// Ordem de importância: no grupo e no celular aparece primeiro o que pede atenção
const ORDEM_SIT: Sit[] = ['nao', 'agendada', 'feita', 'neutra']
const situacao = (e: Ev, hoje: string): Sit => {
  switch (e.kind) {
    case 'realizada': return 'feita'
    case 'planejada': case 'alterada': return 'agendada'
    case 'ausencia': return 'nao'
    case 'troca': return 'neutra'
    case 'equipe': return e.date > hoje ? 'agendada' : 'feita'
    // Igual à tela da Supervisão: agendada cujo dia passou sem check-in é vermelho
    case 'supervisao': return e.status === 'realizada' ? 'feita' : e.status === 'agendada' ? (e.date < hoje ? 'nao' : 'agendada') : 'nao'
    case 'auditoria': return e.status === 'realizada' ? 'feita' : e.status === 'Agendada' ? 'agendada' : 'neutra'
    case 'reuniao': case 'compromisso':
      return e.status === 'Realizada' ? 'feita' : e.status === 'Falta' ? 'nao' : e.status === 'Cancelada' ? 'neutra' : 'agendada'
    default: return 'neutra'
  }
}
const piorSit = (lista: Sit[]): Sit => ORDEM_SIT.find(x => lista.includes(x)) || 'neutra'

// Calendário legível (19/11/2026, pedido do Gabriel: "tem que ser mais apresentável",
// "visualmente fácil de entender"). Antes cada dia era bolinhas + "3 itens" e a
// legenda tinha 11 cores. Agora o dia diz em palavras o que tem, e os 11 tipos
// ficam em 5 famílias — que são também o filtro.
const GRUPOS: { id: string; label: string; kinds: EventKind[] }[] = [
  { id: 'visitas', label: 'Visitas', kinds: ['realizada', 'planejada', 'alterada'] },
  { id: 'faltas', label: 'Ausências e trocas', kinds: ['ausencia', 'troca'] },
  { id: 'equipe', label: 'Supervisão e auditoria', kinds: ['supervisao', 'equipe', 'auditoria'] },
  { id: 'reunioes', label: 'Reuniões e compromissos', kinds: ['reuniao', 'compromisso'] },
  { id: 'aniversarios', label: 'Aniversários', kinds: ['aniversario'] },
]
// Como cada tipo é escrito no dia: [um, vários]
const NO_DIA: Record<EventKind, [string, string]> = {
  realizada: ['visita feita', 'visitas feitas'], planejada: ['visita planejada', 'visitas planejadas'], alterada: ['visita trocada', 'visitas trocadas'],
  ausencia: ['ausência', 'ausências'], troca: ['troca de dia', 'trocas de dia'], supervisao: ['supervisão', 'supervisões'],
  equipe: ['visita da equipe', 'visitas da equipe'], auditoria: ['auditoria', 'auditorias'], reuniao: ['reunião', 'reuniões'],
  compromisso: ['compromisso', 'compromissos'], aniversario: ['aniversário', 'aniversários'],
}
// O que pede atenção aparece primeiro dentro do dia
const ORDEM_NO_DIA: EventKind[] = ['ausencia', 'alterada', 'troca', 'reuniao', 'compromisso', 'auditoria', 'supervisao', 'equipe', 'planejada', 'realizada']
// Nome vazio (pessoa apagada, registro antigo) não pode derrubar o calendário
const primeiroNome = (n?: string | null) => String(n || '—').split(',')[0].trim().split(' ')[0] || '—'

const EMPTY_ADD = {
  employee_id: '', client_id: '', unit_id: '',
  time: '', hours: '', notes: '', title: '', reason: '', assignee: '',
  manualKind: 'planejada' as 'planejada' | 'ausencia' | 'reuniao' | 'compromisso',
  // Reunião: mesmos campos da tela de Reuniões — várias pessoas, link e duração.
  // Antes o calendário só marcava UMA pessoa e não guardava link nenhum.
  participants: [] as string[],
  link: '',
  duration: '60',
  modality: 'Online' as 'Online' | 'Presencial' | 'Telefone',
}

export default function CalendarPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [cursor, setCursor] = useState(new Date())
  const [dayOpen, setDayOpen] = useState<string | null>(null)
  const [fEmployee, setFEmployee] = useState('')
  const [fClient, setFClient] = useState('')
  // "Só do RH": esconde ponto e agenda dos colaboradores de campo, deixando
  // só reuniões e visitas da equipe. Com 12x36 lançando todo dia, o calendário
  // cheio não dá pra ler.
  const [fSoRh, setFSoRh] = useState(false)
  // Tipos escondidos pela legenda (tocar num tipo esconde/mostra)
  const [ocultos, setOcultos] = useState<Set<EventKind>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  const [addForm, setAddForm] = useState(EMPTY_ADD)

  const monthKey = format(cursor, 'yyyy-MM')
  const mStart = format(startOfMonth(cursor), 'yyyy-MM-dd')
  const mEnd = format(endOfMonth(cursor), 'yyyy-MM-dd')

  // Visitas realizadas
  const { data: visits } = useQuery({
    queryKey: ['cal-visits', monthKey],
    queryFn: async () => {
      // Paginado: o Supabase corta em 1000 linhas sem avisar (um mês de registros de todos passa disso)
      return fetchAll(() => supabase.from('nutritionist_visits')
        .select('id, visit_date, check_in, check_out, break_start, break_end, unit_name, observations, report_url, is_unavailable, is_holiday, employee_id, client_id, employee:employees(full_name), client:clients(name)')
        .gte('visit_date', mStart).lte('visit_date', mEnd)
        .order('id'))
    },
  })

  // Visitas planejadas (agenda)
  const { data: agenda } = useQuery({
    queryKey: ['cal-agenda', monthKey],
    queryFn: async () => {
      // Paginado: o Supabase corta em 1000 linhas sem avisar (um mês de registros de todos passa disso)
      return fetchAll(() => supabase.from('nutritionist_agenda')
        .select('*, employee:employees(full_name), client:clients!client_id(name), unit:client_units(name)')
        .gte('planned_date', mStart).lte('planned_date', mEnd)
        .order('id'))
    },
  })

  // Ausências avisadas pelo portal (médico, pessoal...)
  const { data: notices } = useQuery({
    queryKey: ['cal-notices', monthKey],
    queryFn: async () => {
      const { data, error } = await supabase.from('schedule_notices')
        .select('id, notice_date, swap_work_date, type, reason, employee_id, client_id, employee:employees(full_name), client:clients(name)')
        .or(`and(notice_date.gte.${mStart},notice_date.lte.${mEnd}),and(swap_work_date.gte.${mStart},swap_work_date.lte.${mEnd})`)
      if (error) { console.warn('schedule_notices:', error.message); return [] }
      return data || []
    },
  })

  // Supervisões da equipe (agenda interna — migração 059)
  const { data: supervisoes } = useQuery({
    queryKey: ['cal-supervisoes', monthKey],
    queryFn: async () => {
      const { data, error } = await supabase.from('supervision_visits')
        .select('*').gte('visit_date', mStart).lte('visit_date', mEnd)
      if (error) { console.warn('supervision_visits:', error.message); return [] }
      return data || []
    },
  })

  // Visitas, supervisões e vistorias registradas em "Meu trabalho" (equipe_visitas)
  const { data: visitasEquipe } = useQuery({
    queryKey: ['cal-equipe-visitas', monthKey],
    queryFn: async () => {
      const { data, error } = await supabase.from('equipe_visitas')
        .select('*').gte('data', mStart).lte('data', mEnd)
      if (error) { console.warn('equipe_visitas:', error.message); return [] }
      return data || []
    },
  })

  // Auditorias GR agendadas no mês (direto da ficha da Auditoria GR)
  const { data: auditoriasGR } = useQuery({
    queryKey: ['cal-auditorias-gr', monthKey],
    queryFn: async () => {
      const { data, error } = await supabase.from('auditorias_fornecedores')
        .select('*').gte('agendada_para', mStart).lte('agendada_para', mEnd)
      if (error) { console.warn('auditorias_fornecedores:', error.message); return [] }
      return data || []
    },
  })

  // Períodos dos vínculos: visita marcada depois do fim do contrato (ou antes do
  // início) não entra no calendário — o portal também não mostra
  const { data: periodosVinculo } = useQuery({
    queryKey: ['cal-periodos-vinculo'],
    queryFn: async () => {
      // Paginado: com consultores em todos os clientes, os vínculos passam de 1000 com o tempo
      return fetchAll<{ employee_id: string; client_id: string; start_date: string | null; contract_end_date: string | null }>(() =>
        supabase.from('employee_client_links').select('employee_id, client_id, start_date, contract_end_date').order('id'))
    },
  })
  const vinculoNoDia = (empId?: string | null, cliId?: string | null, dia?: string) => !periodosVinculo || !empId || !cliId || !dia
    || periodosVinculo.some(l => l.employee_id === empId && l.client_id === cliId
      && (!l.start_date || dia >= l.start_date) && (!l.contract_end_date || dia <= l.contract_end_date))

  // Compromissos da Agenda do RH (reuniões, férias...)
  const { data: appointments } = useQuery({
    queryKey: ['cal-appointments', monthKey],
    queryFn: async () => {
      // Inclui o que começou antes mas tem "Até" dentro do mês (reunião diária,
      // férias): antes só aparecia no primeiro dia.
      const cols = 'id, title, scheduled_at, end_date, modality, status, category, recruiter_id, participant_ids, employee:employees(full_name), candidate:candidates(full_name), vacancy:vacancies(title), recruiter:user_profiles(full_name), client:clients(name)'
      const buscar = (c: string) => supabase.from('interviews').select(c)
        .lte('scheduled_at', mEnd + 'T23:59:59')
        .or(`scheduled_at.gte.${mStart},end_date.gte.${mStart}`)
      let { data, error } = await buscar(cols + ', employee_ids')
      if (error && /employee_ids/i.test(error.message)) ({ data, error } = await buscar(cols))  // sem a migração 066
      if (error) { console.warn('interviews:', error.message); return [] }
      return (data || []) as unknown as {
        id: string; title: string | null; scheduled_at: string; end_date?: string | null; modality?: string; status?: string; category?: string
        recruiter_id?: string | null; participant_ids?: string[]; employee_ids?: string[]
        employee?: { full_name: string } | null; candidate?: { full_name: string } | null; vacancy?: { title: string } | null
        recruiter?: { full_name: string } | null; client?: { name: string } | null
      }[]
    },
  })

  // Compromissos sem data. Não pertencem a nenhum dia da grade, então ficam
  // numa faixa própria abaixo dela — senão sumiriam do calendário por completo.
  const { data: semData } = useQuery({
    queryKey: ['cal-sem-data'],
    queryFn: async () => {
      const { data, error } = await supabase.from('interviews')
        .select('id, title, category, target_month, client:clients(name)')
        .is('scheduled_at', null).eq('status', 'Agendada')
        .order('target_month', { ascending: true })
      if (error) { console.warn('sem data:', error.message); return [] }
      return data || []
    },
  })

  const [definindo, setDefinindo] = useState<Record<string, string>>({})
  const definirData = useMutation({
    mutationFn: async ({ id, quando }: { id: string; quando: string }) => {
      const { error } = await supabase.from('interviews').update({ scheduled_at: quando }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Data definida! Já aparece no calendário.')
      qc.invalidateQueries({ queryKey: ['cal-sem-data'] })
      invalidateAll()
      setDefinindo({})
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── Dados de apoio pra adicionar no dia ──
  // Vínculos por vaga — pra saber quais nutricionistas estão naquela vaga
  const { data: vagaLinks } = useQuery({
    queryKey: ['cal-vaga-links'],
    queryFn: async () => {
      // TODOS os vínculos, não só os que vieram de vaga — quem foi vinculado
      // direto pela ficha do colaborador não tem vacancy_id e sumia daqui.
      const { data, error } = await supabase.from('employee_client_links')
        .select('id, employee_id, vacancy_id, client_id, contract_end_date, weekly_hours_quota, employee:employees(id, full_name)')
      if (error) throw error
      return data || []
    },
    enabled: addOpen,
  })

  const { data: allClients } = useQuery({
    queryKey: ['cal-clients'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, name').order('name')
      if (error) throw error
      return data || []
    },
    enabled: addOpen,
  })

  const { data: allEmployees } = useQuery({
    queryKey: ['cal-employees'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, full_name').neq('status', 'Inativo').order('full_name')
      if (error) throw error
      return data || []
    },
    enabled: addOpen,
  })

  // Aniversariantes: colaboradores ativos com data de nascimento
  const { data: comNascimento } = useQuery({
    queryKey: ['cal-aniversarios'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, full_name, birth_date').neq('status', 'Inativo').not('birth_date', 'is', null)
      if (error) throw error
      return (data || []) as { id: string; full_name: string; birth_date: string | null }[]
    },
    staleTime: 10 * 60_000,
  })

  // Equipe do RH (usuários do sistema) — pra atribuir compromisso a alguém do RH
  const { data: rhUsers } = useQuery({
    queryKey: ['cal-rh-users'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id, full_name').order('full_name')
      if (error) throw error
      return data || []
    },
    enabled: addOpen,
  })

  // Unidades do cliente escolhido
  const targetClientId = addForm.client_id
  const { data: unitOpts } = useQuery({
    queryKey: ['cal-units', targetClientId],
    queryFn: async () => {
      const { data, error } = await supabase.from('client_units').select('id, name').eq('client_id', targetClientId).order('name')
      if (error) throw error
      return data || []
    },
    enabled: addOpen && !!targetClientId,
  })

  // Trocas feitas no portal e ainda não vistas, de qualquer mês. Sem esta lista
  // a troca para outro mês ficava escondida até alguém navegar até lá.
  const { data: trocasPendentes = [] } = useQuery({
    queryKey: ['cal-trocas-pendentes'],
    queryFn: async () => {
      const { data, error } = await supabase.from('nutritionist_agenda')
        .select('id, planned_date, original_date, client_changed_at, change_reason, employee:employees(full_name), client:clients!client_id(name), original_client:clients!original_client_id(name)')
        .eq('changed_by_portal', true).is('change_seen_at', null)
        .order('rescheduled_at', { ascending: false, nullsFirst: false })
      if (error) throw error
      return (data || []) as unknown as {
        id: string; planned_date: string; original_date: string | null; client_changed_at: string | null; change_reason: string | null
        employee?: { full_name: string } | null; client?: { name: string } | null; original_client?: { name: string } | null
      }[]
    },
  })

  const marcarTrocaVista = async (agendaId: string) => {
    const { error } = await supabase.from('nutritionist_agenda').update({ change_seen_at: new Date().toISOString() }).eq('id', agendaId)
    if (error) { toast.error(error.message); return }
    toast.success('Troca marcada como vista')
    invalidateAll()
    qc.invalidateQueries({ queryKey: ['cal-trocas-pendentes'] })
    qc.invalidateQueries({ queryKey: ['avisos-sino'] })
    qc.invalidateQueries({ queryKey: ['dashboard-fora-do-combinado'] })
  }

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['cal-visits', monthKey] })
    qc.invalidateQueries({ queryKey: ['cal-agenda', monthKey] })
    qc.invalidateQueries({ queryKey: ['cal-notices', monthKey] })
    qc.invalidateQueries({ queryKey: ['cal-appointments', monthKey] })
  }

  const closeAdd = () => { setAddOpen(false); setAddForm(EMPTY_ADD) }

  // Manual: visita planejada, ausência avisada ou compromisso
  const addManual = useMutation({
    mutationFn: async () => {
      if (!dayOpen) throw new Error('Dia inválido')
      const k = addForm.manualKind

      // ── Reunião e Compromisso: mesma estrutura da tela de Reuniões, pra não
      // existirem dois formatos do mesmo evento. A diferença é a categoria:
      // Reunião é encontro com pauta; Compromisso é "fulano vai estar em tal
      // lugar" (viagem, consulta, visita) — e não precisa de cliente. ──
      if (k === 'reuniao' || k === 'compromisso') {
        const ehReuniao = k === 'reuniao'
        if (!addForm.title.trim()) throw new Error(ehReuniao ? 'Escreva o título da reunião' : 'Escreva o que é o compromisso')

        // Reunião: várias pessoas do RH. Compromisso: uma pessoa, que pode ser
        // do RH (vai pras Reuniões dela) ou colaborador (fica na ficha dele).
        let quem: Record<string, unknown> = {}
        if (ehReuniao) {
          if (!addForm.participants.length) throw new Error('Escolha ao menos um participante')
          quem = { recruiter_id: addForm.participants[0], participant_ids: addForm.participants }
        } else {
          const [tipo, pid] = (addForm.assignee || '').split(':')
          if (!pid) throw new Error('Escolha de quem é o compromisso')
          quem = tipo === 'rh'
            ? { recruiter_id: pid, participant_ids: [pid] }
            : { employee_id: pid }
        }

        const { error } = await supabase.from('interviews').insert({
          title: addForm.title.trim(),
          category: ehReuniao ? 'Reunião' : 'Compromisso',
          ...quem,
          client_id: addForm.client_id || null,
          scheduled_at: `${dayOpen}T${addForm.time || '09:00'}:00`,
          // Compromisso não tem modalidade nem duração: é só "onde a pessoa vai
          // estar". Os valores abaixo são só o que a tabela exige.
          duration_min: ehReuniao ? (Number(addForm.duration) || 60) : 60,
          modality: ehReuniao ? addForm.modality : 'Presencial',
          link_or_address: ehReuniao ? (addForm.link.trim() || null) : null,
          status: 'Agendada',
          notes: addForm.notes || null,
        })
        if (error) throw error
        return
      }

      // "Para quem?" vem como 'emp:<id>' (colaborador) ou 'rh:<id>' (equipe RH).
      const [who, whoId] = (addForm.assignee || '').split(':')

      // ── Equipe RH: NUNCA entra na folha. Vira item da Agenda pessoal da
      // pessoa (interviews.recruiter_id) — só calendário + agenda dela. ──
      if (who === 'rh') {
        if (!whoId) throw new Error('Escolha a pessoa do RH')
        const clientName = (allClients || []).find(c => c.id === addForm.client_id)?.name
        let title = addForm.title.trim()
        if (!title) {
          if (k === 'planejada') title = clientName ? `Visita — ${clientName}` : 'Visita'
          else if (k === 'ausencia') title = addForm.reason.trim() ? `Ausência — ${addForm.reason.trim()}` : 'Ausência'
          else title = 'Reunião'
        }
        const { error } = await supabase.from('interviews').insert({
          title,
          recruiter_id: whoId,
          scheduled_at: `${dayOpen}T${addForm.time || '09:00'}:00`,
          duration_min: 60,
          modality: 'Presencial',
          status: 'Agendada',
          notes: addForm.notes || null,
        })
        if (error) throw error
        return
      }

      // ── Colaborador (ou ninguém): comportamento por tipo ──
      const empId = who === 'emp' ? whoId : ''
      if (k === 'planejada') {
        if (!addForm.client_id) throw new Error('Escolha o cliente')
        if (!empId) throw new Error('Escolha o colaborador')
        // Mesma regra da aba Vincular: sem vínculo, a visita não vira pagamento
        // Vínculo encerrado antes do dia: não se marca visita depois do fim
        const doCliente = (vagaLinks || []).filter(l => l.employee_id === empId && l.client_id === addForm.client_id)
        if (doCliente.length && !doCliente.some(l => !l.contract_end_date || dayOpen <= l.contract_end_date)) {
          const fim = doCliente.map(l => l.contract_end_date as string).sort().pop()!
          throw new Error(`O vínculo desta pessoa com este cliente terminou em ${formatDate(fim)}. Não dá para marcar visita depois disso.`)
        }
        if (!doCliente.length) {
          throw new Error(
            'Esta pessoa não tem vínculo com este cliente. Sem vínculo ela trabalha e não recebe. ' +
            'Vincule primeiro em Colaboradores → Vínculos → + Vincular.'
          )
        }
        const { error } = await supabase.from('nutritionist_agenda').insert({
          employee_id: empId,
          client_id: addForm.client_id,
          unit_id: addForm.unit_id || null,
          planned_date: dayOpen,
          planned_time: addForm.time || null,
          hours_expected: addForm.hours ? Number(addForm.hours) : null,
          notes: addForm.notes || null,
          created_by_admin: true,
        })
        if (error) throw error
      } else if (k === 'ausencia') {
        if (!empId) throw new Error('Escolha o colaborador')
        if (!addForm.reason.trim()) throw new Error('Escreva o motivo (ex: médico)')
        // Sem cliente escolhido, usa o primeiro vínculo da pessoa (a tabela espera um cliente)
        let clientId = addForm.client_id
        if (!clientId) {
          const { data } = await supabase.from('employee_client_links').select('client_id').eq('employee_id', empId).limit(1)
          clientId = data?.[0]?.client_id || ''
        }
        if (!clientId) throw new Error('Escolha o cliente (esta pessoa não tem vínculo)')
        const { error } = await supabase.from('schedule_notices').insert({
          employee_id: empId,
          client_id: clientId,
          type: 'falta',
          notice_date: dayOpen,
          reason: addForm.reason.trim(),
        })
        if (error) throw error
      } else {
        if (!addForm.title.trim()) throw new Error('Escreva o título do compromisso')
        const { error } = await supabase.from('interviews').insert({
          title: addForm.title.trim(),
          employee_id: empId || null,
          scheduled_at: `${dayOpen}T${addForm.time || '09:00'}:00`,
          duration_min: 60,
          modality: 'Presencial',
          status: 'Agendada',
          notes: addForm.notes || null,
        })
        if (error) throw error
      }
    },
    onSuccess: () => { toast.success('Adicionado ao calendário!'); invalidateAll(); closeAdd() },
    onError: (e: Error) => toast.error(e.message),
  })

  const durH = (a?: string | null, b?: string | null, bs?: string | null, be?: string | null) => {
    if (!a || !b) return null
    const m = (t: string) => { const [h, mm] = t.slice(0, 5).split(':').map(Number); return h * 60 + mm }
    let net = m(b) - m(a)
    if (bs && be) net -= Math.max(0, m(be) - m(bs))
    return net > 0 ? Math.round((net / 60) * 10) / 10 : null
  }

  // Junta tudo num único array de eventos
  const events = useMemo<Ev[]>(() => {
    const out: Ev[] = []
    for (const v of visits || []) {
      const emp = (v as unknown as { employee?: { full_name: string } }).employee?.full_name || '—'
      out.push({
        // Feriado registrado não é visita feita nem falta
        kind: v.is_unavailable ? 'ausencia' : v.is_holiday ? 'troca' : 'realizada',
        date: v.visit_date,
        employee: emp,
        client: (v as unknown as { client?: { name: string } }).client?.name,
        unit: v.unit_name || undefined,
        time: v.check_in ? v.check_in.slice(0, 5) : null,
        hours: durH(v.check_in, v.check_out, v.break_start, v.break_end),
        note: v.is_unavailable ? 'Falta registrada' : v.is_holiday ? 'Feriado' : v.observations,
        reportUrl: v.report_url,
        employeeId: v.employee_id,
      })
    }
    // Falta avisada pelo portal no mesmo dia (por pessoa)
    const faltaAvisada = new Set((notices || []).filter(n => n.type === 'falta').map(n => `${n.employee_id}|${n.notice_date}`))
    // Planejada vira o que de fato aconteceu: se no dia já tem registro (trabalhou
    // OU ausência) ou falta avisada, mostra só isso — antes aparecia "planejada"
    // e "ausência" juntas, parecendo duas coisas diferentes.
    for (const a of agenda || []) {
      if (!vinculoNoDia(a.employee_id, (a as { client_id?: string }).client_id, a.planned_date)) continue
      const emp = (a as { employee?: { full_name: string } }).employee?.full_name || '—'
      const aClient = (a as { client_id?: string }).client_id
      const already = (visits || []).some(v => v.visit_date === a.planned_date && v.employee_id === a.employee_id
        && (!aClient || !(v as { client_id?: string }).client_id || (v as { client_id?: string }).client_id === aClient))
        || faltaAvisada.has(`${a.employee_id}|${a.planned_date}`)
      const ag = a as { id: string; original_client_id?: string | null; original_date?: string | null; change_reason?: string | null; changed_by_portal?: boolean; change_seen_at?: string | null }
      const trocada = !!ag.original_client_id || (!!ag.original_date && ag.original_date !== a.planned_date)
      // Visita trocada aparece sempre (mesmo já feita), em ciano, com o que mudou
      if (trocada) {
        const antes = [
          ag.original_client_id ? `antes: ${(allClients || []).find(c => c.id === ag.original_client_id)?.name || 'outro cliente'}` : null,
          ag.original_date && ag.original_date !== a.planned_date ? `era ${formatDate(ag.original_date)}` : null,
        ].filter(Boolean).join(' · ')
        out.push({
          kind: 'alterada',
          date: a.planned_date,
          employee: emp,
          client: (a as { client?: { name: string } }).client?.name,
          unit: (a as { unit?: { name: string } }).unit?.name,
          time: a.planned_time ? a.planned_time.slice(0, 5) : null,
          hours: a.hours_expected ?? null,
          note: `Trocada ${ag.changed_by_portal ? 'pela pessoa no portal' : ''} — ${antes}${ag.change_reason ? ` · motivo: ${ag.change_reason}` : ''}${already ? ' · já registrada' : ''}`,
          employeeId: a.employee_id,
          agendaId: ag.id,
          trocaNaoVista: !!ag.changed_by_portal && !ag.change_seen_at,
        })
        continue
      }
      if (already) continue
      out.push({
        kind: 'planejada',
        date: a.planned_date,
        employee: emp,
        client: (a as { client?: { name: string } }).client?.name,
        unit: (a as { unit?: { name: string } }).unit?.name,
        time: a.planned_time ? a.planned_time.slice(0, 5) : null,
        hours: a.hours_expected ?? null,
        note: a.notes,
        employeeId: a.employee_id,
      })
    }
    for (const n of notices || []) {
      const nome = (n as unknown as { employee?: { full_name: string } }).employee?.full_name || '—'
      const cliente = (n as unknown as { client?: { name: string } }).client?.name
      if (n.type === 'falta') {
        // Falta avisada E registrada no ponto no mesmo dia: mostra uma vez só
        const jaNoPonto = (visits || []).some(v => v.is_unavailable && v.employee_id === n.employee_id && v.visit_date === n.notice_date)
        if (jaNoPonto) continue
        if (n.notice_date >= mStart && n.notice_date <= mEnd) {
          out.push({ kind: 'ausencia', date: n.notice_date, employee: nome, client: cliente, note: n.reason || 'Falta avisada', employeeId: n.employee_id })
        }
      } else {
        // Troca: folga num dia, trabalha em outro — os dois aparecem
        const trabalha = (n as { swap_work_date?: string }).swap_work_date
        if (n.notice_date >= mStart && n.notice_date <= mEnd) {
          out.push({ kind: 'troca', date: n.notice_date, employee: nome, client: cliente,
            note: `Folga (troca)${trabalha ? ` — trabalha em ${formatDate(trabalha)}` : ''}${n.reason ? ` · ${n.reason}` : ''}`, employeeId: n.employee_id })
        }
        if (trabalha && trabalha >= mStart && trabalha <= mEnd) {
          out.push({ kind: 'troca', date: trabalha, employee: nome, client: cliente,
            note: `Trabalha no lugar de ${formatDate(n.notice_date)}`, employeeId: n.employee_id })
        }
      }
    }
    for (const sv of supervisoes || []) {
      const st = (sv as { status?: string }).status || 'realizada'
      const resp = (rhUsers || []).find(u => u.id === (sv as { supervisor_id?: string }).supervisor_id)?.full_name || 'Sem responsável'
      out.push({
        kind: 'supervisao',
        date: (sv as { visit_date: string }).visit_date,
        employee: resp,
        client: (allClients || []).find(c => c.id === (sv as { client_id?: string }).client_id)?.name,
        unit: (sv as { unit_name?: string | null }).unit_name || undefined,
        note: `Supervisão · ${st === 'agendada' ? 'agendada' : st === 'realizada' ? 'realizada' : 'não realizada'}`,
        status: st,
        isRh: true,
      })
    }
    for (const ve of (visitasEquipe || []) as { user_id: string; client_id: string | null; unidade?: string | null; data: string; entrada?: string | null; saida?: string | null; tipo?: string | null; paga?: boolean | null; status: string; observacoes?: string | null }[]) {
      if (ve.status === 'recusada') continue
      const tipoV = tipoDaVisita(ve)
      const min = minutosDaVisita(ve.entrada, ve.saida)
      out.push({
        kind: 'equipe',
        date: ve.data,
        employee: (rhUsers || []).find(u => u.id === ve.user_id)?.full_name || 'Equipe',
        client: (allClients || []).find(c => c.id === ve.client_id)?.name,
        unit: ve.unidade || undefined,
        time: ve.entrada ? ve.entrada.slice(0, 5) : null,
        hours: min != null ? Math.round(min / 6) / 10 : null,
        note: [ROTULO_TIPO_VISITA[tipoV], ehPaga(ve) ? 'paga' : null, ve.observacoes].filter(Boolean).join(' · '),
        isRh: true,
      })
    }
    for (const a of (auditoriasGR || []) as { fornecedor: string; planta?: string | null; agendada_para: string; horario?: string | null; realizada_em?: string | null; status: string; auditor?: string | null; auditor_id?: string | null; cidade?: string | null; uf?: string | null; local_auditoria?: string | null }[]) {
      if (['Cancelada', 'Encerrada – outro prestador', 'Encerrada – auditoria vigente'].includes(a.status)) continue
      const h = (a.horario || '').match(/(\d{1,2})\s*[:h]\s*(\d{2})?/i)
      out.push({
        kind: 'auditoria',
        date: a.agendada_para,
        employee: a.auditor?.trim() || 'Auditor a definir',
        employeeId: a.auditor_id || undefined,
        client: a.fornecedor + (a.planta ? ` · ${a.planta}` : ''),
        unit: a.local_auditoria || [a.cidade, a.uf].filter(Boolean).join('/') || undefined,
        time: h ? `${h[1].padStart(2, '0')}:${h[2] || '00'}` : null,
        note: `Auditoria GR · ${a.realizada_em ? 'realizada' : a.status === 'Agendada' ? 'agendada' : a.status.toLowerCase()}`,
        status: a.realizada_em ? 'realizada' : a.status,
        isRh: true,
      })
    }
    for (const ap of appointments || []) {
      const ini = (ap.scheduled_at || '').slice(0, 10)
      const fim = ap.end_date && ap.end_date.slice(0, 10) > ini ? ap.end_date.slice(0, 10) : ini
      const nomesColab = (ap.employee_ids || [])
        .map(eid => (allEmployees || []).find(e => e.id === eid)?.full_name).filter(Boolean).join(', ')
      // Um evento por dia do período que cai neste mês
      for (let d = new Date((ini < mStart ? mStart : ini) + 'T12:00:00'); ; d.setDate(d.getDate() + 1)) {
        const dia = format(d, 'yyyy-MM-dd')
        if (dia > fim || dia > mEnd) break
      out.push({
        // Compromisso tem cor própria; o resto (Reunião, Visita, Treinamento…)
        // entra como reunião, que é a cara desses eventos no calendário.
        kind: (ap as { category?: string }).category === 'Compromisso' ? 'compromisso' : 'reuniao',
        date: dia,
        employee: nomesColab || (ap as { employee?: { full_name: string } }).employee?.full_name
          || (ap as { candidate?: { full_name: string } }).candidate?.full_name
          || (ap as { recruiter?: { full_name: string } }).recruiter?.full_name || '—',
        client: (ap as { client?: { name: string } }).client?.name,
        time: formatLocalTime(ap.scheduled_at),
        note: [(ap as { category?: string }).category, ap.title || (ap as { vacancy?: { title: string } }).vacancy?.title].filter(Boolean).join(' · '),
        status: ap.status,
        // Tem responsável ou participantes do RH = é da equipe, não do campo.
        // Compromisso é sempre da equipe: existe só pro RH saber onde a pessoa
        // vai estar, mesmo quando é o compromisso de um colaborador.
        isRh: (ap as { category?: string }).category === 'Compromisso'
          || !!(ap as { recruiter_id?: string }).recruiter_id
          || ((ap as { participant_ids?: string[] }).participant_ids?.length || 0) > 0,
      })
      }
    }
    // Aniversários do mês (aparecem também no "Só do RH": é coisa da empresa toda)
    for (const a of aniversariantesDoMes(comNascimento || [], monthKey)) {
      out.push({ kind: 'aniversario', date: a.data, employee: a.full_name, note: a.idade ? `Faz ${a.idade} anos` : 'Aniversário', employeeId: a.id, isRh: true })
    }
    return out
  }, [visits, agenda, notices, appointments, supervisoes, visitasEquipe, auditoriasGR, rhUsers, allClients, allEmployees, mStart, mEnd, periodosVinculo, comNascimento, monthKey])

  const filtered = events.filter(e =>
    !ocultos.has(e.kind) &&
    (!fSoRh || e.isRh) &&
    (!fEmployee || e.employee === fEmployee || String(e.employee || '').split(', ').includes(fEmployee)) && (!fClient || e.client === fClient))

  const byDay = useMemo(() => {
    const m: Record<string, Ev[]> = {}
    for (const e of filtered) { (m[e.date] ||= []).push(e) }
    for (const k of Object.keys(m)) m[k].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'))
    return m
  }, [filtered])

  const employees = [...new Set(events.map(e => e.employee))].filter(n => n !== '—').sort()
  const clients = [...new Set(events.map(e => e.client).filter(Boolean) as string[])].sort()

  const daysInMonth = getDaysInMonth(cursor)
  const firstDow = getDay(startOfMonth(cursor))
  const todayStr = hojeISO()
  const DOW = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

  const totalMes = filtered.filter(e => e.kind === 'realizada').length
  const planejadasMes = filtered.filter(e => e.kind === 'planejada').length
  const ausenciasMes = filtered.filter(e => e.kind === 'ausencia').length
  // Legenda só com o que aparece no mês (com os filtros de agora)
  const sitsNoMes = new Set(filtered.filter(e => e.kind !== 'aniversario').map(e => situacao(e, todayStr)))
  const temAniversario = filtered.some(e => e.kind === 'aniversario')
  const resumoMes = [
    totalMes > 0 && `${totalMes} feita${totalMes > 1 ? 's' : ''}`,
    planejadasMes > 0 && `${planejadasMes} planejada${planejadasMes > 1 ? 's' : ''}`,
    ausenciasMes > 0 && `${ausenciasMes} ausência${ausenciasMes > 1 ? 's' : ''}`,
  ].filter(Boolean).join(' · ')

  // Botões de escolha (tipo, participantes) com a mesma forma do sistema todo
  const escolha = (on: boolean) =>
    `inline-flex items-center justify-center h-9 max-sm:h-10 px-3 rounded-lg text-[13px] font-medium border transition-colors ${on ? 'bg-primary-700 border-primary-700 text-white' : 'bg-white border-line text-ink-700 hover:border-line-strong hover:bg-ink-50'}`
  const opcional = <span className="text-ink-400 font-normal">(opcional)</span>

  // Repaginação 12/2026: PageHeader com o mês à direita; pendências (trocas no
  // portal, compromissos sem data) em faixas âmbar com a ação na mesma linha;
  // grade com cabeçalho de tabela do sistema e ponto de situação em 4 cores.
  return (
    <div className="space-y-5">
      <PageHeader
        title="Calendário"
        actions={
          <>
            {format(cursor, 'yyyy-MM') !== todayStr.slice(0, 7) && (
              <button onClick={() => setCursor(new Date())} className="btn-secondary">Hoje</button>
            )}
            <div className="inline-flex items-center rounded-lg border border-line bg-white">
              <button onClick={() => setCursor(subMonths(cursor, 1))} className="btn-icon rounded-r-none" aria-label="Mês anterior"><ChevronLeft size={18} strokeWidth={1.75} /></button>
              <span className="min-w-[150px] px-1 text-center text-sm font-semibold text-ink-900 first-letter:uppercase">{format(cursor, "MMMM 'de' yyyy", { locale: ptBR })}</span>
              <button onClick={() => setCursor(addMonths(cursor, 1))} className="btn-icon rounded-l-none" aria-label="Próximo mês"><ChevronRight size={18} strokeWidth={1.75} /></button>
            </div>
          </>
        }
      />

      {trocasPendentes.length > 0 && (
        <section className="card overflow-hidden">
          <div className="card-head bg-amber-50">
            <h2 className="section-title"><Repeat size={16} strokeWidth={1.75} className="text-amber-700" />Trocas feitas no portal</h2>
            <Pill tom="attention">{trocasPendentes.length === 1 ? '1 ainda não vista' : `${trocasPendentes.length} ainda não vistas`}</Pill>
          </div>
          <ul className="divide-y divide-line-soft">
            {trocasPendentes.map(t => {
              const trocouDia = !!t.original_date && t.original_date !== t.planned_date
              const trocouCliente = !!t.client_changed_at && !!t.original_client?.name && t.original_client.name !== t.client?.name
              return (
                <li key={t.id} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-4 md:px-5 py-3">
                  <div className="flex-1 min-w-0 text-sm text-ink-800">
                    <span className="font-semibold text-ink-900">{t.employee?.full_name || 'Colaborador'}</span>
                    {trocouDia ? <> trocou de <span className="tnum">{formatDate(t.original_date)}</span> para <b className="tnum">{formatDate(t.planned_date)}</b></> : <> em <span className="tnum">{formatDate(t.planned_date)}</span></>}
                    {trocouCliente ? <> · de {t.original_client!.name} para <b>{t.client?.name}</b></> : t.client?.name ? <> · {t.client.name}</> : null}
                    {t.change_reason && <span className="block text-xs text-ink-500 mt-0.5">Motivo: {t.change_reason}</span>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button className="btn-secondary btn-sm max-sm:h-10 max-sm:flex-1" onClick={() => { setCursor(new Date(t.planned_date + 'T12:00:00')); setDayOpen(t.planned_date) }}>Ver no calendário</button>
                    <button className="btn-primary btn-sm max-sm:h-10 max-sm:flex-1" onClick={() => marcarTrocaVista(t.id)}>Ciente</button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {/* Filtros: as 5 famílias (clicar esconde/mostra) + pessoa e cliente */}
      <div className="flex flex-col lg:flex-row lg:flex-wrap gap-3 lg:items-center">
        {/* No celular as famílias ficam numa linha só, que rola de lado */}
        <div className="flex gap-1.5 overflow-x-auto scrollbar-none lg:overflow-visible lg:flex-wrap -mx-4 px-4 lg:mx-0 lg:px-0 empty:hidden">
        {GRUPOS.map(g => {
          const n = events.filter(e => g.kinds.includes(e.kind) && (!fSoRh || e.isRh)
            && (!fEmployee || e.employee === fEmployee || String(e.employee || '').split(', ').includes(fEmployee)) && (!fClient || e.client === fClient)).length
          const off = g.kinds.every(k => ocultos.has(k))
          // Família sem nada no mês não vira botão (a não ser que esteja escondida)
          if (n === 0 && !off) return null
          return (
            <button key={g.id} type="button" aria-pressed={!off} title={off ? 'Mostrar no calendário' : 'Esconder do calendário'}
              onClick={() => setOcultos(prev => { const nx = new Set(prev); g.kinds.forEach(k => off ? nx.delete(k) : nx.add(k)); return nx })}
              className={`inline-flex items-center gap-2 h-9 max-sm:h-10 rounded-lg border px-3 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${off ? 'border-dashed border-ink-300 bg-transparent text-ink-400' : 'border-line bg-white text-ink-800 hover:border-line-strong'}`}>
              {g.id === 'aniversarios' && <Cake size={14} strokeWidth={1.75} className={off ? 'text-ink-300' : 'text-ink-400'} />}
              <span className={off ? 'line-through' : ''}>{g.label}</span>
              {n > 0 && <span className="font-mono text-[11.5px] text-ink-400">{n}</span>}
            </button>
          )
        })}
        </div>
        <div className="grid grid-cols-2 sm:flex gap-2 lg:ml-auto sm:flex-wrap sm:items-center">
          <label className="col-span-2 inline-flex items-center gap-2 min-h-[40px] text-sm text-ink-700 cursor-pointer select-none"
            title="Mostra só reuniões e visitas da equipe do escritório, sem o ponto dos colaboradores">
            <input type="checkbox" className="h-4 w-4 rounded border-ink-300 text-primary-700" checked={fSoRh} onChange={() => setFSoRh(v => { if (!v) setFEmployee(''); return !v })} />
            Só a equipe do escritório
          </label>
          <select className="input sm:w-auto text-sm disabled:opacity-40" aria-label="Colaborador" disabled={fSoRh}
            value={fEmployee} onChange={e => setFEmployee(e.target.value)}>
            <option value="">Todos os colaboradores</option>
            {employees.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <select className="input sm:w-auto text-sm" aria-label="Cliente" value={fClient} onChange={e => setFClient(e.target.value)}>
            <option value="">Todos os clientes</option>
            {clients.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>

      {/* Grade do mês: uma folha só, com linhas finas (não um cartão por dia) */}
      <div className="space-y-2.5">
        <div className="rounded-xl border border-line bg-line overflow-hidden">
          <div className="grid grid-cols-7 gap-px">
            {DOW.map((d, i) => (
              <div key={d} className={`th !h-9 !px-1.5 md:!px-2 flex items-center ${i === 0 || i === 6 ? '!text-ink-400' : ''}`}>{d}</div>
            ))}
            {Array.from({ length: firstDow }).map((_, i) => <div key={`b${i}`} className="bg-ink-50" />)}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1
              const dateStr = `${monthKey}-${String(day).padStart(2, '0')}`
              const evs = byDay[dateStr] || []
              const isToday = dateStr === todayStr
              const passado = dateStr < todayStr
              const fds = [0, 6].includes((firstDow + i) % 7)
              const anivs = evs.filter(e => e.kind === 'aniversario')
              const outros = evs.filter(e => e.kind !== 'aniversario')
              // Até 3 coisas no dia: uma linha por coisa (hora + quem). Mais que isso: uma linha por tipo, com a contagem.
              const linhas: { k: EventKind; sit: Sit; texto: string; forte?: boolean }[] = outros.length <= 3
                ? [...outros].sort((a, b) => ORDEM_NO_DIA.indexOf(a.kind) - ORDEM_NO_DIA.indexOf(b.kind) || (a.time || '99').localeCompare(b.time || '99')).map(e => ({
                    k: e.kind,
                    sit: situacao(e, todayStr),
                    texto: [e.time ? e.time.slice(0, 5) : '', e.kind === 'reuniao' || e.kind === 'compromisso' ? (e.note?.split(' · ').pop() || KIND_META[e.kind].label)
                        : ['supervisao', 'equipe', 'auditoria'].includes(e.kind) ? [KIND_META[e.kind].label, e.client].filter(Boolean).join(' · ')
                        : primeiroNome(e.employee),
                      e.kind === 'ausencia' ? 'ausente' : e.kind === 'alterada' ? 'trocou' : ''].filter(Boolean).join(' '),
                    forte: e.kind === 'ausencia' || e.kind === 'alterada',
                  }))
                : ORDEM_NO_DIA.filter(k => outros.some(e => e.kind === k)).map(k => {
                    const doTipo = outros.filter(e => e.kind === k)
                    const n = doTipo.length
                    return { k, sit: piorSit(doTipo.map(e => situacao(e, todayStr))), texto: `${n} ${NO_DIA[k][n === 1 ? 0 : 1]}`, forte: k === 'ausencia' || k === 'alterada' }
                  })
              const sitsDoDia = ORDEM_SIT.filter(x => outros.some(e => situacao(e, todayStr) === x))
              return (
                <button key={day} onClick={() => { setDayOpen(dateStr); setAddOpen(false); setAddForm(EMPTY_ADD) }}
                  aria-label={`Dia ${day}, ${evs.length} ${evs.length === 1 ? 'item' : 'itens'}`}
                  className={`group min-h-[64px] md:min-h-[116px] p-1.5 md:p-2 flex flex-col items-stretch gap-1 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-700
                    ${isToday ? 'bg-[#EAF2ED] hover:bg-primary-100/60' : fds ? 'bg-ink-50 hover:bg-ink-100' : 'bg-white hover:bg-ink-50'}`}>
                  <span className="flex items-center justify-between gap-1">
                    <span className={`inline-flex items-center justify-center text-[13px] tnum ${isToday ? 'w-6 h-6 -m-0.5 rounded-full bg-primary-700 text-white font-semibold' : passado ? 'text-ink-400' : 'text-ink-800 font-medium'}`}>{day}</span>
                    {anivs.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-ink-500 min-w-0" title={`Aniversário: ${anivs.map(a => a.employee).join(', ')}`}>
                        <Cake size={12} strokeWidth={1.75} className="shrink-0" />
                        <span className="truncate hidden md:inline">{anivs.length === 1 ? primeiroNome(anivs[0].employee) : anivs.length}</span>
                      </span>
                    )}
                  </span>
                  {/* Computador: o dia escrito */}
                  <span className="hidden md:flex flex-col gap-0.5 min-w-0">
                    {linhas.slice(0, 4).map((l, j) => (
                      <span key={j} className={`flex items-center gap-1.5 text-xs leading-5 min-w-0 ${l.forte ? 'text-ink-900 font-semibold' : passado ? 'text-ink-500' : 'text-ink-700'}`}>
                        <span className={`dot ${SIT_META[l.sit].dot}`} />
                        <span className="truncate">{l.texto}</span>
                      </span>
                    ))}
                    {linhas.length > 4 && <span className="text-[11px] text-ink-400 pl-3.5">e mais {linhas.length - 4}</span>}
                  </span>
                  {/* Celular: cabe só o resumo */}
                  {outros.length > 0 && (
                    <span className="md:hidden flex flex-col gap-1">
                      <span className="flex gap-0.5 flex-wrap">
                        {sitsDoDia.map(x => <span key={x} className={`w-1.5 h-1.5 rounded-full ${SIT_META[x].dot}`} />)}
                      </span>
                      <span className="font-mono text-[10px] text-ink-500">{outros.length}</span>
                    </span>
                  )}
                </button>
              )
            })}
            {Array.from({ length: (7 - ((firstDow + daysInMonth) % 7)) % 7 }).map((_, i) => <div key={`f${i}`} className="bg-ink-50" />)}
          </div>
        </div>
        {(sitsNoMes.size > 0 || temAniversario || resumoMes) && (
          <p className="text-xs text-ink-500 flex items-center gap-x-4 gap-y-1 flex-wrap">
            {ORDEM_SIT.filter(x => sitsNoMes.has(x)).map(x => (
              <span key={x} className="inline-flex items-center gap-1.5"><span className={`dot ${SIT_META[x].dot}`} />{SIT_META[x].legenda}</span>
            ))}
            {temAniversario && <span className="inline-flex items-center gap-1.5"><Cake size={12} strokeWidth={1.75} className="text-ink-500" />aniversário</span>}
            {resumoMes && <span className="ml-auto text-ink-500 tnum">{resumoMes}</span>}
          </p>
        )}
      </div>

      {/* A DEFINIR — o que ainda não tem dia não cabe na grade, mas some se não
          ficar visível. Fica logo abaixo; ao definir a data, entra no calendário. */}
      {(semData?.length ?? 0) > 0 && (
        <section className="card overflow-hidden">
          <div className="card-head bg-amber-50">
            <h2 className="section-title"><Clock size={16} strokeWidth={1.75} className="text-amber-700" />A definir</h2>
            <Pill tom="attention">{semData!.length} sem data</Pill>
          </div>
          <ul className="divide-y divide-line-soft">
            {semData!.map(i => (
              <li key={i.id} className="px-4 md:px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink-900">
                    {i.title || 'Compromisso'}
                    {(i as { category?: string }).category && (
                      <span className="ml-2 badge bg-ink-100 text-ink-600 align-middle">{(i as { category?: string }).category}</span>
                    )}
                  </p>
                  <p className="text-xs text-ink-500 mt-0.5">
                    {(i as unknown as { client?: { name: string } }).client?.name || 'Sem cliente'}
                    {i.target_month ? ` · previsto para ${String(i.target_month).slice(5, 7)}/${String(i.target_month).slice(0, 4)}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <input type="datetime-local" className="input w-auto flex-1 sm:flex-none text-sm" aria-label="Data e hora"
                    value={definindo[i.id] || ''}
                    onChange={e => setDefinindo(p => ({ ...p, [i.id]: e.target.value }))} />
                  <button className="btn-primary shrink-0"
                    disabled={!definindo[i.id] || definirData.isPending}
                    onClick={() => definirData.mutate({ id: i.id, quando: definindo[i.id] })}>
                    Definir
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Detalhe do dia */}
      {dayOpen && (
        <div className="modal-overlay" onClick={() => setDayOpen(null)}>
          <div className="modal-box max-w-lg space-y-4" role="dialog" aria-modal="true" aria-labelledby="dia-titulo" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="dia-titulo" className="text-base font-semibold text-ink-900 first-letter:uppercase">{format(new Date(dayOpen + 'T12:00:00'), "EEEE, d 'de' MMMM", { locale: ptBR })}</h3>
                <p className="text-[13px] text-ink-500">{(byDay[dayOpen] || []).length === 0 ? 'Nada marcado' : (byDay[dayOpen] || []).length === 1 ? '1 coisa neste dia' : `${(byDay[dayOpen] || []).length} coisas neste dia`}</p>
              </div>
              <button onClick={() => setDayOpen(null)} className="btn-icon -mr-2 -mt-1" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
            </div>
            {/* Adicionar no dia */}
            {!addOpen ? (
              <button onClick={() => setAddOpen(true)} className="btn-secondary w-full"><Plus size={16} strokeWidth={1.75} /> Marcar algo neste dia</button>
            ) : (
              <div className="rounded-lg border border-line bg-ink-50 p-3 sm:p-4 space-y-3">
              {/* A aba "Agendar pela vaga" saiu: ela nunca criou vínculo — só
                  agendava o dia de quem já era vinculado, e o nome induzia ao erro.
                  Agora tudo se cria aqui, escolhendo o tipo abaixo. */}
                  <>
                    <div>
                      <label className="label">O que é? *</label>
                      {/* Botões curtos: 2 colunas cabem bem até no celular */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        {([['planejada', 'Visita'], ['ausencia', 'Ausência'], ['reuniao', 'Reunião'], ['compromisso', 'Compromisso']] as const).map(([k, t]) => (
                          <button key={k} type="button" aria-pressed={addForm.manualKind === k} onClick={() => setAddForm(p => ({ ...p, manualKind: k }))}
                            className={escolha(addForm.manualKind === k)}>{t}</button>
                        ))}
                      </div>
                    </div>
                    {(addForm.manualKind === 'reuniao' || addForm.manualKind === 'compromisso') ? (
                      <>
                        <div>
                          <label className="label">{addForm.manualKind === 'reuniao' ? 'Título *' : 'O que é? *'}</label>
                          <input className="input" placeholder={addForm.manualKind === 'reuniao' ? 'Ex: Reunião de alinhamento' : 'Ex: Gabriel no Paraná com cliente · Consulta médica'} value={addForm.title} onChange={e => setAddForm(p => ({ ...p, title: e.target.value }))} />
                        </div>
                        {/* Reunião: várias pessoas do RH, porque reunião é encontro.
                            Compromisso: uma pessoa só — e pode ser colaborador. */}
                        {addForm.manualKind === 'reuniao' ? (
                          <div>
                            <label className="label">Participantes * <span className="text-ink-400 font-normal">— cada um vê nas Reuniões dele</span></label>
                            <div className="flex flex-wrap gap-1.5">
                              {rhUsers?.map(u => {
                                const on = addForm.participants.includes(u.id)
                                return (
                                  <button key={u.id} type="button" aria-pressed={on}
                                    onClick={() => setAddForm(p => ({
                                      ...p,
                                      participants: on ? p.participants.filter(x => x !== u.id) : [...p.participants, u.id],
                                    }))}
                                    className={escolha(on)}>
                                    {u.full_name}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="label">Quem? *</label>
                            <select className="input" value={addForm.assignee}
                              onChange={e => setAddForm(p => ({ ...p, assignee: e.target.value }))}>
                              <option value="">Selecionar...</option>
                              <optgroup label="Equipe RH">
                                {rhUsers?.map(u => <option key={u.id} value={`rh:${u.id}`}>{u.full_name}</option>)}
                              </optgroup>
                              <optgroup label="Colaboradores">
                                {allEmployees?.map(e => <option key={e.id} value={`emp:${e.id}`}>{e.full_name}</option>)}
                              </optgroup>
                            </select>
                          </div>
                        )}

                        {/* Modalidade, duração e link só na reunião: compromisso é
                            só "o que é" e "quem" — o resto vira campo pra ignorar. */}
                        {addForm.manualKind === 'reuniao' && (
                          <>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="label">Modalidade</label>
                                <select className="input" value={addForm.modality}
                                  onChange={e => setAddForm(p => ({ ...p, modality: e.target.value as 'Online' | 'Presencial' | 'Telefone' }))}>
                                  <option>Online</option><option>Presencial</option><option>Telefone</option>
                                </select>
                              </div>
                              <div>
                                <label className="label">Duração</label>
                                <select className="input" value={addForm.duration}
                                  onChange={e => setAddForm(p => ({ ...p, duration: e.target.value }))}>
                                  <option value="30">30 min</option><option value="45">45 min</option>
                                  <option value="60">60 min</option><option value="90">90 min</option>
                                </select>
                              </div>
                            </div>
                            <div>
                              <label className="label">Link da reunião / Endereço</label>
                              <input className="input" placeholder="Cole o link do Teams/Meet/Zoom, ou o endereço"
                                value={addForm.link} onChange={e => setAddForm(p => ({ ...p, link: e.target.value }))} />
                              <p className="hint">Link vira botão de entrar; endereço vira atalho pro mapa.</p>
                            </div>
                          </>
                        )}

                        {/* Cliente é opcional no compromisso — serve só de contexto */}
                        {addForm.manualKind === 'compromisso' && (
                          <div>
                            <label className="label">Cliente {opcional}</label>
                            <select className="input" value={addForm.client_id}
                              onChange={e => setAddForm(p => ({ ...p, client_id: e.target.value }))}>
                              <option value="">Nenhum</option>
                              {allClients?.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          </div>
                        )}
                      </>
                    ) : (
                      <div>
                        <label className="label">Cliente {addForm.manualKind === 'planejada' && !addForm.assignee.startsWith('rh:') ? '*' : opcional}</label>
                        <select className="input" value={addForm.client_id} onChange={e => setAddForm(p => ({ ...p, client_id: e.target.value, unit_id: '' }))}>
                          <option value="">Selecionar...</option>
                          {allClients?.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                      </div>
                    )}
                    {/* Na reunião quem participa vem dos Participantes acima —
                        este seletor de uma pessoa só sobraria e confundiria. */}
                    {addForm.manualKind !== 'reuniao' && addForm.manualKind !== 'compromisso' && (
                      <div>
                        <label className="label">Para quem? *</label>
                        <select className="input" value={addForm.assignee} onChange={e => setAddForm(p => ({ ...p, assignee: e.target.value }))}>
                          <option value="">Selecionar...</option>
                          <optgroup label="Colaboradores">
                            {allEmployees?.map(e => <option key={e.id} value={`emp:${e.id}`}>{e.full_name}</option>)}
                          </optgroup>
                          <optgroup label="Equipe RH">
                            {rhUsers?.map(u => <option key={u.id} value={`rh:${u.id}`}>{u.full_name}</option>)}
                          </optgroup>
                        </select>
                        {addForm.assignee.startsWith('rh:') && (
                          <p className="hint">RH: entra só no calendário e nas Reuniões dessa pessoa — <strong className="text-ink-800">sem pagamento</strong>.</p>
                        )}
                      </div>
                    )}
                    {addForm.manualKind === 'ausencia' && (
                      <div>
                        <label className="label">Motivo *</label>
                        <input className="input" placeholder="Ex: médico, pessoal, atestado..." value={addForm.reason} onChange={e => setAddForm(p => ({ ...p, reason: e.target.value }))} />
                      </div>
                    )}
                  </>

                {/* Campos comuns */}
                {addForm.manualKind !== 'ausencia' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="label">Hora {opcional}</label>
                      <input className="input" type="time" value={addForm.time} onChange={e => setAddForm(p => ({ ...p, time: e.target.value }))} />
                    </div>
                    {addForm.manualKind !== 'reuniao' && addForm.manualKind !== 'compromisso' && (
                      <div>
                        <label className="label">Horas {opcional}</label>
                        <input className="input" type="number" step="0.5" placeholder="Ex: 4" value={addForm.hours} onChange={e => setAddForm(p => ({ ...p, hours: e.target.value }))} />
                      </div>
                    )}
                  </div>
                )}
                {(unitOpts?.length ?? 0) > 0 && addForm.manualKind !== 'reuniao' && addForm.manualKind !== 'compromisso' && addForm.manualKind !== 'ausencia' && (
                  <div>
                    <label className="label">Unidade {opcional}</label>
                    <select className="input" value={addForm.unit_id} onChange={e => setAddForm(p => ({ ...p, unit_id: e.target.value }))}>
                      <option value="">Qualquer</option>
                      {unitOpts?.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>
                )}
                {addForm.manualKind !== 'ausencia' && (
                  <div>
                    <label className="label">Observação {opcional}</label>
                    <input className="input" placeholder="O que precisa saber..." value={addForm.notes} onChange={e => setAddForm(p => ({ ...p, notes: e.target.value }))} />
                  </div>
                )}

                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
                  <button className="btn-secondary" onClick={closeAdd}>Cancelar</button>
                  <button className="btn-primary"
                    disabled={addManual.isPending}
                    onClick={() => addManual.mutate()}>
                    {addManual.isPending ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>
            )}

            {(byDay[dayOpen] || []).length > 0 && (
              <ul className="divide-y divide-line-soft border-t border-line">
                {(byDay[dayOpen] || []).map((e, idx) => (
                  <li key={idx} className="py-3 flex gap-3">
                    {e.kind === 'aniversario'
                      ? <Cake size={14} strokeWidth={1.75} className="text-ink-500 shrink-0 mt-[3px]" />
                      : <span className={`dot shrink-0 mt-1.5 ${SIT_META[situacao(e, todayStr)].dot}`} />}
                    <div className="flex-1 min-w-0 space-y-0.5">
                      <div className="flex items-baseline justify-between gap-2 flex-wrap">
                        <p className="font-semibold text-sm text-ink-900">{e.employee}</p>
                        <span className="text-xs text-ink-500">{KIND_META[e.kind].label}</span>
                      </div>
                      {(e.client || e.time) && (
                        <p className="text-sm text-ink-700">
                          {[e.time ? e.time.slice(0, 5) : '', e.hours != null ? `${e.hours}h` : '', e.client, e.unit].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      {e.note && <p className="text-xs text-ink-500">{e.note}</p>}
                      {(e.reportUrl || e.employeeId || (e.kind === 'alterada' && e.trocaNaoVista && e.agendaId)) && (
                        <div className="flex items-center gap-4 flex-wrap pt-1">
                          {e.reportUrl && (
                            <SignedLink value={e.reportUrl} bucket="arquivos" className="link-action inline-flex items-center gap-1"><FileText size={13} strokeWidth={1.75} />Ver relatório</SignedLink>
                          )}
                          {e.employeeId && (
                            <button onClick={() => navigate(`/colaboradores/${e.employeeId}`)} className="link-action">Abrir a ficha</button>
                          )}
                          {e.kind === 'alterada' && e.trocaNaoVista && e.agendaId && (
                            <button className="btn-primary btn-sm max-sm:h-10" onClick={() => marcarTrocaVista(e.agendaId!)}>Ciente</button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
