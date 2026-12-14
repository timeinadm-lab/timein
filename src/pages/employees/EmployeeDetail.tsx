import { useState, useRef } from 'react'
import type { ReactNode } from 'react'
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Edit, Plus, Trash2, CheckCircle, Download, Upload, ExternalLink, AlertTriangle, Star, X, FileText, Timer, ChevronDown } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, formatCurrency, getInitials, serviceTypeLabel, hojeISO, corDoAvatar, pagaPorDiaria, ehTemporario, rotuloDoVinculo, pendenciasDoVinculo, salarioConsultoria } from '../../lib/utils'
import { vinculoEncerrado, vinculoAtivo, diasAteFim, pendenciaDeContrato } from '../../lib/vinculo'
import type { AvisoContrato } from '../../lib/vinculo'
import type { VinculoCadastro } from '../../lib/utils'
import { minutosLiquidos } from '../../lib/jornada'
import { sugerirParcelas, problemasDasParcelas, parcelasDoVinculo, ordenarParcelas, mensalDasParcelas } from '../../lib/contrato'
import type { Parcela } from '../../lib/contrato'
import { FaixaObservacoes, AbaObservacoes, useObservacoes } from './ObservacoesColaborador'
import { SignedLink, SignedImage } from '../../components/ui/SignedFile'
import DeletePinModal from '../../components/ui/DeletePinModal'
import { SkeletonDetail } from '../../components/ui/Skeleton'
import { Fatos, Fato, Secao, Cartao, Pill, Stamp, Segmentos } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'
import { useAuth } from '../../contexts/AuthContext'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'
import EncerrarVinculoModal, { QUEM_ENCERROU } from './EncerrarVinculoModal'
import type { VinculoParaEncerrar } from './EncerrarVinculoModal'
import HorarioVinculo from './HorarioVinculo'
import HorasDoContrato from './HorasDoContrato'
import { AjudaDaPessoa, LancamentosDaPessoa } from './PagamentosDaPessoa'
import { ajustarSemanasDoContrato, limparSemanasForaDoContrato } from '../payments/AjudaDeCusto'
import { format, startOfMonth, endOfMonth, getDaysInMonth, getDay, differenceInDays } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import type { EmployeeClientLink, EmployeePaymentDate } from '../../types'

type Tab = 'visao' | 'ficha' | 'vinculos' | 'pagamentos' | 'agenda' | 'visitas' | 'arquivos' | 'historico' | 'portal' | 'observacoes'

const DOC_STATUS_OPTIONS = ['Entregue', 'Pendente', 'Não se aplica'] as const
type DocStatus = typeof DOC_STATUS_OPTIONS[number]

// Situação do documento: pontinho (verde = entregue, âmbar = pendente, cinza = não se aplica)
const DOC_DOT: Record<DocStatus, string> = {
  'Entregue': 'dot-done',
  'Pendente': 'dot-attention',
  'Não se aplica': 'dot-muted',
}

/** Par rótulo → valor da ficha (grade de 2 colunas no computador, 1 no celular) */
function Par({ rotulo, children, largo }: { rotulo: string; children: ReactNode; largo?: boolean }) {
  return (
    <div className={`min-w-0 ${largo ? 'sm:col-span-2' : ''}`}>
      <dt className="lbl">{rotulo}</dt>
      <dd className="mt-0.5 text-sm text-ink-900 break-words">{children}</dd>
    </div>
  )
}

type CoverageUnit = { unit_id: string; unit_name: string; visit_rate: string }

// ============================================================
// Dias de trabalho de um vínculo num mês.
// Fixo com escala: o sistema CALCULA (5x2/6x1 pelas folgas, 12x36 pela âncora).
// Consultoria e freela: os dias são LANÇADOS na agenda, um a um.
// Aqui os dois viram a mesma coisa, que é como o RH pensa: "quais dias ela
// trabalha neste mês". Sem isso, quem é Fixo abria a agenda e via tela vazia.
// ============================================================
type LinkEscala = {
  service_type?: string
  coverage_type?: string
  work_schedule_type?: string
  days_off?: number[] | null
  schedule_anchor_date?: string | null
  start_date?: string | null
  contract_end_date?: string | null
}

function diasDaEscala(link: LinkEscala, mes: string): string[] {
  const ehVisita = link.service_type === 'Consultoria'
    || (link.service_type === 'Volante' && link.coverage_type === 'Consultoria')
  if (ehVisita) return []                     // visita não tem escala: vem da agenda

  const tipo = link.work_schedule_type
  const folgas = link.days_off || []
  const ancora = link.schedule_anchor_date
  if (!tipo) return []
  if (tipo === '12x36' && !ancora) return []
  if (tipo !== '12x36' && folgas.length === 0) return []

  const [yr, mo] = mes.split('-').map(Number)
  const ultimoDia = new Date(yr, mo, 0).getDate()
  const dias: string[] = []
  for (let d = 1; d <= ultimoDia; d++) {
    const iso = `${mes}-${String(d).padStart(2, '0')}`
    if (link.start_date && iso < link.start_date) continue
    if (link.contract_end_date && iso > link.contract_end_date) continue
    // Meio-dia para o fuso não empurrar a data para o dia anterior
    const data = new Date(`${iso}T12:00:00`)
    let trabalha: boolean
    if (tipo === '12x36') {
      const diff = Math.round((data.getTime() - new Date(`${ancora}T12:00:00`).getTime()) / 86400000)
      trabalha = diff >= 0 && diff % 2 === 0   // âncora trabalha; o seguinte folga
    } else {
      trabalha = !folgas.includes(data.getDay())
    }
    if (trabalha) dias.push(iso)
  }
  return dias
}

// Estado do formulário "+ Vincular". Fica fora do componente para ser a ÚNICA
// definição — serve de valor inicial e de reset, sem risco de divergirem.
// vinculo_tipo: 'permanente' = fica no cliente até desligar (service_type real)
//               'temporario' = freela/cobertura com data de fim (service_type Volante)
// monthly_amount: no Fixo o RH informa o MENSAL; a diária sai de mensal ÷ 30.
// Grupo do vínculo na tela de edição: Fixo (mensal), Diaria (fixo por diária) ou Consultoria
const NOME_GRUPO: Record<string, string> = { Fixo: 'Fixo / Plantão', Diaria: 'Fixo · por diária', Consultoria: 'Consultoria', ConsultoriaSalario: 'Consultoria · salário fixo' }
function grupoDoVinculo(l: { service_type?: string | null; coverage_type?: string | null; pay_mode?: string | null }): string {
  if (l.service_type === 'Volante') return l.coverage_type === 'Consultoria' ? 'Consultoria' : 'Diaria'
  if (l.service_type === 'Consultoria') return l.pay_mode === 'salario_fixo' ? 'ConsultoriaSalario' : 'Consultoria'
  return l.pay_mode === 'diaria' ? 'Diaria' : 'Fixo'
}

const EMPTY_COVERAGE = {
  client_id: '',
  vinculo_tipo: '' as '' | 'permanente' | 'temporario',
  coverage_type: 'Fixo' as 'Fixo' | 'Consultoria',
  // Fixo
  unit_id: '', work_schedule_type: '', daily_hours: '', days_off: [] as number[], schedule_anchor_date: '',
  // Escala 'horas' (091): X horas por semana, ela escolhe os dias
  horas_semana: '',
  // Horário definido (vazio = livre) — Fixo e consultoria com salário
  work_start: '', work_end: '', break_minutes: '',
  // Consultoria
  coverage_units: [] as CoverageUnit[],
  // Consultoria paga por SALÁRIO FIXO mensal (não por visita) — migração 060
  consult_salario: false,
  visit_frequency: 'Avulso' as 'Semanal' | 'Quinzenal' | 'Mensal' | 'Avulso',
  // 'sim' = a visita tem tempo mínimo e o pagamento é proporcional às horas;
  // 'nao' = paga o valor cheio da unidade independente da duração.
  horas_obrigatorias: '' as '' | 'sim' | 'mes' | 'nao',
  weekly_hours_quota: '',
  // 'mes' = total de horas no mês, não importa quantas horas tem cada visita
  horas_mes: '',
  // Comum
  // Sem daily_rate: no Fixo ela é derivada do mensal; na Consultoria não existe
  start_date: '', end_date: '', monthly_amount: '',
  // Ajuda de custo já no vínculo (pedido de 12/10/2026): vazio = sem ajuda
  ajuda_valor: '', ajuda_periodo: 'mes' as 'mes' | 'semana',
  // Contrato com datas de pagamento combinadas (089): null = segue os dias 8/15/20 todo mês
  parcelas: null as Parcela[] | null,
  pay_days: ['20'] as string[],
  agenda_mode: '' as '' | 'colaborador' | 'gestor',
  // Marcar já o 1º dia na agenda? Antes era automático: vincular depois de uma
  // entrevista criava uma visita planejada que ninguém tinha marcado.
  marcar_primeiro_dia: false,
  // Exige contrato assinado em mãos? Sem ele, o portal da pessoa não abre.
  contrato: '' as '' | 'sim' | 'nao',
  contrato_horas: '48',
}

export default function EmployeeDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const qc = useQueryClient()
  const { role, profile } = useAuth()
  const [gerandoPdf, setGerandoPdf] = useState(false)
  const { data: observacoes } = useObservacoes(id!)
  // ?vincular=<clientId>&vaga=<vacancyId> — a contratação pela vaga termina aqui:
  // ela cria só a PESSOA e manda pra cá definir o vínculo, que é o único lugar
  // onde valores, escala e dias de pagamento são combinados.
  const vincularClientId = searchParams.get('vincular') || ''
  const vincularVagaId = searchParams.get('vaga') || ''
  // ?abrir=vinculo — veio do "Contratar" na ficha do candidato (19/11/2026, sem vaga)
  const abrirVinculo = searchParams.get('abrir') === 'vinculo'
  const initialTab = (searchParams.get('tab') as Tab) || (vincularClientId || abrirVinculo ? 'vinculos' : 'visao')
  const [tab, setTab] = useState<Tab>(initialTab)
  // Pagamentos separados em partes (pedido de 05/10/2026)
  const [subPag, setSubPag] = useState<'mes' | 'reembolsos' | 'ajuda' | 'lancamentos'>('mes')
  const vePagamentos = role === 'chefe' || (role as string) === 'contabilidade'
  const [payMonth, setPayMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [agendaMonth, setAgendaMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [visMonth, setVisMonth] = useState(format(new Date(), 'yyyy-MM'))
  // Registrar visita pelo RH, para quem esqueceu de lançar no portal
  const EMPTY_VISITA_RH = { client_id: '', unit_id: '', visit_date: '', check_in: '', check_out: '', break_start: '', break_end: '', obs: '' }
  const [showVisitaRH, setShowVisitaRH] = useState(false)
  const [visitaRH, setVisitaRH] = useState(EMPTY_VISITA_RH)

  const [showAgendaForm, setShowAgendaForm] = useState(false)
  // Editar/apagar dia da agenda: antes só existia uma lixeira cinza-clara que
  // apagava na hora, sem confirmar, e não havia como corrigir um dia errado.
  const [editAgendaId, setEditAgendaId] = useState<string | null>(null)
  const [confirmDelAgenda, setConfirmDelAgenda] = useState<string | null>(null)
  const [agendaForm, setAgendaForm] = useState({ client_id: '', unit_id: '', planned_date: '', planned_time: '', notes: '', hours_expected: '' })
  const [showHistoryForm, setShowHistoryForm] = useState(false)
  const [histForm, setHistForm] = useState({ type: 'Anotação', description: '', responsible: '' })
  // Data de hoje em ISO — usada para saber se um vínculo já foi encerrado
  const hojeStr = hojeISO()
  type EditLinkUnit = { unit_id: string; unit_name: string; visit_rate: string }
  type EditLinkState = { linkId: string; serviceType: string; clientId: string; monthly_amount: string; cost_assistance: string; ajuda_periodo: 'mes' | 'semana'; parcelas: Parcela[] | null; contract_end_date: string; weekly_hours: string; visit_frequency: string; visits_per_week: string; units: EditLinkUnit[]; work_schedule_type: string; daily_hours: string; days_off: number[]; schedule_anchor_date: string; horas_semana: string; start_date: string; payDays: string[]; pay_full_salary: boolean; expected_days_month: string; work_start: string; work_end: string; break_minutes: string; horas_modo: 'visita' | 'mes'; horas_mes: string }
  const [editLinkValues, setEditLinkValues] = useState<EditLinkState | null>(null)
  // Intervalo do contrato do cliente (o portal não pede intervalo; a conta das
  // horas desconta o do vínculo — mesma regra do portal e do aviso de jornada)
  const intervaloDoCliente = (cid?: string | null) =>
    Number((((links as unknown) as { client_id?: string; break_minutes?: number | null }[] | undefined) || [])
      .find(l => l.client_id === cid && Number(l.break_minutes) > 0)?.break_minutes) || 0
  const [newDocName, setNewDocName] = useState('')
  // Validade do documento — vazio significa "não vence"
  const [newDocExpires, setNewDocExpires] = useState('')
  const linkFileRef = useRef<HTMLInputElement>(null)
  const [uploadingLinkId, setUploadingLinkId] = useState<string | null>(null)
  const [editContractDate, setEditContractDate] = useState<{ linkId: string; date: string } | null>(null)
  const [editPontoLiberado, setEditPontoLiberado] = useState<{ linkId: string; date: string } | null>(null)
  const [confirmRemoveLinkId, setConfirmRemoveLinkId] = useState<string | null>(null)
  // Vínculo aberto na janela de encerramento (rescisão)
  const [encerrandoLink, setEncerrandoLink] = useState<VinculoParaEncerrar | null>(null)
  const [editandoSalarioFixo, setEditandoSalarioFixo] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [statusMenuOpen, setStatusMenuOpen] = useState(false)
  const [editVisitId, setEditVisitId] = useState<string | null>(null)
  const [editVisitForm, setEditVisitForm] = useState({ check_in: '', check_out: '', observations: '' })
  const [showCoverageForm, setShowCoverageForm] = useState(!!vincularClientId || abrirVinculo)
  // Estado inicial vem do MESMO objeto usado no reset (EMPTY_COVERAGE, no topo do
  // arquivo). Antes havia duas definições e a daqui estava desatualizada: faltavam
  // pay_days/vinculo_tipo, então pay_days era undefined no primeiro render e o
  // .includes() derrubava a tela ao abrir "+ Vincular".
  const [coverageForm, setCoverageForm] = useState(
    // Veio da contratação: já entra com o cliente da vaga e como vínculo que fica
    vincularClientId || abrirVinculo
      ? { ...EMPTY_COVERAGE, client_id: vincularClientId, vinculo_tipo: 'permanente' as const }
      : EMPTY_COVERAGE
  )
  const [extendLinkId, setExtendLinkId] = useState<string | null>(null)
  const [newEndDate, setNewEndDate] = useState('')

  const deleteEmployee = useMutation({
    mutationFn: async () => {
      // Devolve as vagas em que ele foi contratado, pra contagem de posições não furar
      await supabase.from('vacancy_interests')
        .update({ status: 'Interessado', hired_at: null, employee_id: null })
        .eq('employee_id', id)
      // Compromissos da agenda continuam existindo, só perdem o vínculo com a pessoa
      await supabase.from('interviews').update({ employee_id: null }).eq('employee_id', id)

      // Filhos primeiro. employee_payment_dates/checks caem por CASCADE junto
      // com employee_client_links, então não precisam entrar aqui.
      const CHILD_TABLES = [
        'nutritionist_visits', 'nutritionist_agenda', 'schedule_notices',
        'employee_expenses', 'employee_questions', 'placements_history',
        'employee_documents', 'employee_history', 'payments',
        'employee_client_links',
      ]
      // Erro em qualquer filho tem que aparecer: sem isso, a exclusão falhava no
      // fim com mensagem de chave estrangeira que não diz o que travou.
      const failed: string[] = []
      for (const table of CHILD_TABLES) {
        const { error } = await supabase.from(table).delete().eq('employee_id', id)
        if (error) { console.warn(`excluir colaborador — ${table}:`, error.message); failed.push(table) }
      }
      if (failed.length) {
        throw new Error(`Não foi possível limpar: ${failed.join(', ')}. O colaborador NÃO foi excluído.`)
      }

      const { error } = await supabase.from('employees').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Colaborador excluído.')
      qc.invalidateQueries({ queryKey: ['employees'] })
      navigate('/colaboradores')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const toggleFavorite = useMutation({
    mutationFn: async (val: boolean) => {
      const { error } = await supabase.from('employees').update({ is_favorite: val }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', id] })
      qc.invalidateQueries({ queryKey: ['employees'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Troca rápida de status (Ativo/Ocioso/Inativo) direto na tela do colaborador
  const updateStatus = useMutation({
    mutationFn: async (status: 'Ativo' | 'Ocioso' | 'Inativo') => {
      const patch: { status: string; dismissal_date?: null; dismissal_reason?: null } = { status }
      // Reativando: limpa dados de saída pra não ficar resíduo de desligamento
      if (status !== 'Inativo') { patch.dismissal_date = null; patch.dismissal_reason = null }
      const { error } = await supabase.from('employees').update(patch).eq('id', id)
      if (error) throw error
    },
    onSuccess: (_d, status) => {
      toast.success(`Status alterado para ${status}`)
      qc.invalidateQueries({ queryKey: ['employee', id] })
      qc.invalidateQueries({ queryKey: ['employees'] })
      setStatusMenuOpen(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: employee } = useQuery({
    queryKey: ['employee', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('*').eq('id', id).single()
      if (error) throw error
      return data
    },
  })

  const { data: docs } = useQuery({
    queryKey: ['employee-docs', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('employee_documents').select('*').eq('employee_id', id).order('name')
      if (error) throw error
      return data || []
    },
  })

  const { data: links } = useQuery({
    queryKey: ['employee-links', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('*,client:clients(id,name,client_units(visit_rate)),payment_dates:employee_payment_dates(*)')
        .eq('employee_id', id)
      if (error) throw error
      return (data || []) as (EmployeeClientLink & { payment_dates: EmployeePaymentDate[] })[]
    },
  })

  const { data: allClients } = useQuery({
    queryKey: ['clients'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id,name').order('name')
      if (error) throw error
      return data || []
    },
  })

  const { data: editClientUnits } = useQuery({
    queryKey: ['edit-client-units', editLinkValues?.clientId],
    queryFn: async () => {
      const { data, error } = await supabase.from('client_units').select('id,name').eq('client_id', editLinkValues!.clientId).order('name')
      if (error) throw error
      return data || []
    },
    enabled: !!editLinkValues?.clientId && editLinkValues.serviceType === 'Consultoria',
  })

  const { data: payChecks } = useQuery({
    queryKey: ['pay-checks', id, payMonth],
    queryFn: async () => {
      if (!links?.length) return []
      const dateIds = links.flatMap(l => l.payment_dates?.map(d => d.id) ?? [])
      if (!dateIds.length) return []
      const { data, error } = await supabase
        .from('employee_payment_checks')
        .select('*,payment_date:employee_payment_dates(*)')
        .in('payment_date_id', dateIds)
        .eq('reference_month', payMonth)
      if (error) throw error
      return data || []
    },
    enabled: !!links,
  })

  const { data: history } = useQuery({
    queryKey: ['employee-history', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('employee_history').select('*').eq('employee_id', id).order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: linkHistory } = useQuery({
    queryKey: ['link-history', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('link_history')
        .select('*')
        .eq('employee_id', id)
        .order('changed_at', { ascending: false })
      if (error) return []
      return data || []
    },
    enabled: tab === 'historico',
  })

  // Passagens: onde ele já esteve (vagas Fixo/Consultoria + coberturas Volante)
  const { data: placements } = useQuery({
    queryKey: ['employee-placements', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('placements_history')
        .select('*')
        .eq('employee_id', id)
        .order('end_date', { ascending: false })
      if (error) return []
      return data || []
    },
    enabled: tab === 'historico',
  })

  const { data: agendaItems } = useQuery({
    queryKey: ['employee-agenda', id, agendaMonth],
    queryFn: async () => {
      // new Date('2026-09-01') é lido como UTC: no Brasil vira 31/AGOSTO 21h, e
      // endOfMonth devolvia o fim de AGOSTO. O intervalo ficava "de 01/09 até
      // 31/08" — impossível — e a agenda vinha SEMPRE vazia, por mais que as
      // datas estivessem salvas. Montando pelos números não há fuso no meio.
      const [aYr, aMo] = agendaMonth.split('-').map(Number)
      const start = `${agendaMonth}-01`
      const end = `${agendaMonth}-${String(new Date(aYr, aMo, 0).getDate()).padStart(2, '0')}`
      const { data, error } = await supabase
        .from('nutritionist_agenda')
        .select('*,client:clients!client_id(name),unit:client_units(name)')
        .eq('employee_id', id)
        .gte('planned_date', start)
        .lte('planned_date', end)
        .order('planned_date')
      if (error) throw error
      return data || []
    },
    enabled: tab === 'agenda',
  })
  // Visitas registradas no mês da agenda: pintam cada dia marcado de realizada
  // (verde), agendada (amarelo) ou não realizada (vermelho) — como na Supervisão
  const { data: agendaVisitas } = useQuery({
    queryKey: ['employee-agenda-visitas', id, agendaMonth],
    queryFn: async () => {
      const [aYr, aMo] = agendaMonth.split('-').map(Number)
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('visit_date, client_id, check_in, is_unavailable, is_holiday')
        .eq('employee_id', id)
        .gte('visit_date', `${agendaMonth}-01`)
        .lte('visit_date', `${agendaMonth}-${String(new Date(aYr, aMo, 0).getDate()).padStart(2, '0')}`)
      if (error) throw error
      return (data || []) as { visit_date: string; client_id: string | null; check_in: string | null; is_unavailable?: boolean | null; is_holiday?: boolean | null }[]
    },
    enabled: tab === 'agenda',
  })
  type ItemAgenda = {
    id: string; planned_date: string; planned_time?: string | null; client_id?: string | null; unit_id?: string | null
    client?: { name?: string } | null; unit?: { name?: string } | null; notes?: string | null; hours_expected?: number | null
    rescheduled_at?: string | null; original_date?: string | null; created_by_admin?: boolean | null
  }
  // Situação de cada dia marcado — a mesma legenda da Supervisão
  const situacaoAgenda = (a: ItemAgenda): 'realizada' | 'agendada' | 'nao' | 'folga' => {
    const doDia = (agendaVisitas || []).filter(v => v.visit_date === a.planned_date && (!a.client_id || v.client_id === a.client_id))
    if (doDia.some(v => v.check_in && !v.is_unavailable && !v.is_holiday)) return 'realizada'
    if (doDia.some(v => v.is_holiday)) return 'folga'
    if (doDia.some(v => v.is_unavailable)) return 'nao'
    return a.planned_date < hojeISO() ? 'nao' : 'agendada'
  }
  const COR_SITUACAO = { realizada: 'dot-done', agendada: 'dot-attention', nao: 'dot-late', folga: 'dot-muted' } as const
  const editarAgenda = (a: ItemAgenda) => {
    setEditAgendaId(a.id)
    setAgendaForm({
      client_id: a.client_id || '',
      unit_id: a.unit_id || '',
      planned_date: a.planned_date,
      planned_time: a.planned_time ? a.planned_time.slice(0, 5) : '',
      notes: a.notes || '',
      hours_expected: a.hours_expected != null ? String(a.hours_expected) : '',
    })
    setShowAgendaForm(true)
  }
  // Imprimir/PDF da agenda em calendário (como a planilha de agenda da equipe):
  // o nome de cada visita no dia, com a cor da situação; depois a lista detalhada
  const imprimirAgenda = () => {
    const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
    const [yr, mo] = agendaMonth.split('-').map(Number)
    const itens = ((agendaItems || []) as ItemAgenda[]).slice().sort((x, y) => x.planned_date.localeCompare(y.planned_date) || (x.planned_time || '').localeCompare(y.planned_time || ''))
    const COR = { realizada: '#16a34a', agendada: '#f59e0b', nao: '#dc2626', folga: '#9ca3af' }
    const celulas: (number | null)[] = [...Array(new Date(yr, mo - 1, 1).getDay()).fill(null), ...Array.from({ length: new Date(yr, mo, 0).getDate() }, (_, i) => i + 1)]
    while (celulas.length % 7) celulas.push(null)
    const nomeMes = format(new Date(yr, mo - 1, 15), "MMMM 'de' yyyy", { locale: ptBR }).replace(/^./, c => c.toUpperCase())
    const hoje = hojeISO()
    let semanas = ''
    for (let s = 0; s < celulas.length; s += 7) {
      semanas += '<tr>' + celulas.slice(s, s + 7).map((d, k) => {
        if (!d) return '<td class="vazio"></td>'
        const ds = `${agendaMonth}-${String(d).padStart(2, '0')}`
        const doDia = itens.filter(a => a.planned_date === ds)
        return `<td class="${k === 0 || k === 6 ? 'fds' : ''}${ds === hoje ? ' hoje' : ''}"><div class="n">${d}</div>${doDia.map(a =>
          `<div class="it"><span class="dot" style="background:${COR[situacaoAgenda(a)]}"></span><div><b>${esc(a.client?.name || '-')}</b>${a.unit?.name ? `<i>${esc(a.unit.name)}</i>` : ''}${a.planned_time ? `<i>${a.planned_time.slice(0, 5)}</i>` : ''}</div></div>`).join('')}</td>`
      }).join('') + '</tr>'
    }
    const lista = itens.map(a => `<tr><td>${formatDate(a.planned_date)}</td><td>${a.planned_time ? a.planned_time.slice(0, 5) : ''}</td><td>${esc(a.client?.name || '-')}</td><td>${esc(a.unit?.name || '')}</td><td>${a.hours_expected ? a.hours_expected + 'h' : ''}</td><td>${esc(a.notes || '')}</td></tr>`).join('')
    const w = window.open('', '_blank')
    if (!w) { toast.error('O navegador bloqueou a janela de impressão. Libere pop-ups para este site.'); return }
    w.document.write(`<html><head><title>Agenda ${esc(employee?.full_name || '')} ${agendaMonth}</title><style>
      @page{size:A4 landscape;margin:9mm}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      body{font-family:Inter,Arial,sans-serif;color:#1d211f;margin:0;padding:14px}
      .topo{display:flex;justify-content:space-between;align-items:flex-end;background:#0f4e30;color:#fff;padding:10px 14px;border-radius:8px}
      .topo h1{margin:0;font-size:18px}.topo p{margin:2px 0 0;font-size:11px;color:#bfdcc8}.topo .mes{font-size:15px;font-weight:600}
      table.cal{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:10px}
      table.cal th{background:#0f4e30;color:#fff;font-size:10px;letter-spacing:.04em;padding:5px;text-transform:uppercase}
      table.cal td{border:1px solid #dfe3dd;vertical-align:top;height:86px;padding:4px 5px}
      td.fds{background:#f7f8f6}td.vazio{background:#fbfbfa}td.hoje{outline:2px solid #0f4e30;outline-offset:-2px}
      .n{font-size:11px;font-weight:700;color:#6b716c;margin-bottom:2px}
      .it{display:flex;gap:4px;align-items:flex-start;margin-top:3px;font-size:10px;line-height:1.2}
      .it .dot{width:7px;height:7px;border-radius:50%;margin-top:3px;flex-shrink:0}.it b{font-weight:600;display:block}.it i{font-style:normal;color:#6b716c;display:block;font-size:9px}
      .leg{display:flex;gap:14px;font-size:10px;color:#6b716c;margin-top:6px}.leg span{display:flex;align-items:center;gap:4px}.leg i{width:7px;height:7px;border-radius:50%;display:inline-block}
      h2{font-size:13px;margin:0 0 6px;color:#0f4e30}table.lst{width:100%;border-collapse:collapse;font-size:11px}
      table.lst th{background:#f3f4f1;text-align:left;padding:5px;font-size:10px;color:#555}table.lst td{padding:5px;border-bottom:1px solid #eee}
      .quebra{page-break-before:always;padding-top:4px}
    </style></head><body>
      <div class="topo"><div><h1>${esc(employee?.full_name || '')}</h1><p>Agenda de visitas · ${itens.length} visita(s) marcada(s)</p></div><div class="mes">${nomeMes}</div></div>
      <table class="cal"><thead><tr>${['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'].map(d => `<th>${d}</th>`).join('')}</tr></thead><tbody>${semanas}</tbody></table>
      <div class="leg"><span><i style="background:#f59e0b"></i>Agendada</span><span><i style="background:#16a34a"></i>Realizada</span><span><i style="background:#dc2626"></i>Não realizada / sem registro</span></div>
      ${itens.length ? `<div class="quebra"><h2>Lista do mês</h2><table class="lst"><thead><tr><th>Data</th><th>Hora</th><th>Cliente</th><th>Unidade</th><th>Horas</th><th>Obs.</th></tr></thead><tbody>${lista}</tbody></table></div>` : ''}
    </body></html>`)
    w.document.close()
    setTimeout(() => w.print(), 300)
  }

  const { data: visitHistory } = useQuery({
    queryKey: ['employee-visit-history', id, visMonth],
    queryFn: async () => {
      // Mesmo cuidado da agenda: '-01' com fuso volta pro mês anterior e o
      // histórico de visitas vinha vazio. O dia 15 não sofre esse deslocamento.
      const start = visMonth + '-01'
      const end = format(endOfMonth(new Date(visMonth + '-15')), 'yyyy-MM-dd')
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('*,client:clients(name)')
        .eq('employee_id', id)
        .gte('visit_date', start)
        .lte('visit_date', end)
        .order('visit_date')
      if (error) throw error
      return data || []
    },
    enabled: tab === 'visitas',
  })

  const { data: clientsForCoverage } = useQuery({
    queryKey: ['clients-for-coverage'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, name').order('name')
      if (error) throw error
      return data || []
    },
    enabled: tab === 'vinculos',
  })

  const { data: coverageClientUnits } = useQuery({
    queryKey: ['coverage-client-units', coverageForm.client_id],
    queryFn: async () => {
      const { data } = await supabase.from('client_units').select('id,name,visit_rate').eq('client_id', coverageForm.client_id).order('name')
      return (data || []) as { id: string; name: string; visit_rate?: number | null }[]
    },
    enabled: !!coverageForm.client_id,
  })

  // Diária derivada do mensal (mesma regra que o dia extra do portal já usa)
  const diariaFromMensal = (mensal: string) => {
    const m = Number(mensal)
    return m > 0 ? Math.round((m / 30) * 100) / 100 : null
  }

  const addCoverage = useMutation({
    mutationFn: async () => {
      const isFixo = coverageForm.coverage_type === 'Fixo'

      // Dois vínculos PERMANENTES no mesmo cliente é que é erro: a folha
      // percorre todos, mas o portal só enxerga o primeiro — o segundo vira
      // cobrança fantasma. Já permanente + freela por cima é caso real
      // (ela atende o cliente e ainda cobriu dias extras), então é liberado.
      const hoje = hojeISO()
      const novoEhPermanente = coverageForm.vinculo_tipo === 'permanente'
      const conflito = (links || []).find(l => {
        if (l.client_id !== coverageForm.client_id) return false
        if (vinculoEncerrado(l, hoje)) return false // já encerrado, não conflita
        const existenteEhPermanente = !ehTemporario(l)
        return novoEhPermanente && existenteEhPermanente
      })
      if (conflito) {
        const nome = (conflito.client as { name?: string } | undefined)?.name || 'este cliente'
        throw new Error(
          `${employee?.full_name?.split(' ')[0] || 'Esta pessoa'} já tem vínculo fixo com ${nome} (${conflito.service_type}). ` +
          `Edite o vínculo existente — dois vínculos fixos no mesmo cliente geram pagamento em dobro. ` +
          `Para dias avulsos por cima, escolha "Temporário / cobertura".`
        )
      }
      let linkUnits: { unit_id: string; unit_name: string; visit_rate?: number }[] | null = null
      let monthlyHours: number | null = null
      if (isFixo) {
        const unit = (coverageClientUnits || []).find(u => u.id === coverageForm.unit_id)
        if (unit) linkUnits = [{ unit_id: unit.id, unit_name: unit.name }]
      } else if (coverageForm.consult_salario) {
        // Salário fixo: todas as unidades marcadas (valor por visita não se aplica)
        linkUnits = coverageForm.coverage_units.length > 0
          ? coverageForm.coverage_units.map(u => ({ unit_id: u.unit_id, unit_name: u.unit_name, ...(Number(u.visit_rate) > 0 ? { visit_rate: Number(u.visit_rate) } : {}) }))
          : null
      } else {
        const active = coverageForm.coverage_units.filter(u => u.visit_rate)
        linkUnits = active.length > 0 ? active.map(u => ({ unit_id: u.unit_id, unit_name: u.unit_name, visit_rate: Number(u.visit_rate) })) : null
        const wh = Number(coverageForm.weekly_hours_quota) || null
        // Avulso não tem cadência: os dias vêm da agenda, então não existe cota mensal
        if (wh && coverageForm.visit_frequency !== 'Avulso') {
          monthlyHours = wh * (coverageForm.visit_frequency === 'Mensal' ? 1 : coverageForm.visit_frequency === 'Quinzenal' ? 2 : 4)
        }
      }
      // Permanente entra como o tipo real (Fixo/Consultoria) e fica no portal pra
      // sempre. Temporário entra como Volante, que o portal esconde depois da data fim.
      const isTemporario = coverageForm.vinculo_tipo === 'temporario'
      const usaDatas = isFixo && coverageForm.vinculo_tipo !== 'temporario' && !!coverageForm.end_date && !!coverageForm.parcelas?.length
      // Datas combinadas: o salário não é digitado — sai das datas (base de faltas e dia extra)
      const mensal = usaDatas ? mensalDasParcelas(coverageForm.parcelas!, coverageForm.start_date || hojeISO(), coverageForm.end_date) : Number(coverageForm.monthly_amount) || null
      // Fixo: diária = mensal ÷ 30. Consultoria não tem diária — o valor está
      // na unidade (link_units.visit_rate), então fica nulo mesmo.
      const diaria = isFixo ? diariaFromMensal(coverageForm.monthly_amount) : null

      // Freela acabou (migração 058): temporário é Fixo (pago por diária) ou
      // Consultoria (pago por visita), marcado como temporário
      const registroVinculo: Record<string, unknown> = {
        employee_id: id,
        client_id: coverageForm.client_id || null,
        service_type: coverageForm.coverage_type,
        coverage_type: coverageForm.coverage_type,
        is_temporary: isTemporario,
        pay_mode: !isFixo && coverageForm.consult_salario ? 'salario_fixo' : isTemporario && isFixo ? 'diaria' : 'mensal',
        agenda_mode: coverageForm.agenda_mode || 'colaborador',
        // Veio da contratação por vaga: guarda a origem pra vaga contar as posições
        vacancy_id: vincularVagaId || null,
        contract_required: coverageForm.contrato === 'sim',
        contract_deadline: coverageForm.contrato === 'sim'
          ? new Date(Date.now() + (Number(coverageForm.contrato_horas) || 48) * 3600000).toISOString()
          : null,
        daily_rate: diaria,
        start_date: coverageForm.start_date || hojeISO(),
        contract_end_date: coverageForm.end_date || null,
        monthly_amount: isFixo || coverageForm.consult_salario ? mensal : null,
        link_units: linkUnits,
        // Ajuda de custo: mensal vai junto com o salário; semanal sai toda segunda na aba Ajuda de custo
        ...(Number(coverageForm.ajuda_valor) > 0
          ? { cost_assistance: Number(coverageForm.ajuda_valor), cost_assistance_periodo: coverageForm.ajuda_periodo } : {}),
        ...(isFixo && !isTemporario && coverageForm.end_date && coverageForm.parcelas?.length ? { parcelas: ordenarParcelas(coverageForm.parcelas) } : {}),
        // Horário definido só entra se preenchido (antes da migração 067 a coluna não existe)
        ...((isFixo || coverageForm.consult_salario) && coverageForm.work_start && coverageForm.work_end
          ? { work_start: coverageForm.work_start, work_end: coverageForm.work_end } : {}),
        ...((isFixo || coverageForm.consult_salario) && Number(coverageForm.break_minutes) > 0
          ? { break_minutes: Number(coverageForm.break_minutes) } : {}),
        ...(isFixo ? {
          work_schedule_type: coverageForm.work_schedule_type || null,
          daily_hours: coverageForm.work_schedule_type !== 'horas' && coverageForm.daily_hours ? Number(coverageForm.daily_hours) : null,
          days_off: !['12x36', 'horas', 'cliente'].includes(coverageForm.work_schedule_type) ? coverageForm.days_off : [],
          // Só vai quando usa: antes da migração 091 a coluna não existe
          ...(coverageForm.work_schedule_type === 'horas' ? { horas_semana: Number(coverageForm.horas_semana) || null } : {}),
          schedule_anchor_date: coverageForm.work_schedule_type === '12x36' ? (coverageForm.schedule_anchor_date || null) : null,
        } : {
          visit_frequency: coverageForm.visit_frequency,
          // Total no mês: sem horas por visita (a visita paga cheia) e a cota é o total
          weekly_hours_quota: coverageForm.horas_obrigatorias === 'mes' ? null : (Number(coverageForm.weekly_hours_quota) || null),
          monthly_hours_quota: coverageForm.horas_obrigatorias === 'mes' ? (Number(coverageForm.horas_mes) || null) : monthlyHours,
        }),
      }
      // Cliente novo do consultor fixo: usa o contrato, o dia de pagamento e o
      // horário padrão do vínculo (o salário já está nele)
      const noFixo = coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && grupoFixo.length > 0
      if (noFixo) {
        registroVinculo.contract_required = false
        registroVinculo.contract_deadline = null
        if (contratoDoFixo) registroVinculo.contract_file_url = contratoDoFixo
        if (salarioDoFixo > 0) registroVinculo.monthly_amount = null
        // A ajuda do consultor fixo fica no cartão dele, não em cada cliente
        delete registroVinculo.cost_assistance
        delete registroVinculo.cost_assistance_periodo
        if (!(coverageForm.work_start && coverageForm.work_end) && horarioPadraoFixo) {
          registroVinculo.work_start = horarioPadraoFixo.inicio
          registroVinculo.work_end = horarioPadraoFixo.fim
          if (horarioPadraoFixo.intervalo) registroVinculo.break_minutes = horarioPadraoFixo.intervalo
        }
      }
      let { data: newLink, error } = await supabase.from('employee_client_links').insert(registroVinculo).select('id').single()
      if (error && /parcelas/.test(error.message)) throw new Error('Rode a migração 089 no Supabase para usar datas de pagamento combinadas.')
      if (error && /horas_semana/.test(error.message)) throw new Error('Rode a migração 091 no Supabase para usar horas por semana.')
      if (error && coverageForm.consult_salario && /pay_mode|check/i.test(error.message)) throw new Error('Falta rodar a migração 060 no Supabase para usar consultoria com salário fixo.')
      // Migração 058 ainda não rodada: grava no formato antigo (Volante)
      if (error && /pay_mode|is_temporary/i.test(error.message)) {
        const { pay_mode: _p, is_temporary: _t, ...antigo } = registroVinculo
        ;({ data: newLink, error } = await supabase.from('employee_client_links')
          .insert({ ...antigo, service_type: isTemporario ? 'Volante' : coverageForm.coverage_type }).select('id').single())
      }
      if (error) throw error
      // Dias de pagamento. Dois dias = quinzena: o que a pessoa fizer do dia 20 ao
      // dia 7 cai no pagamento do dia 8; do dia 8 ao 19 cai no do dia 20.
      // Consultoria por visita é sempre dia 20 (1ª quinzena) e dia 8 (2ª) — a folha
      // usa isso de qualquer jeito; gravar o mesmo evita dia "escolhido" que não vale.
      const porVisita = coverageForm.coverage_type === 'Consultoria' && !coverageForm.consult_salario
      const dias = porVisita ? [8, 20]
        : noFixo && diaPagtoFixo ? [diaPagtoFixo]
        // Datas combinadas: os dias de pagamento são os das próprias datas
        : isFixo && !isTemporario && coverageForm.end_date && coverageForm.parcelas?.length ? [...new Set(coverageForm.parcelas.map(p => Number(p.data.slice(8, 10))).filter(Boolean))].sort((a, b) => a - b)
        : (coverageForm.pay_days.length ? coverageForm.pay_days : ['20']).map(Number).sort((a, b) => a - b)
      if (newLink?.id) {
        const { error: eDias } = await supabase.from('employee_payment_dates').insert(
          dias.map(d => ({ link_id: newLink.id, day_of_month: d }))
        )
        // Sem dia o pagamento cairia no dia 5 ("Avulsos") calado
        if (eDias) throw new Error('O vínculo foi criado, mas o dia de pagamento não foi salvo. Abra o vínculo em Editar e salve o dia: ' + eDias.message)
      }
      // Agenda o dia no calendário/portal (mesma lógica do "Escalar"):
      // sem isto o freela virava só um vínculo sem data e não aparecia em lugar nenhum.
      // Vazio = começa hoje; vincular já é o início
      const inicio = coverageForm.start_date || hojeISO()
      // Fixo permanente não ganha dia na agenda: a escala já diz quais dias são de trabalho
      if (inicio && coverageForm.marcar_primeiro_dia && !(isFixo && !isTemporario)) {
        const { error: agErr } = await supabase.from('nutritionist_agenda').insert({
          employee_id: id,
          client_id: coverageForm.client_id || null,
          unit_id: isFixo ? (coverageForm.unit_id || null) : null,
          planned_date: inicio,
          hours_expected: isFixo
            ? (coverageForm.daily_hours ? Number(coverageForm.daily_hours) : null)
            : (Number(coverageForm.weekly_hours_quota) || null),
          notes: isTemporario ? 'Cobertura temporária' : 'Primeiro dia no cliente',
          // Se o RH monta a agenda, o dia fica travado pra ela. Se ela monta,
          // esse primeiro dia é dela e pode ser remarcado no portal.
          created_by_admin: coverageForm.agenda_mode === 'gestor',
        })
        // Vínculo já foi criado; se a agenda falhar não quebra o cadastro.
        if (agErr) console.warn('agenda do primeiro dia:', agErr.message)
      }
    },
    onSuccess: () => {
      toast.success(coverageForm.vinculo_tipo === 'temporario' ? 'Vínculo temporário adicionado!' : 'Colaborador vinculado ao cliente!')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      setShowCoverageForm(false)
      setCoverageForm(EMPTY_COVERAGE)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const extendCoverage = useMutation({
    mutationFn: async ({ linkId, endDate }: { linkId: string; endDate: string }) => {
      const { error } = await supabase.from('employee_client_links')
        .update({ contract_end_date: endDate })
        .eq('id', linkId)
      if (error) throw error
      await limparSemanasForaDoContrato(linkId, null, endDate)
    },
    onSuccess: () => {
      toast.success('Data de fim estendida!')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      setExtendLinkId(null)
      setNewEndDate('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const updateVisit = useMutation({
    mutationFn: async ({ visitId, check_in, check_out, observations }: { visitId: string; check_in: string; check_out: string; observations: string }) => {
      const { error } = await supabase.from('nutritionist_visits')
        .update({ check_in: check_in || null, check_out: check_out || null, observations: observations || null })
        .eq('id', visitId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Visita atualizada!'); qc.invalidateQueries({ queryKey: ['employee-visit-history', id, visMonth] }); setEditVisitId(null) },
    onError: (e: Error) => toast.error(e.message),
  })

  const updateDoc = useMutation({
    mutationFn: async ({ docId, status }: { docId: string; status: DocStatus }) => {
      const { error } = await supabase.from('employee_documents').update({ status }).eq('id', docId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Documento atualizado!'); qc.invalidateQueries({ queryKey: ['employee-docs', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const addDoc = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('employee_documents').insert({
        employee_id: id, name: newDocName, status: 'Pendente',
        expires_at: newDocExpires || null,   // vazio = não vence
      })
      if (error) throw error
    },
    onSuccess: () => { toast.success('Documento adicionado!'); qc.invalidateQueries({ queryKey: ['employee-docs', id] }); setNewDocName(''); setNewDocExpires('') },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: agendaClientUnits } = useQuery({
    queryKey: ['agenda-client-units', agendaForm.client_id],
    queryFn: async () => {
      const { data } = await supabase.from('client_units').select('id,name').eq('client_id', agendaForm.client_id).order('name')
      return data || []
    },
    enabled: !!agendaForm.client_id,
  })

  const setAgendaMode = useMutation({
    mutationFn: async ({ linkId, mode }: { linkId: string; mode: 'colaborador' | 'gestor' }) => {
      const { error } = await supabase.from('employee_client_links').update({ agenda_mode: mode }).eq('id', linkId)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Permissão de agenda atualizada!')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // O valor não é digitado: quem calcula é o banco, pela mesma regra do portal.
  // Se o RH pudesse digitar, o mesmo trabalho valeria diferente conforme quem
  // lançou — e a folha deixaria de ser confiável.
  const registrarVisitaRH = useMutation({
    mutationFn: async () => {
      if (!visitaRH.client_id) throw new Error('Escolha o cliente')
      if (!visitaRH.visit_date) throw new Error('Escolha o dia')
      if (!visitaRH.check_in || !visitaRH.check_out) throw new Error('Informe entrada e saída')
      const { error } = await supabase.rpc('rh_registrar_visita', {
        p_employee: id,
        p_client: visitaRH.client_id,
        p_unit: visitaRH.unit_id || null,
        p_date: visitaRH.visit_date,
        p_in: visitaRH.check_in,
        p_out: visitaRH.check_out,
        p_b1: visitaRH.break_start || null,
        p_b2: visitaRH.break_end || null,
        p_obs: visitaRH.obs || null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Visita registrada! Já entra na folha do mês.')
      qc.invalidateQueries({ queryKey: ['employee-visit-history', id] })
      qc.invalidateQueries({ queryKey: ['visao-visits', id] })
      setShowVisitaRH(false)
      setVisitaRH(EMPTY_VISITA_RH)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: unidadesVisitaRH } = useQuery({
    queryKey: ['unidades-visita-rh', visitaRH.client_id],
    queryFn: async () => {
      const { data } = await supabase.from('client_units').select('id,name').eq('client_id', visitaRH.client_id).order('name')
      return data || []
    },
    enabled: !!visitaRH.client_id,
  })

  const addAgendaItem = useMutation({
    mutationFn: async () => {
      if (!agendaForm.client_id) throw new Error('Escolha o cliente')
      if (!agendaForm.planned_date) throw new Error('Escolha o dia')
      // Só marca dia em que o vínculo vale. Depois de desvincular, a visita
      // marcada ficava no portal da pessoa (caso Vídeo: fim 23/09, visita 28/09).
      const fimDo = (l: object) => (l as { contract_end_date?: string | null }).contract_end_date || null
      const doCliente = (links || []).filter(l => l.client_id === agendaForm.client_id)
      const dia = agendaForm.planned_date
      if (!doCliente.some(l => (!l.start_date || dia >= l.start_date) && (!fimDo(l) || dia <= fimDo(l)!))) {
        const fim = doCliente.map(fimDo).filter(Boolean).sort().pop()
        const ini = doCliente.map(l => l.start_date).filter(Boolean).sort()[0]
        throw new Error(fim && dia > fim
          ? `O vínculo com este cliente terminou em ${formatDate(fim)}. Não dá para marcar dia depois disso.`
          : ini && dia < ini ? `O vínculo com este cliente começa em ${formatDate(ini)}.`
          : 'Esta pessoa não tem vínculo com este cliente nesse dia.')
      }
      const dados = {
        employee_id: id,
        client_id: agendaForm.client_id,
        unit_id: agendaForm.unit_id || null,
        planned_date: agendaForm.planned_date,
        planned_time: agendaForm.planned_time || null,
        notes: agendaForm.notes || null,
        hours_expected: agendaForm.hours_expected ? Number(agendaForm.hours_expected) : null,
        created_by_admin: true,
      }
      const { error } = editAgendaId
        ? await supabase.from('nutritionist_agenda').update(dados).eq('id', editAgendaId)
        : await supabase.from('nutritionist_agenda').insert(dados)
      if (error) throw error
      return !!editAgendaId
    },
    onSuccess: (foiEdicao) => {
      toast.success(foiEdicao ? 'Data alterada!' : 'Data agendada!')
      qc.invalidateQueries({ queryKey: ['employee-agenda', id, agendaMonth] })
      qc.invalidateQueries({ queryKey: ['cal-agenda'] })
      setShowAgendaForm(false)
      setEditAgendaId(null)
      setAgendaForm({ client_id: '', unit_id: '', planned_date: '', planned_time: '', notes: '', hours_expected: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteAgendaItem = useMutation({
    mutationFn: async (agendaId: string) => {
      const { error } = await supabase.from('nutritionist_agenda').delete().eq('id', agendaId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Removido.'); qc.invalidateQueries({ queryKey: ['employee-agenda', id, agendaMonth] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const [uploadingDocId, setUploadingDocId] = useState<string | null>(null)
  const docFileRef = useRef<HTMLInputElement>(null)
  const [pendingDocUpload, setPendingDocUpload] = useState<string | null>(null)

  // Documentos simplificados: nome + arquivo direto
  const [newDocFile, setNewDocFile] = useState<File | null>(null)
  const [newDocLabel, setNewDocLabel] = useState('')
  const [uploadingNewDoc, setUploadingNewDoc] = useState(false)
  const newDocFileRef = useRef<HTMLInputElement>(null)

  const deleteDoc = useMutation({
    mutationFn: async ({ docId, fileUrl }: { docId: string; fileUrl?: string }) => {
      if (fileUrl) await supabase.storage.from('arquivos').remove([fileUrl])
      const { error } = await supabase.from('employee_documents').delete().eq('id', docId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Documento removido.'); qc.invalidateQueries({ queryKey: ['employee-docs', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const uploadNewDoc = async () => {
    if (!newDocLabel.trim()) { toast.error('Dê um nome ao documento.'); return }
    setUploadingNewDoc(true)
    try {
      let fileUrl: string | undefined
      if (newDocFile) {
        const ext = newDocFile.name.split('.').pop()
        const safeName = newDocLabel.trim().replace(/[^a-zA-Z0-9\-_]/g, '_')
        const path = `emp/${id}/${safeName}_${Date.now()}.${ext}`
        const { error: upErr } = await supabase.storage.from('arquivos').upload(path, newDocFile, { upsert: false })
        if (upErr) { toast.error('Erro ao enviar: ' + upErr.message); return }
        fileUrl = path
      }
      const { error } = await supabase.from('employee_documents').insert({
        employee_id: id,
        name: newDocLabel.trim(),
        status: fileUrl ? 'Entregue' : 'Pendente',
        ...(fileUrl ? { file_url: fileUrl } : {}),
      })
      if (error) throw error
      toast.success('Documento salvo!')
      qc.invalidateQueries({ queryKey: ['employee-docs', id] })
      setNewDocLabel('')
      setNewDocFile(null)
    } finally {
      setUploadingNewDoc(false)
    }
  }

  const uploadDocFile = async (docId: string, file: File) => {
    setUploadingDocId(docId)
    try {
      const ext = file.name.split('.').pop()
      const path = `emp/${id}/${docId}.${ext}`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, file, { upsert: true })
      if (upErr) { toast.error('Erro ao enviar arquivo: ' + upErr.message); return }
      await supabase.from('employee_documents').update({ file_url: path, status: 'Entregue' }).eq('id', docId)
      qc.invalidateQueries({ queryKey: ['employee-docs', id] })
      toast.success('Arquivo enviado!')
    } finally {
      setUploadingDocId(null)
      setPendingDocUpload(null)
    }
  }

  const addHistory = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('employee_history').insert({ employee_id: id, ...histForm })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Histórico adicionado!')
      qc.invalidateQueries({ queryKey: ['employee-history', id] })
      setShowHistoryForm(false)
      setHistForm({ type: 'Anotação', description: '', responsible: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Vínculo com histórico é ENCERRADO, não apagado. Apagar dispara o cascade em
  // employee_payment_dates e deixa os pagamentos já lançados apontando pra um
  // link_id que não existe mais — some com o registro de quanto a pessoa recebeu
  // naquele cliente, sem jeito de recuperar. Só quando não há nada preso (vínculo
  // criado por engano) é que apagar é seguro.
  // ── Consultor fixo ──────────────────────────────────────────────────────
  // Recebe UM salário por todas as consultorias. Por baixo continua um registro
  // por cliente (o portal e a folha dependem disso), mas na ficha é um vínculo
  // só, com os clientes dentro. A folha já junta esses registros numa linha e
  // soma o salário — por isso o salário fica num registro só.
  const grupoFixo = (links || []).filter(l => salarioConsultoria(l as VinculoCadastro) && !ehTemporario(l) && vinculoAtivo(l, hojeStr))
  const salarioDoFixo = grupoFixo.reduce((s, l) => s + (Number(l.monthly_amount) || 0), 0)
  const principalDoFixo = [...grupoFixo].sort((a, b) => (Number(b.monthly_amount) || 0) - (Number(a.monthly_amount) || 0))[0]

  // Cliente saindo do consultor fixo: se o salário estava no registro dele,
  // passa para outro cliente que continua. Sem isso o salário sumia da folha.
  const passarSalarioDoFixo = async (linkId: string) => {
    const saindo = grupoFixo.find(l => l.id === linkId)
    const valor = Number(saindo?.monthly_amount) || 0
    const fica = grupoFixo.filter(l => l.id !== linkId)
      .sort((a, b) => (Number(b.monthly_amount) || 0) - (Number(a.monthly_amount) || 0))[0]
    const ajuda = Number((saindo as { cost_assistance?: number } | undefined)?.cost_assistance) || 0
    if (!saindo || (!valor && !ajuda) || !fica) return
    const periodoSaindo = (saindo as { cost_assistance_periodo?: string }).cost_assistance_periodo
    const { error: e1 } = await supabase.from('employee_client_links').update({
      monthly_amount: (Number(fica.monthly_amount) || 0) + valor || null,
      cost_assistance: (Number((fica as { cost_assistance?: number }).cost_assistance) || 0) + ajuda,
      ...(ajuda > 0 && periodoSaindo ? { cost_assistance_periodo: periodoSaindo } : {}),
    }).eq('id', fica.id)
    if (e1) throw e1
    const { error: e2 } = await supabase.from('employee_client_links').update({ monthly_amount: null, cost_assistance: 0 }).eq('id', saindo.id)
    if (e2) throw e2
    // A ajuda semanal agora sai pelo cliente que fica: as segundas a pagar do que
    // saiu iam somar com as dele (ajuda em dobro)
    if (ajuda > 0) await ajustarSemanasDoContrato([saindo.id], null)
  }

  // Ajuda de custo do consultor fixo: um valor por mês, no mesmo registro do
  // salário (a folha lê dele e soma no pagamento, igual ao Fixo)
  const ajudaDoFixo = grupoFixo.reduce((s, l) => s + (Number((l as { cost_assistance?: number }).cost_assistance) || 0), 0)
  // Semanal (085): paga toda segunda em Pagamentos → Ajuda de custo, fora da folha
  const periodoAjudaFixo: 'mes' | 'semana' = grupoFixo.some(l => Number((l as { cost_assistance?: number }).cost_assistance) > 0
    && (l as { cost_assistance_periodo?: string }).cost_assistance_periodo === 'semana') ? 'semana' : 'mes'
  const [editandoAjudaFixo, setEditandoAjudaFixo] = useState<string | null>(null)
  const [periodoEditAjuda, setPeriodoEditAjuda] = useState<'mes' | 'semana'>('mes')
  const salvarAjudaDoFixo = useMutation({
    mutationFn: async ({ valor, periodo }: { valor: number; periodo: 'mes' | 'semana' }) => {
      if (!principalDoFixo) return
      const mudou: Record<string, unknown> = { cost_assistance: valor > 0 ? valor : 0 }
      if (periodo === 'semana' || 'cost_assistance_periodo' in principalDoFixo) mudou.cost_assistance_periodo = periodo
      const { error } = await supabase.from('employee_client_links').update(mudou).eq('id', principalDoFixo.id)
      if (error) throw new Error(/cost_assistance_periodo/.test(error.message) ? 'Rode a migração 085 para usar ajuda de custo semanal.' : error.message)
      const outros = grupoFixo.filter(l => l.id !== principalDoFixo.id && Number((l as { cost_assistance?: number }).cost_assistance) > 0).map(l => l.id)
      if (outros.length) {
        const { error: e2 } = await supabase.from('employee_client_links').update({ cost_assistance: 0 }).in('id', outros)
        if (e2) throw e2
      }
      // Semanas a pagar dali pra frente (Pagamentos → Ajuda de custo) seguem o novo valor; mensal tira
      const antigoFixo = Number((principalDoFixo as { cost_assistance?: number }).cost_assistance) || 0
      await ajustarSemanasDoContrato([principalDoFixo.id], periodo === 'semana' ? valor : null, antigoFixo > 0 ? antigoFixo : undefined)
      await ajustarSemanasDoContrato(grupoFixo.filter(l => l.id !== principalDoFixo.id).map(l => l.id), null)
    },
    onSuccess: () => {
      toast.success('Ajuda de custo atualizada')
      setEditandoAjudaFixo(null)
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Início do contrato de consultor fixo (a planilha gravou a data do cadastro)
  const inicioDoFixo = grupoFixo.map(l => (l as { start_date?: string | null }).start_date || '').filter(Boolean).sort()[0] || ''
  const [editandoInicioFixo, setEditandoInicioFixo] = useState<string | null>(null)
  const salvarInicioDoFixo = useMutation({
    mutationFn: async (data: string) => {
      if (!data) throw new Error('Informe a data')
      const { error } = await supabase.from('employee_client_links').update({ start_date: data }).in('id', grupoFixo.map(l => l.id))
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Início do contrato atualizado')
      setEditandoInicioFixo(null)
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const salvarSalarioDoFixo = useMutation({
    mutationFn: async (valor: number) => {
      if (!(valor > 0)) throw new Error('Informe o salário')
      if (!principalDoFixo) return
      const { error } = await supabase.from('employee_client_links').update({ monthly_amount: valor }).eq('id', principalDoFixo.id)
      if (error) throw error
      const outros = grupoFixo.filter(l => l.id !== principalDoFixo.id && Number(l.monthly_amount) > 0).map(l => l.id)
      if (outros.length) {
        const { error: e2 } = await supabase.from('employee_client_links').update({ monthly_amount: null }).in('id', outros)
        if (e2) throw e2
      }
    },
    onSuccess: () => {
      toast.success('Salário do consultor fixo atualizado')
      setEditandoSalarioFixo(null)
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      qc.invalidateQueries({ queryKey: ['folha-ponto'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const abrirEdicaoDoVinculo = (l: NonNullable<typeof links>[number]) => {
      const existing = ((l as { link_units?: { unit_id: string; unit_name: string; visit_rate?: number }[] }).link_units) || []
      const clientId = (l as { client?: { id: string } }).client?.id || ''
      setEditLinkValues({
        linkId: l.id,
        serviceType: grupoDoVinculo(l),
        clientId,
        monthly_amount: String(l.monthly_amount || ''),
        cost_assistance: String((l as { cost_assistance?: number }).cost_assistance || ''),
        ajuda_periodo: (l as { cost_assistance_periodo?: string }).cost_assistance_periodo === 'semana' ? 'semana' : 'mes',
        weekly_hours: String(l.weekly_hours_quota || ''),
        visit_frequency: (l as { visit_frequency?: string }).visit_frequency || 'Semanal',
        visits_per_week: String((l as { visits_per_week?: number }).visits_per_week || ''),
        units: existing.map(u => ({ unit_id: u.unit_id, unit_name: u.unit_name, visit_rate: u.visit_rate != null ? String(u.visit_rate) : '' })),
        work_schedule_type: (l as { work_schedule_type?: string }).work_schedule_type || '',
        daily_hours: String((l as { daily_hours?: number }).daily_hours || ''),
        days_off: ((l as { days_off?: number[] }).days_off) || [],
        schedule_anchor_date: (l as { schedule_anchor_date?: string }).schedule_anchor_date || '',
        horas_semana: String((l as { horas_semana?: number }).horas_semana || ''),
        start_date: (l as { start_date?: string }).start_date || '',
        payDays: l.service_type === 'Consultoria' && (l as { pay_mode?: string }).pay_mode !== 'salario_fixo' ? ['8', '20'] : (l.payment_dates || []).map(d => String(d.day_of_month)).filter(d => ['8', '15', '20'].includes(d)).sort((a, b) => Number(a) - Number(b)),
        pay_full_salary: (l as { pay_full_salary?: boolean }).pay_full_salary ?? false,
        parcelas: (() => { const p = parcelasDoVinculo(l as Parameters<typeof parcelasDoVinculo>[0], Number(l.payment_dates?.[0]?.day_of_month) || 15); return p.length ? p : null })(),
        contract_end_date: (l as { contract_end_date?: string }).contract_end_date || '',
        expected_days_month: String((l as { expected_days_month?: number }).expected_days_month || ''),
        work_start: ((l as { work_start?: string }).work_start || '').slice(0, 5),
        work_end: ((l as { work_end?: string }).work_end || '').slice(0, 5),
        break_minutes: String((l as { break_minutes?: number }).break_minutes || ''),
        // Sem horas por visita e com total no mês = combinado pelo total do mês
        horas_modo: !Number(l.weekly_hours_quota) && Number((l as { monthly_hours_quota?: number }).monthly_hours_quota) > 0 ? 'mes' : 'visita',
        horas_mes: String((l as { monthly_hours_quota?: number }).monthly_hours_quota || ''),
      })
  }

  // Contrato, dia de pagamento e horário são do vínculo de consultor fixo
  // inteiro — ficam iguais em todos os clientes dele (o login do portal olha
  // o contrato cliente a cliente, por isso vai em todos).
  const campoFixo = <T,>(l: unknown, k: string) => (l as Record<string, T | undefined>)[k]
  const contratoDoFixo = grupoFixo.map(l => campoFixo<string>(l, 'contract_file_url')).find(Boolean) || null
  const diaPagtoFixo = (principalDoFixo?.payment_dates || []).map(d => Number(d.day_of_month)).sort((a, b) => b - a)[0] || null
  const horarioDoCliente = (l: unknown) => {
    const i = (campoFixo<string>(l, 'work_start') || '').slice(0, 5), f = (campoFixo<string>(l, 'work_end') || '').slice(0, 5)
    return i && f ? { inicio: i, fim: f, intervalo: Number(campoFixo<number>(l, 'break_minutes')) || 0 } : null
  }
  const chaveHorario = (h: { inicio: string; fim: string; intervalo: number } | null) => h ? `${h.inicio}|${h.fim}|${h.intervalo}` : ''
  // Horário padrão = o que a maioria dos clientes tem
  const horarioPadraoFixo = (() => {
    const cont = new Map<string, number>()
    for (const l of grupoFixo) { const k = chaveHorario(horarioDoCliente(l)); if (k) cont.set(k, (cont.get(k) || 0) + 1) }
    const top = [...cont.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    if (!top) return null
    const [inicio, fim, intervalo] = top.split('|')
    return { inicio, fim, intervalo: Number(intervalo) || 0 }
  })()
  const [editandoHorarioFixo, setEditandoHorarioFixo] = useState<{ inicio: string; fim: string; intervalo: string } | null>(null)
  const [clienteAbertoNoFixo, setClienteAbertoNoFixo] = useState<string | null>(null)
  const [enviandoContratoFixo, setEnviandoContratoFixo] = useState(false)
  const contratoFixoRef = useRef<HTMLInputElement>(null)

  const anexarContratoDoFixo = async (file: File) => {
    setEnviandoContratoFixo(true)
    try {
      const path = `employees/${id}/consultor_fixo_${Date.now()}.pdf`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, file, { upsert: true })
      if (upErr) throw upErr
      const { error } = await supabase.from('employee_client_links').update({ contract_file_url: path }).in('id', grupoFixo.map(l => l.id))
      if (error) throw error
      // Também fica na aba Documentos
      const docName = 'Contrato assinado — Consultor fixo'
      const { data: doc } = await supabase.from('employee_documents').select('id').eq('employee_id', id).eq('name', docName).limit(1)
      if (doc?.[0]) await supabase.from('employee_documents').update({ file_url: path, status: 'Entregue' }).eq('id', doc[0].id)
      else await supabase.from('employee_documents').insert({ employee_id: id, name: docName, status: 'Entregue', file_url: path })
      toast.success('Contrato anexado ao consultor fixo')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
    } catch (e) {
      toast.error('Não consegui anexar: ' + (e as Error).message)
    } finally {
      setEnviandoContratoFixo(false)
    }
  }

  const salvarDiaPagtoFixo = useMutation({
    mutationFn: async (dia: number) => {
      const ids = grupoFixo.map(l => l.id)
      const { error } = await supabase.from('employee_payment_dates').delete().in('link_id', ids)
      if (error) throw error
      const { error: e2 } = await supabase.from('employee_payment_dates').insert(grupoFixo.map(l => ({
        link_id: l.id, day_of_month: dia, amount: l.id === principalDoFixo?.id && salarioDoFixo > 0 ? salarioDoFixo : null,
      })))
      if (e2) throw e2
    },
    onSuccess: () => { toast.success('Dia de pagamento atualizado'); qc.invalidateQueries({ queryKey: ['employee-links', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Muda o horário padrão: vale para os clientes que estavam no padrão (ou sem
  // horário). Quem tem horário próprio continua com o dele.
  const salvarHorarioPadrao = useMutation({
    mutationFn: async (h: { inicio: string; fim: string; intervalo: string }) => {
      if (!h.inicio || !h.fim) throw new Error('Informe entrada e saída')
      const antigo = chaveHorario(horarioPadraoFixo)
      const ids = grupoFixo.filter(l => { const k = chaveHorario(horarioDoCliente(l)); return !k || k === antigo }).map(l => l.id)
      const { error } = await supabase.from('employee_client_links')
        .update({ work_start: h.inicio, work_end: h.fim, break_minutes: Number(h.intervalo) || null }).in('id', ids)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Horário padrão atualizado'); setEditandoHorarioFixo(null); qc.invalidateQueries({ queryKey: ['employee-links', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Adicionar cliente ao consultor fixo: só o cliente e o combinado dele. O resto
  // (salário, contrato, dia de pagamento, quem monta a agenda, horário padrão)
  // já é do contrato dela. Não passa pelo formulário de vínculo novo.
  type NovoClienteFixo = { client_id: string; frequencia: string; horas: string; inicio: string; fim: string; horarioProprio: boolean; desde: string }
  const [novoClienteFixo, setNovoClienteFixo] = useState<NovoClienteFixo | null>(null)
  const adicionarClienteAoFixo = () => setNovoClienteFixo({
    client_id: '', frequencia: 'Semanal', horas: '', horarioProprio: false, desde: hojeISO(),
    inicio: horarioPadraoFixo?.inicio || '', fim: horarioPadraoFixo?.fim || '',
  })
  const salvarClienteNoFixo = useMutation({
    mutationFn: async (n: NovoClienteFixo) => {
      if (!n.client_id) throw new Error('Escolha o cliente')
      if (!principalDoFixo) throw new Error('Consultor fixo não encontrado')
      if (grupoFixo.some(l => l.client_id === n.client_id)) throw new Error('Esse cliente já está no contrato dela')
      const horas = Number(String(n.horas).replace(',', '.')) || null
      const mult = n.frequencia === 'Mensal' ? 1 : n.frequencia === 'Quinzenal' ? 2 : n.frequencia === 'Semanal' ? 4 : 0
      const horario = n.horarioProprio
        ? (n.inicio && n.fim ? { work_start: n.inicio, work_end: n.fim } : {})
        : horarioPadraoFixo ? { work_start: horarioPadraoFixo.inicio, work_end: horarioPadraoFixo.fim, ...(horarioPadraoFixo.intervalo ? { break_minutes: horarioPadraoFixo.intervalo } : {}) } : {}
      const { data: novo, error } = await supabase.from('employee_client_links').insert({
        employee_id: id,
        client_id: n.client_id,
        service_type: 'Consultoria',
        coverage_type: 'Consultoria',
        pay_mode: 'salario_fixo',
        is_temporary: false,
        agenda_mode: campoFixo<string>(principalDoFixo, 'agenda_mode') || 'gestor',
        contract_required: false,
        contract_file_url: contratoDoFixo,
        start_date: n.desde || hojeISO(),
        monthly_amount: null,
        visit_frequency: n.frequencia,
        weekly_hours_quota: horas,
        monthly_hours_quota: horas && mult ? horas * mult : null,
        ...horario,
      }).select('id').single()
      if (error) throw error
      if (novo?.id) {
        await supabase.from('employee_payment_dates').insert({ link_id: novo.id, day_of_month: diaPagtoFixo || 20 })
      }
    },
    onSuccess: () => {
      toast.success('Cliente adicionado ao consultor fixo')
      setNovoClienteFixo(null)
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const removeLink = useMutation({
    mutationFn: async (linkId: string) => {
      const link = (links || []).find(l => l.id === linkId) as { client_id?: string } | undefined

      // Sem client_id não dá pra saber se há histórico. Na dúvida, encerra:
      // encerrar por engano se desfaz, apagar histórico não.
      let temVisitas = 1
      if (link?.client_id) {
        const { count, error: vErr } = await supabase.from('nutritionist_visits')
          .select('id', { count: 'exact', head: true })
          .eq('employee_id', id).eq('client_id', link.client_id)
        if (vErr) throw vErr
        temVisitas = count || 0
      }
      const { count: pagCount, error: pErr } = await supabase.from('payments')
        .select('id', { count: 'exact', head: true })
        .eq('link_id', linkId)
      if (pErr) throw pErr
      const temPagamentos = pagCount || 0

      if (temVisitas > 0 || temPagamentos > 0) {
        // Tem visita ou pagamento: não apaga. Encerrar é pela janela "Encerrar
        // contrato", que registra a data real, o motivo e o distrato.
        throw new Error('Este vínculo tem visitas ou pagamentos e não pode ser apagado. Use "Encerrar contrato".')
      }

      // Só depois de saber que pode apagar: antes o salário do consultor fixo
      // mudava de cliente mesmo quando o apagar era recusado logo abaixo
      await passarSalarioDoFixo(linkId)
      // Semanas a pagar da ajuda deste vínculo ficariam soltas, sem contrato
      // (antes passava a data "0000-01-01", que o banco recusa, e o apagar travava)
      const { error: eSem } = await supabase.from('ajudas_custo').delete().eq('link_id', linkId).eq('status', 'Pendente')
      if (eSem && !/link_id/.test(eSem.message)) throw new Error(eSem.message)
      const { error } = await supabase.from('employee_client_links').delete().eq('id', linkId)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Vínculo removido — não tinha visita nem pagamento registrado.')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      qc.invalidateQueries({ queryKey: ['employees'] })
      setConfirmRemoveLinkId(null)
    },
    onError: (e: Error) => { toast.error(e.message); setConfirmRemoveLinkId(null) },
  })

  // Desfazer um encerramento (feito por engano): volta a valer. Nada foi apagado
  // no encerramento, então não há nada para recuperar além das datas.
  const desfazerEncerramento = useMutation({
    mutationFn: async (linkId: string) => {
      const l = (links || []).find(x => x.id === linkId) as { service_type?: string } | undefined
      const ok = await confirmar({
        titulo: 'Desfazer o encerramento?',
        texto: ehTemporario(l as { service_type?: string; is_temporary?: boolean })
          ? 'O vínculo volta a valer sem data de fim. Confira depois a data de fim dele.'
          : 'O vínculo volta a valer, sem data de fim. O motivo e o distrato registrados são apagados do vínculo.',
        confirmar: 'Desfazer',
      })
      if (!ok) return false
      const { error } = await supabase.from('employee_client_links').update({
        contract_end_date: null, ended_at: null, ended_by: null, end_initiated_by: null,
        end_reason: null, end_document_url: null, end_fine_amount: null, end_fine_description: null,
      }).eq('id', linkId)
      if (error) {
        // Sem a migração 057 as colunas novas não existem: desfaz só a data
        if (/ended_at|end_|column/i.test(error.message)) {
          const { error: e2 } = await supabase.from('employee_client_links').update({ contract_end_date: null }).eq('id', linkId)
          if (e2) throw e2
          return true
        }
        throw error
      }
      return true
    },
    onSuccess: (ok) => {
      if (!ok) return
      toast.success('Encerramento desfeito — o vínculo voltou a valer')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      qc.invalidateQueries({ queryKey: ['employees'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const updateLinkValues = useMutation({
    mutationFn: async (vals: EditLinkState) => {
      // Quem é pago POR VISITA: consultoria e freela de auditoria. Os dois
      // guardam o valor da vistoria por unidade. Amarrar isso só a "Consultoria"
      // fazia a troca de grupo zerar os valores do freela.
      const consultSalario = vals.serviceType === 'ConsultoriaSalario'
      const isConsult = vals.serviceType === 'Consultoria' || consultSalario
        || (vals.serviceType === 'Volante' && vals.units.some(u => Number(u.visit_rate) > 0))
      // Salário (fixo ou consultoria) precisa de dia de pagamento. Antes, salvar sem
      // nenhum marcado apagava os dias e o pagamento caía no dia 5 ("avulsos") calado.
      const diasDasDatas = !isConsult && vals.parcelas?.length ? [...new Set(vals.parcelas.map(p => Number(p.data.slice(8, 10))).filter(Boolean))] : null
      if ((!isConsult || consultSalario) && !diasDasDatas && !vals.payDays.map(Number).some(d => [8, 15, 20].includes(d))) {
        throw new Error('Escolha o dia de pagamento (8, 15 ou 20) — sem ele o pagamento sai do dia certo.')
      }
      // Dias de pagamento (pedido de 16/10/2026): fixo recebe uma vez só (8, 15 ou 20);
      // só a consultoria tem a opção de receber duas vezes, e aí é dia 8 e dia 20.
      const diasMarcados = [...new Set(vals.payDays.map(Number).filter(d => [8, 15, 20].includes(d)))].sort((a, b) => a - b)
      if (!isConsult && !diasDasDatas && diasMarcados.length > 1) {
        throw new Error('Fixo recebe uma vez por mês: marque só um dia (8, 15 ou 20). Receber duas vezes (8 e 20) é só para consultoria.')
      }
      if (consultSalario && !diasDasDatas && diasMarcados.length > 1 && diasMarcados.join() !== '8,20') {
        throw new Error('Com dois dias de pagamento, só pode ser dia 8 e dia 20.')
      }
      let monthly: number | null = null
      let linkUnits: unknown = null
      // Declarado FORA do bloco: a cota de horas mais abaixo também usa.
      // "Em aberto" (Avulso) não tem cadência, então multiplicador 0 — sem
      // previsão mensal e sem cota, o valor sai só do que for registrado.
      const freqMultiplier = vals.visit_frequency === 'Avulso' ? 0
        : vals.visit_frequency === 'Mensal' ? 1
        : vals.visit_frequency === 'Quinzenal' ? 2 : 4
      if (isConsult) {
        // Descarta unidades "fantasma" — que ficaram no vínculo mas não existem mais na lista atual do cliente
        const validUnitIds = new Set((editClientUnits || []).map(u => u.id))
        const activeUnits = vals.units.filter(u => u.visit_rate && (validUnitIds.size === 0 || validUnitIds.has(u.unit_id)))
        linkUnits = activeUnits.map(u => ({ unit_id: u.unit_id, unit_name: u.unit_name, visit_rate: Number(u.visit_rate) }))
        const avgRate = activeUnits.length ? activeUnits.reduce((s, u) => s + Number(u.visit_rate), 0) / activeUnits.length : 0
        monthly = consultSalario
          ? (vals.monthly_amount ? Number(vals.monthly_amount) : null)
          : avgRate > 0 && freqMultiplier > 0 ? Math.round(avgRate * freqMultiplier * 100) / 100 : null
      } else if (!isConsult && vals.parcelas?.length && vals.contract_end_date) {
        // Datas combinadas: o salário sai das datas (base de faltas e dia extra)
        monthly = mensalDasParcelas(vals.parcelas, vals.start_date || hojeISO(), vals.contract_end_date)
      } else {
        monthly = vals.monthly_amount ? Number(vals.monthly_amount) : null
      }
      // Grupo da folha. Freela guarda em coverage_type se é por visita
      // (consultoria) ou por diária — é o que decide como ele é pago.
      // Freela acabou (migração 058): 'Diaria' = Fixo pago por diária
      const ehDiaria = vals.serviceType === 'Diaria' || (vals.serviceType === 'Volante' && !isConsult)
      const tipoFinal = isConsult ? 'Consultoria' : 'Fixo'
      const mensalParaDiaria = !isConsult && monthly ? Math.round((monthly / 30) * 100) / 100 : undefined

      const atualizacao: Record<string, unknown> = {
        service_type: tipoFinal,
        coverage_type: null,
        pay_mode: consultSalario ? 'salario_fixo' : ehDiaria ? 'diaria' : 'mensal',
        daily_rate: mensalParaDiaria,
        monthly_amount: monthly,
        cost_assistance: vals.cost_assistance ? Number(vals.cost_assistance) : 0,
        // Semanal = sai toda segunda na Ajuda de custo; mensal = junto com o salário (085)
        cost_assistance_periodo: Number(vals.cost_assistance) > 0 ? vals.ajuda_periodo : 'mes',
        link_units: linkUnits,
        visit_frequency: isConsult ? (vals.visit_frequency || 'Semanal') : undefined,
        weekly_hours_quota: isConsult ? (vals.horas_modo !== 'mes' && vals.weekly_hours ? Number(vals.weekly_hours) : null) : undefined,
        // Cota de horas no mês só existe com frequência definida. "Em aberto"
        // não tem quantas visitas terá, então não há cota a cobrar.
        // Semanal com mais de uma visita por semana: horas por visita × visitas × 4
        // (antes ignorava as visitas por semana e metade das visitas de quem vai
        // 2x/semana caía em "aguardando aprovação")
        monthly_hours_quota: isConsult
          ? vals.horas_modo === 'mes' ? (Number(vals.horas_mes) || null)
          : (vals.weekly_hours && freqMultiplier > 0
              ? Number(vals.weekly_hours) * freqMultiplier * (vals.visit_frequency === 'Semanal' ? (Number(vals.visits_per_week) || 1) : 1)
              : null)
          : undefined,
        // Regras do combinado: quantas visitas por semana e se paga além disso
        visits_per_week: isConsult ? (vals.visits_per_week ? Number(vals.visits_per_week) : null) : undefined,
        // Escala (Fixo) — portal usa para cobrar dias e calcular hora extra
        work_schedule_type: !isConsult ? (vals.work_schedule_type || null) : undefined,
        daily_hours: !isConsult ? (vals.work_schedule_type !== 'horas' && vals.daily_hours ? Number(vals.daily_hours) : null) : undefined,
        days_off: !isConsult ? (vals.work_schedule_type !== 'horas' && vals.days_off.length ? vals.days_off : null) : undefined,
        schedule_anchor_date: !isConsult ? (vals.work_schedule_type === '12x36' && vals.schedule_anchor_date ? vals.schedule_anchor_date : null) : undefined,
        // Vazio não apaga: o vínculo sempre tem início (o vincular grava hoje se ninguém escolher)
        start_date: vals.start_date || undefined,
        pay_full_salary: !isConsult ? vals.pay_full_salary : undefined,
        expected_days_month: !isConsult ? (vals.expected_days_month ? Number(vals.expected_days_month) : null) : undefined,
      }
      // Datas combinadas (089): só mexe na coluna se tem lista agora ou tinha antes
      const linkAntes = (links || []).find(l => l.id === vals.linkId) as { parcelas?: unknown[] | null; paga_ao_concluir?: boolean } | undefined
      const tinhaDatas = !!linkAntes?.parcelas?.length
      const datasAgora = !isConsult && vals.parcelas ? ordenarParcelas(vals.parcelas) : null
      if (datasAgora) {
        const prob = problemasDasParcelas(datasAgora, vals.contract_end_date || null)
        if (!datasAgora.length || prob.length) throw new Error('Datas de pagamento: ' + (prob[0] || 'adicione pelo menos uma data.'))
        if (vals.ajuda_periodo === 'mes' && Number(vals.cost_assistance) > 0) throw new Error('Com datas combinadas a ajuda de custo é semanal. A mensal some no valor das datas.')
      }
      if (datasAgora || tinhaDatas) atualizacao.parcelas = datasAgora
      // Horas por semana (091): só mexe na coluna se usa agora ou usava antes
      const usavaHoras = Number((linkAntes as { horas_semana?: number } | undefined)?.horas_semana) > 0
      if (!isConsult && vals.work_schedule_type === 'horas') {
        if (!(Number(vals.horas_semana) > 0)) throw new Error('Informe quantas horas por semana.')
        atualizacao.horas_semana = Number(vals.horas_semana)
      } else if (usavaHoras) atualizacao.horas_semana = null
      // A caixinha antiga (088) vira a lista: desliga para não valer duas regras
      if (linkAntes?.paga_ao_concluir) atualizacao.paga_ao_concluir = false
      // Horário definido (Fixo / consultoria com salário). Só vai no update quando
      // há algo a gravar ou apagar — antes da migração 067 a coluna não existe.
      const antes = (links || []).find(l => l.id === vals.linkId) as { work_start?: string; break_minutes?: number } | undefined
      const horarioOk = !!(vals.work_start && vals.work_end)
      if ((!isConsult || consultSalario) && (horarioOk || !!antes?.work_start)) {
        atualizacao.work_start = horarioOk ? vals.work_start : null
        atualizacao.work_end = horarioOk ? vals.work_end : null
      }
      if ((!isConsult || consultSalario) && (Number(vals.break_minutes) > 0 || !!antes?.break_minutes)) {
        atualizacao.break_minutes = Number(vals.break_minutes) > 0 ? Number(vals.break_minutes) : null
      }
      let { error } = await supabase.from('employee_client_links').update(atualizacao).eq('id', vals.linkId)
      if (error && /work_start|work_end|break_minutes/.test(error.message)) throw new Error('Falta rodar a migração 067 no Supabase para gravar o horário.')
      if (error && /cost_assistance_periodo/.test(error.message)) throw new Error('Rode a migração 085 para usar ajuda de custo semanal.')
      if (error && /parcelas/.test(error.message)) throw new Error('Rode a migração 089 no Supabase para usar datas de pagamento combinadas.')
      if (error && /horas_semana/.test(error.message)) throw new Error('Rode a migração 091 no Supabase para usar horas por semana.')
      // Migração 058 ainda não rodada: diária volta a ser gravada como Volante
      if (error && consultSalario && /pay_mode|check/i.test(error.message)) throw new Error('Falta rodar a migração 060 no Supabase para usar consultoria com salário fixo.')
      if (error && /pay_mode/i.test(error.message)) {
        const { pay_mode: _p, ...antigo } = atualizacao
        ;({ error } = await supabase.from('employee_client_links').update(
          ehDiaria ? { ...antigo, service_type: 'Volante', coverage_type: 'Fixo' } : antigo
        ).eq('id', vals.linkId))
      }
      if (error) throw error

      // Consultoria por visita: dia 8 e 20. Salário (fixo ou consultoria): 8, 15 ou 20
      const allowedDays = isConsult && !consultSalario ? [8, 20] : diasDasDatas || vals.payDays.map(d => Number(d)).filter(d => [8, 15, 20].includes(d))
      const cleanDays = [...new Set(allowedDays)]
      const { error: eDel } = await supabase.from('employee_payment_dates').delete().eq('link_id', vals.linkId)
      if (eDel) throw new Error('Os valores foram salvos, mas os dias de pagamento não: ' + eDel.message)
      if (cleanDays.length) {
        const perDate = monthly != null ? Math.round((monthly / cleanDays.length) * 100) / 100 : null
        const { error: eIns } = await supabase.from('employee_payment_dates').insert(
          cleanDays.map(d => ({ link_id: vals.linkId, day_of_month: d, amount: perDate }))
        )
        // Sem isso o vínculo ficava sem dia de pagamento e ninguém sabia
        if (eIns) throw new Error('Os dias de pagamento não foram salvos — abra o vínculo e salve de novo: ' + eIns.message)
      }
      // Ajuda semanal mudou (valor, ou virou mensal/zero): ajusta as segundas a pagar daqui pra frente
      const valorAjuda = Number(vals.cost_assistance) || 0
      const antigoAjuda = Number(((links || []).find(l => l.id === vals.linkId) as { cost_assistance?: number } | undefined)?.cost_assistance) || 0
      await ajustarSemanasDoContrato([vals.linkId], valorAjuda > 0 && vals.ajuda_periodo === 'semana' ? valorAjuda : null, antigoAjuda > 0 ? antigoAjuda : undefined)
      // Início mudou para depois: semanas antes dele não são devidas
      if (vals.start_date) await limparSemanasForaDoContrato(vals.linkId, vals.start_date, null)
    },
    onSuccess: () => {
      toast.success('Valores atualizados!')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      setEditLinkValues(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const uploadLinkContract = async (linkId: string, file: File) => {
    setUploadingLinkId(linkId)
    try {
      const path = `employees/${id}/${linkId}_${Date.now()}.pdf`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, file, { upsert: true })
      if (upErr) throw upErr
      const { error: updErr } = await supabase.from('employee_client_links').update({ contract_file_url: path }).eq('id', linkId)
      if (updErr) throw updErr

      // Também registra o contrato na aba Documentos do colaborador
      const link = links?.find(l => l.id === linkId)
      const clientName = (link as { client?: { name?: string } } | undefined)?.client?.name
      const docName = `Contrato assinado${clientName ? ' — ' + clientName : ''}`
      const { data: existingDocs } = await supabase.from('employee_documents')
        .select('id').eq('employee_id', id).eq('name', docName).limit(1)
      if (existingDocs?.[0]) {
        await supabase.from('employee_documents').update({ file_url: path, status: 'Entregue' }).eq('id', existingDocs[0].id)
      } else {
        await supabase.from('employee_documents').insert({ employee_id: id, name: docName, status: 'Entregue', file_url: path })
      }

      // Fecha o ciclo da vaga. Sem isto o candidato ficava eternamente em
      // "Em contrato" e o painel acusava "não devolveu o contrato assinado",
      // mesmo com o contrato anexado aqui.
      const vacancyId = (link as { vacancy_id?: string } | undefined)?.vacancy_id
      if (vacancyId) {
        await supabase.from('vacancy_interests')
          .update({ status: 'Contratado', hired_at: new Date().toISOString(), employee_id: id })
          .eq('vacancy_id', vacancyId).eq('status', 'Em contrato')
      } else {
        // Vínculo sem vaga: destrava qualquer interesse pendente desta pessoa
        await supabase.from('vacancy_interests')
          .update({ status: 'Contratado', hired_at: new Date().toISOString() })
          .eq('employee_id', id).eq('status', 'Em contrato')
      }

      toast.success('Contrato anexado! Também salvo em Documentos.')
      qc.invalidateQueries({ queryKey: ['employee-links', id] })
      qc.invalidateQueries({ queryKey: ['employee-docs', id] })
      qc.invalidateQueries({ queryKey: ['dashboard-pending-contract-interests'] })
    } catch (e: unknown) {
      toast.error((e as Error).message)
    } finally {
      setUploadingLinkId(null)
    }
  }

  // ── Expenses ──────────────────────────────────────────────────────────────
  const [showExpForm, setShowExpForm] = useState(false)
  const [expForm, setExpForm] = useState({ description: '', amount: '', category: 'Reembolso', notes: '' })
  const expReceiptRef = useRef<HTMLInputElement>(null)
  const [uploadingExpId, setUploadingExpId] = useState<string | null>(null)
  const [pendingExpUpload, setPendingExpUpload] = useState<string | null>(null)

  const { data: expenses } = useQuery({
    queryKey: ['employee-expenses', id, payMonth],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_expenses')
        .select('*')
        .eq('employee_id', id)
        .eq('reference_month', payMonth)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const addExpense = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('employee_expenses').insert({
        employee_id: id,
        description: expForm.description,
        amount: Number(expForm.amount),
        category: expForm.category,
        notes: expForm.notes || null,
        reference_month: payMonth,
        // Lançado pelo RH já nasce aprovado. Sem isto caía no padrão do banco
        // ("pendente") e ficava fora do pagamento sem ninguém perceber.
        status: 'aprovado',
        reviewed_at: new Date().toISOString(),
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Gasto registrado!')
      qc.invalidateQueries({ queryKey: ['employee-expenses', id, payMonth] })
      setShowExpForm(false)
      setExpForm({ description: '', amount: '', category: 'Reembolso', notes: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const uploadExpReceipt = async (expId: string, file: File) => {
    setUploadingExpId(expId)
    try {
      const ext = file.name.split('.').pop()
      const path = `receipts/${id}/${expId}.${ext}`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, file, { upsert: true })
      if (upErr) { toast.error('Erro ao enviar: ' + upErr.message); return }
      await supabase.from('employee_expenses').update({ receipt_url: path }).eq('id', expId)
      qc.invalidateQueries({ queryKey: ['employee-expenses', id, payMonth] })
      toast.success('Comprovante enviado!')
    } finally {
      setUploadingExpId(null)
      setPendingExpUpload(null)
    }
  }

  const saveContractEndDate = async (linkId: string, date: string) => {
    const inicio = ((links || []).find(l => l.id === linkId) as { start_date?: string } | undefined)?.start_date
    if (date && inicio && date < inicio) { toast.error('O vencimento não pode ser antes do início (' + formatDate(inicio) + ').'); return }
    const { error } = await supabase.from('employee_client_links').update({ contract_end_date: date || null }).eq('id', linkId)
    if (error) { toast.error(error.message); return }
    try { await limparSemanasForaDoContrato(linkId, null, date || null) } catch (e) { toast.error('Data salva, mas a ajuda semanal depois dela não saiu: ' + (e as Error).message) }
    toast.success('Data salva!'); qc.invalidateQueries({ queryKey: ['employee-links', id] }); setEditContractDate(null)
  }

  // Reabre só a folha, até a data (inclusive). Não mexe no fim do contrato.
  // Passou o dia, o portal esconde sozinho.
  const savePontoLiberado = async (linkId: string, date: string) => {
    const { error } = await supabase.from('employee_client_links').update({ ponto_liberado_ate: date || null }).eq('id', linkId)
    if (error) {
      toast.error(/ponto_liberado_ate/.test(error.message) ? 'Rode a migração 119 no Supabase antes de liberar o ponto.' : error.message)
      return
    }
    toast.success(date ? `Ponto liberado até ${formatDate(date)}` : 'Liberação do ponto removida')
    qc.invalidateQueries({ queryKey: ['employee-links', id] })
    setEditPontoLiberado(null)
  }

  const generatePayChecks = useMutation({
    mutationFn: async () => {
      if (!links?.length) return
      const records = links.flatMap(l => (l.payment_dates ?? []).map(d => ({
        payment_date_id: d.id,
        reference_month: payMonth,
        paid: false,
      })))
      if (!records.length) { toast('Nenhuma data de pagamento cadastrada'); return }
      const { error } = await supabase.from('employee_payment_checks').upsert(records, { onConflict: 'payment_date_id,reference_month' })
      if (error) throw error
    },
    onSuccess: () => { toast.success('Checklist gerado!'); qc.invalidateQueries({ queryKey: ['pay-checks', id, payMonth] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const togglePaid = useMutation({
    mutationFn: async ({ checkId, paid }: { checkId: string; paid: boolean }) => {
      const { error } = await supabase.from('employee_payment_checks').update({ paid }).eq('id', checkId)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pay-checks', id, payMonth] }),
    onError: (e: Error) => toast.error(e.message),
  })

  if (!employee) return <SkeletonDetail />

  const linkedClientIds = new Set(links?.map(l => l.client_id) ?? [])
  const availableClients = allClients?.filter(c => !linkedClientIds.has(c.id)) ?? []

  const paidCount = payChecks?.filter(c => c.paid).length ?? 0
  const totalCount = payChecks?.length ?? 0
  const totalAmount = payChecks?.filter(c => c.paid).reduce((s, c) => s + (c.payment_date?.amount ?? 0), 0) ?? 0

  // ── Faixa de destaques do topo (repaginação 12/2026) ──
  // Só o que a ficha já sabe: onde atua hoje, o dia de pagamento combinado
  // (o mesmo do cartão do vínculo), a admissão e o que está pendente.
  const ativosTopo = (links || []).filter(l => vinculoAtivo(l, hojeStr))
  const clientesTopo = [...new Set(ativosTopo.map(l => (l.client as { name?: string } | undefined)?.name).filter(Boolean) as string[])]
  const tiposTopo = [...new Set(ativosTopo.map(l => rotuloDoVinculo(l)))]
  const diasPagtoTopo = [...new Set(ativosTopo.flatMap(l => {
    const ehConsultL = l.service_type === 'Consultoria'
      || (l.service_type === 'Volante' && (l as { coverage_type?: string }).coverage_type === 'Consultoria')
    if (ehConsultL && (l as { pay_mode?: string }).pay_mode !== 'salario_fixo') return [8, 20]
    return (l.payment_dates || []).map(d => Number(d.day_of_month))
  }))].filter(n => n > 0).sort((a, b) => a - b)
  const datasCombinadasTopo = ativosTopo.some(l => parcelasDoVinculo(l as Parameters<typeof parcelasDoVinculo>[0], 15).length > 0)
  const juntarE = (xs: (string | number)[]) => xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`
  const docsPendentesTopo = (docs || []).filter(d => d.status === 'Pendente').length
  const contratosPendentesTopo = (links || []).filter(l => pendenciaDeContrato(
    { ...(l as unknown as AvisoContrato), employee: { status: (employee as { status?: string }).status } }, hojeStr)).length
  const salarioNoGrupoTopo = (links || []).some(o => salarioConsultoria(o as VinculoCadastro) && Number(o.monthly_amount) > 0 && vinculoAtivo(o, hojeStr))
  const vinculosIncompletosTopo = (links || []).filter(l => !ehTemporario(l) && !vinculoEncerrado(l, hojeStr)
    && pendenciasDoVinculo(l as VinculoCadastro, {
      unidadesComValor: (((l.client as { client_units?: { visit_rate?: number | null }[] } | undefined)?.client_units) || []).some(u => Number(u.visit_rate) > 0),
      salarioNoGrupo: salarioNoGrupoTopo,
    }).length > 0).length
  const totalPendTopo = docsPendentesTopo + contratosPendentesTopo + vinculosIncompletosTopo
  const partesPendTopo = [
    contratosPendentesTopo > 0 && `${contratosPendentesTopo} contrato${contratosPendentesTopo > 1 ? 's' : ''} sem anexo`,
    vinculosIncompletosTopo > 0 && `${vinculosIncompletosTopo} vínculo${vinculosIncompletosTopo > 1 ? 's' : ''} incompleto${vinculosIncompletosTopo > 1 ? 's' : ''}`,
    docsPendentesTopo > 0 && `${docsPendentesTopo} documento${docsPendentesTopo > 1 ? 's' : ''}`,
  ].filter(Boolean) as string[]
  const favorito = !!(employee as { is_favorite?: boolean }).is_favorite
  const tomStatus: Tom = employee.status === 'Ativo' ? 'today' : employee.status === 'Inativo' ? 'muted' : 'attention'
  const avatarTopo = (
    <div className={`w-14 h-14 rounded-full flex items-center justify-center font-semibold text-lg flex-shrink-0 ${corDoAvatar(employee.full_name)}`}>
      {getInitials(employee.full_name)}
    </div>
  )

  const liberacaoDoPonto = (linkId: string, ate?: string | null) => {
    const diaAte = ate ? String(ate).slice(0, 10) : ''
    const vale = !!diaAte && diaAte >= hojeStr
    const editando = editPontoLiberado?.linkId === linkId
    return (
      <div className="basis-full flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {editando ? (
          <>
            <label className="text-[13px] text-ink-700" htmlFor={`ponto-${linkId}`}>Ponto liberado até</label>
            <input id={`ponto-${linkId}`} type="date" className="input w-auto py-1" aria-label="Ponto liberado até"
              value={editPontoLiberado.date}
              onChange={e => setEditPontoLiberado({ linkId, date: e.target.value })} />
            <button type="button" className="btn-primary btn-sm" disabled={!editPontoLiberado.date} onClick={() => savePontoLiberado(linkId, editPontoLiberado.date)}>Salvar</button>
            {diaAte && <button type="button" className="btn-ghost btn-sm" onClick={() => savePontoLiberado(linkId, '')}>Tirar</button>}
            <button type="button" className="btn-icon" aria-label="Cancelar" title="Cancelar" onClick={() => setEditPontoLiberado(null)}><X size={16} strokeWidth={1.75} /></button>
            <p className="basis-full text-xs text-ink-500 leading-snug">A folha volta a aparecer até este dia, inclusive. Ela só lança dias até o fim do contrato. No dia seguinte, some sozinha. A data do contrato não muda.</p>
          </>
        ) : vale ? (
          <>
            <Pill tom="attention">Ponto liberado até {formatDate(diaAte)}</Pill>
            <button type="button" className="link-action" onClick={() => setEditPontoLiberado({ linkId, date: diaAte })}>alterar</button>
            <button type="button" className="text-[13px] text-ink-500 hover:underline underline-offset-2" onClick={() => savePontoLiberado(linkId, '')}>tirar</button>
          </>
        ) : diaAte ? (
          <>
            <span className="text-[13px] text-ink-500">Liberação do ponto venceu em {formatDate(diaAte)}</span>
            <button type="button" className="link-action" onClick={() => setEditPontoLiberado({ linkId, date: '' })}>liberar de novo</button>
          </>
        ) : (
          <button type="button" className="link-action" title="Mostra a folha de novo por alguns dias, para lançar o que foi trabalhado até o fim do contrato. Não muda a data do contrato."
            onClick={() => setEditPontoLiberado({ linkId, date: '' })}>
            Liberar ponto
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* Topo da ficha: foto, nome, cargo e situação à esquerda; ações à direita */}
      <header className="page-head">
        <div className="min-w-0 flex-1">
          <button onClick={() => navigate(-1)} className="btn-ghost btn-sm -ml-2.5 mb-2"><ArrowLeft size={16} strokeWidth={1.75} />Voltar</button>
          <div className="flex items-center gap-4 min-w-0">
            {employee.photo_url ? (
              <SignedImage value={employee.photo_url} bucket="fotos de funcionários" alt={employee.full_name} className="w-14 h-14 rounded-full object-cover flex-shrink-0"
                fallback={avatarTopo} />
            ) : avatarTopo}
            <div className="min-w-0">
              <h1 className="page-title truncate">{employee.full_name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] leading-5 text-ink-500">
                <span>{employee.role || 'Sem cargo'}</span>
                {employee.crn_number && <span className="tnum">CRN {[employee.crn_number, employee.crn_region].filter(Boolean).join('/')}</span>}
                {/* Status editável: clica na situação e escolhe Ativo / Ocioso / Inativo */}
                <div className="relative">
                  <button onClick={() => setStatusMenuOpen(o => !o)}
                    className="inline-flex items-center gap-1 rounded-md -mx-1.5 px-1.5 py-0.5 hover:bg-ink-100 transition-colors"
                    aria-haspopup="menu" aria-expanded={statusMenuOpen} title="Alterar a situação">
                    <Pill tom={tomStatus}>{employee.status}</Pill>
                    <ChevronDown size={14} strokeWidth={1.75} className="text-ink-400" />
                  </button>
                  {statusMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-20" onClick={() => setStatusMenuOpen(false)} />
                      <div className="absolute z-30 mt-1 left-0 bg-white rounded-xl shadow-lift border border-line p-1 w-48" role="menu">
                        {([['Ativo', 'Ativo', 'Trabalha na empresa'], ['Ocioso', 'Ocioso', 'Ativo, sem vínculo agora'], ['Inativo', 'Inativo', 'Desligado']] as const).map(([s, label, hint]) => (
                          <button key={s} disabled={updateStatus.isPending} role="menuitem"
                            onClick={() => updateStatus.mutate(s)}
                            className={`w-full text-left px-3 py-2 rounded-lg hover:bg-ink-50 transition-colors ${employee.status === s ? 'bg-ink-50' : ''}`}>
                            <span className={`text-sm ${employee.status === s ? 'font-semibold text-ink-900' : 'text-ink-700'}`}>{label}</span>
                            <span className="block text-xs text-ink-500">{hint}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="page-actions">
          {/* Jornada do mês: tudo o que ela registra no portal, pagamentos e reembolsos */}
          <button onClick={() => navigate(`/jornada?pessoa=${id}`)} className="btn-primary"><Timer size={16} strokeWidth={1.75} />Jornada</button>
          <button disabled={gerandoPdf} onClick={async () => {
            setGerandoPdf(true)
            try {
              const { baixarFichaColaborador } = await import('../../lib/fichaColaboradorPdf')
              await baixarFichaColaborador(id!, profile?.full_name)
            } catch (e) { toast.error('Não consegui gerar o PDF: ' + (e as Error).message) } finally { setGerandoPdf(false) }
          }} className="btn-secondary" aria-label="Baixar a ficha em PDF" title="Baixar a ficha em PDF">
            <Download size={16} strokeWidth={1.75} /><span className="hidden sm:inline">{gerandoPdf ? 'Gerando…' : 'PDF'}</span>
          </button>
          <button onClick={() => navigate(`/colaboradores/${id}/editar`)} className="btn-secondary" aria-label="Editar cadastro" title="Editar cadastro">
            <Edit size={16} strokeWidth={1.75} /><span className="hidden sm:inline">Editar</span>
          </button>
          <button
            onClick={() => toggleFavorite.mutate(!favorito)}
            className={`btn-icon ${favorito ? '!text-ink-900' : ''}`}
            aria-label={favorito ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
            aria-pressed={favorito}
            title={favorito ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
          >
            <Star size={18} strokeWidth={1.75} fill={favorito ? 'currentColor' : 'none'} />
          </button>
          <button onClick={() => setConfirmDelete(true)} className="btn-icon hover:!text-red-700" title="Excluir colaborador" aria-label="Excluir colaborador"><Trash2 size={18} strokeWidth={1.75} /></button>
        </div>
      </header>

      {/* Destaques: só o que importa, numa faixa. Zero não aparece. */}
      <Fatos>
        <Fato rotulo="Onde atua"
          valor={!links ? '…' : clientesTopo.length === 0 ? 'Nenhum cliente' : clientesTopo.length === 1 ? clientesTopo[0] : `${clientesTopo.length} clientes`}
          dica={clientesTopo.length > 1 ? clientesTopo.join(', ') : tiposTopo.join(' · ') || undefined}
          tom={links && clientesTopo.length === 0 ? 'muted' : undefined}
          onClick={() => setTab('vinculos')} />
        {diasPagtoTopo.length > 0 && (
          <Fato rotulo="Pagamento" valor={`Dia${diasPagtoTopo.length > 1 ? 's' : ''} ${juntarE(diasPagtoTopo)}`}
            dica={datasCombinadasTopo ? 'datas combinadas' : undefined} />
        )}
        {employee.admission_date && <Fato rotulo="Admissão" valor={formatDate(employee.admission_date)} />}
        {totalPendTopo > 0 && (
          <Fato rotulo="Pendências" valor={totalPendTopo} tom="attention" dica={partesPendTopo.join(' · ')}
            onClick={() => setTab(contratosPendentesTopo + vinculosIncompletosTopo > 0 ? 'vinculos' : 'ficha')} />
        )}
      </Fatos>

      {/* Confirm delete modal — exige PIN */}
      {encerrandoLink && (
        <EncerrarVinculoModal
          vinculo={encerrandoLink}
          employeeId={id!}
          nome={(employee as { full_name?: string })?.full_name || ''}
          onClose={() => setEncerrandoLink(null)}
          onSaved={async () => {
            // Consultor fixo: o salário passa para um cliente que continua
            try { await passarSalarioDoFixo(encerrandoLink.id) } catch (e) { toast.error('Encerrado, mas não consegui passar o salário para outro cliente: ' + (e as Error).message) }
            // Segundas de ajuda depois do último dia saem da aba Ajuda de custo
            const { data: fim } = await supabase.from('employee_client_links').select('contract_end_date').eq('id', encerrandoLink.id).single()
            try { await limparSemanasForaDoContrato(encerrandoLink.id, null, fim?.contract_end_date || null) } catch (e) { toast.error('Encerrado, mas a ajuda semanal depois do último dia não saiu: ' + (e as Error).message) }
            setEncerrandoLink(null)
            qc.invalidateQueries({ queryKey: ['employee-links', id] })
            qc.invalidateQueries({ queryKey: ['employees'] })
            qc.invalidateQueries({ queryKey: ['folha-ponto'] })
          }}
        />
      )}
      <DeletePinModal
        open={confirmDelete}
        title="Excluir colaborador?"
        description={`Remove ${employee.full_name} permanentemente: vínculos, arquivos, histórico e pagamentos.`}
        confirmLabel="Excluir colaborador"
        onConfirmed={() => deleteEmployee.mutateAsync()}
        onClose={() => setConfirmDelete(false)}
      />

      {/* Observações em destaque (094): aparecem em qualquer aba */}
      <FaixaObservacoes employeeId={id!} abrir={() => setTab('observacoes')} />

      {/* Abas principais (8). Documentos virou aba própria (14/10/2026): contrato
          anexado no vínculo cai lá. Agenda junta Agenda + Visitas feitas.
          Quebra linha no celular em vez de esconder. */}
      <div className="tabbar" role="tablist">
        {([
          ['visao', 'Resumo', ['visao']],
          ['ficha', 'Cadastro', ['ficha']],
          ['vinculos', 'Clientes', ['vinculos']],
          ['arquivos', 'Documentos', ['arquivos']],
          ['pagamentos', 'Pagamentos', ['pagamentos']],
          ['agenda', 'Agenda', ['agenda', 'visitas']],
          ['portal', 'Portal', ['portal']],
          ['historico', 'Histórico', ['historico']],
          ['observacoes', 'Observações', ['observacoes']],
        ] as [Tab, string, Tab[]][]).filter(([t]) => t !== 'pagamentos' || vePagamentos).map(([t, rotulo, grupo]) => (
          <button key={t} onClick={() => setTab(t)}
            role="tab" aria-selected={grupo.includes(tab)}
            className={`tab ${grupo.includes(tab) ? 'tab-on' : ''}`}>
            {rotulo}
            {t === 'observacoes' && observacoes?.length ? <span className="seg-count">{observacoes.length}</span> : null}
          </button>
        ))}
      </div>

      {/* Sub-abas dos grupos */}
      {(tab === 'agenda' || tab === 'visitas') && (
        <Segmentos rotulo="Agenda ou visitas feitas" valor={tab}
          opcoes={[{ valor: 'agenda', rotulo: 'Agenda' }, { valor: 'visitas', rotulo: 'Visitas feitas' }]}
          onChange={v => setTab(v)} />
      )}

      {tab === 'observacoes' && <AbaObservacoes employeeId={id!} />}

      {/* VISÃO GERAL */}
      {tab === 'visao' && (
        <VisaoGeral employeeId={id!} employee={employee} links={links ?? []} carregandoVinculos={!links} docs={docs ?? []} />
      )}

      {/* FICHA */}
      {tab === 'ficha' && (() => {
        const emp = employee as { rg?: string; phone?: string; emergency_phone?: string; address_street?: string; address_number?: string; address_neighborhood?: string; address_city?: string; address_zip?: string }
        const pendentesDocs = (docs || []).filter(d => d.status === 'Pendente').length
        return (
        <div className="space-y-5">
          {/* Identificação */}
          <Cartao titulo="Identificação">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              <Par rotulo="CPF">{employee.cpf ? <span className="tnum">{employee.cpf}</span> : <Pill tom="attention">Pendente</Pill>}</Par>
              <Par rotulo="RG"><span className="tnum">{emp.rg || '-'}</span></Par>
              <Par rotulo="Data de nascimento"><span className="tnum">{formatDate(employee.birth_date)}</span></Par>
              <Par rotulo="Admissão"><span className="tnum">{formatDate(employee.admission_date)}</span></Par>
              {employee.status === 'Inativo' && employee.dismissal_date && <>
                <Par rotulo="Data de saída"><span className="tnum">{formatDate(employee.dismissal_date)}</span></Par>
                <Par rotulo="Motivo">{employee.dismissal_reason || '-'}</Par>
              </>}
            </dl>
          </Cartao>

          {/* Contato */}
          <Cartao titulo="Contato">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              <Par rotulo="Telefone"><span className="tnum">{emp.phone || '-'}</span></Par>
              <Par rotulo="WhatsApp">
                {employee.whatsapp ? (
                  <a
                    href={`https://wa.me/55${employee.whatsapp.replace(/\D/g, '')}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 font-medium text-primary-700 hover:underline tnum"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true" className="w-3.5 h-3.5 fill-current flex-shrink-0"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                    {employee.whatsapp}
                  </a>
                ) : '-'}
              </Par>
              <Par rotulo="E-mail" largo>{employee.email || '-'}</Par>
              <Par rotulo="Contato de emergência" largo>
                {emp.emergency_phone ? <span className="tnum">{emp.emergency_phone}</span> : <Pill tom="attention">Não informado</Pill>}
              </Par>
            </dl>
          </Cartao>

          {/* Endereço */}
          <Cartao titulo="Endereço">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              <Par rotulo="Rua / logradouro" largo>
                {[emp.address_street, emp.address_number].filter(Boolean).join(', ') || (employee.address as string) || '-'}
              </Par>
              <Par rotulo="Bairro">{emp.address_neighborhood || '-'}</Par>
              <Par rotulo="Cidade">{emp.address_city || '-'}</Par>
              <Par rotulo="CEP"><span className="tnum">{emp.address_zip || '-'}</span></Par>
            </dl>
          </Cartao>

          {/* Dados bancários */}
          <Cartao titulo="Dados bancários">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              <Par rotulo="Banco">{employee.bank_name || '-'}</Par>
              <Par rotulo="Agência"><span className="tnum">{employee.bank_agency || '-'}</span></Par>
              <Par rotulo="Conta corrente"><span className="tnum">{employee.bank_account || '-'}</span></Par>
              <Par rotulo="Chave PIX"><span className="tnum break-all">{employee.pix || '-'}</span></Par>
            </dl>
          </Cartao>

          {/* Documentos: checklist de entrega (os arquivos ficam na aba Documentos).
              Fica aberto quando há pendência — é o que pede ação. */}
          <Secao titulo="Documentos" aberta={pendentesDocs > 0}
            resumo={pendentesDocs > 0 ? `${pendentesDocs} pendente${pendentesDocs > 1 ? 's' : ''}` : docs?.length ? `${docs.length}` : undefined}>
            {/* Hidden file input for doc uploads */}
            <input
              ref={docFileRef}
              type="file"
              className="hidden"
              accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
              onChange={e => {
                const file = e.target.files?.[0]
                if (file && pendingDocUpload) uploadDocFile(pendingDocUpload, file)
                e.target.value = ''
              }}
            />
            {(docs?.length ?? 0) > 0 && (
              <ul className="-mt-2 divide-y divide-line-soft">
                {docs?.map(d => (
                  <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`dot ${DOC_DOT[d.status as DocStatus] || 'dot-muted'}`} aria-hidden="true" />
                      <span className="text-sm text-ink-900 truncate">{d.name}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {(d as { file_url?: string }).file_url ? (
                        <SignedLink value={(d as { file_url?: string }).file_url} bucket="arquivos" className="btn-icon">
                          <ExternalLink size={16} strokeWidth={1.75} /><span className="sr-only">Abrir {d.name}</span>
                        </SignedLink>
                      ) : null}
                      <button
                        className="btn-icon"
                        title="Enviar arquivo"
                        aria-label={`Enviar arquivo de ${d.name}`}
                        disabled={uploadingDocId === d.id}
                        onClick={() => { setPendingDocUpload(d.id); docFileRef.current?.click() }}
                      >
                        {uploadingDocId === d.id ? <span className="text-xs">…</span> : <Upload size={16} strokeWidth={1.75} />}
                      </button>
                      <select
                        className="input w-auto py-1.5 pl-2.5 pr-8 text-[13px]"
                        aria-label={`Situação de ${d.name}`}
                        value={d.status}
                        onChange={e => updateDoc.mutate({ docId: d.id, status: e.target.value as DocStatus })}
                      >
                        {DOC_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-start gap-2 mt-3">
              <input className="input w-full sm:flex-1 sm:w-auto" placeholder="Nome do documento" aria-label="Nome do documento" value={newDocName} onChange={e => setNewDocName(e.target.value)} />
              <div className="w-full sm:w-auto">
                <input className="input sm:w-40" type="date" aria-label="Validade" title="Validade — deixe vazio se não vence"
                  value={newDocExpires} onChange={e => setNewDocExpires(e.target.value)} />
                <span className="hint">Validade (vazio = não vence)</span>
              </div>
              <button className="btn-secondary" onClick={() => addDoc.mutate()} disabled={!newDocName}><Plus size={16} strokeWidth={1.75} />Adicionar</button>
            </div>
          </Secao>
        </div>
        )
      })()}

      {/* VINCULOS — vincular a um cliente direto, sem passar pelo funil da vaga */}
      {tab === 'vinculos' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="section-title">Vínculos</h2>
            <button className="btn-primary" aria-expanded={showCoverageForm} onClick={() => setShowCoverageForm(v => !v)}>
              <Plus size={16} strokeWidth={1.75} />Vincular
            </button>
          </div>

          {showCoverageForm && (
            <div id="form-vincular" className="card p-4 md:p-5 space-y-4 scroll-mt-4">
              <h3 className="section-title">
                {coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && grupoFixo.length > 0
                  ? 'Adicionar cliente ao consultor fixo' : 'Novo vínculo'}
              </h3>
              {(vincularVagaId || abrirVinculo) && (
                <p className="notice">
                  <span>
                    Contratação concluída — falta o combinado de trabalho. Escolha o cliente e defina
                    aqui os valores, a escala e os dias de pagamento.
                    <strong> Enquanto não salvar, a pessoa não aparece na folha.</strong>
                  </span>
                </p>
              )}

              {/* Fica ou é temporário — decide se o portal esconde o vínculo
                  depois da data fim (temporário) ou mantém pra sempre (fixo). */}
              <div className="rounded-lg border border-line p-3">
                <label className="label ">Esse vínculo é o quê? *</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {([
                    { v: 'permanente', t: 'Fica no cliente', d: 'Ela atende esse cliente daqui pra frente. Aparece sempre no portal dela.' },
                    { v: 'temporario', t: 'Temporário / cobertura', d: 'Com data para acabar. Fixo paga os dias trabalhados × diária; consultoria paga por visita.' },
                  ] as const).map(o => (
                    <button key={o.v} type="button" onClick={() => setCoverageForm(p => ({ ...p, vinculo_tipo: o.v, parcelas: o.v === "permanente" ? p.parcelas : null }))}
                      className={`text-left p-2.5 rounded-lg border-2 transition-colors ${coverageForm.vinculo_tipo === o.v ? 'border-primary-600 bg-primary-50' : 'border-line hover:border-ink-300'}`}>
                      <p className="text-sm font-semibold text-ink-800">{o.t}</p>
                      <p className="text-xs text-ink-500 leading-snug mt-0.5">{o.d}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Quem monta a agenda — escolha obrigatória, define se ela pode
                  marcar dias por conta própria (e receber por eles). */}
              <div className="rounded-lg border border-line p-3">
                <label className="label ">Quem monta os dias? *</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {([
                    { v: 'gestor', t: 'O RH monta', d: 'Você define os dias. Ela não pode adicionar nem remarcar — só cumpre e registra o ponto.' },
                    { v: 'colaborador', t: 'Ela monta', d: 'Ela escolhe os próprios dias no portal, dentro do período combinado.' },
                  ] as const).map(o => (
                    <button key={o.v} type="button" onClick={() => setCoverageForm(p => ({ ...p, agenda_mode: o.v }))}
                      className={`text-left p-2.5 rounded-lg border-2 transition-colors ${coverageForm.agenda_mode === o.v ? 'border-primary-600 bg-primary-50' : 'border-line hover:border-ink-300'}`}>
                      <p className="text-sm font-semibold text-ink-800">{o.t}</p>
                      <p className="text-xs text-ink-500 leading-snug mt-0.5">{o.d}</p>
                    </button>
                  ))}
                </div>
                {!coverageForm.agenda_mode && (
                  <p className="text-xs text-amber-700 mt-1.5">
                    Escolha antes de salvar — é isso que decide se ela pode marcar dias sozinha e receber por eles.
                  </p>
                )}
              </div>

              {/* Tipo */}
              <div>
                <label className="label">Tipo de serviço *</label>
                <div className="flex gap-2">
                  {(['Fixo', 'Consultoria'] as const).map(t => (
                    <button key={t} type="button"
                      className={`flex-1 py-2 text-sm rounded-lg border font-medium transition-colors ${coverageForm.coverage_type === t ? 'bg-primary-700 text-white border-primary-700' : 'bg-white text-ink-600 border-ink-300 hover:border-primary-300'}`}
                      onClick={() => setCoverageForm(p => ({ ...p, coverage_type: t, unit_id: '', unit_ids: [], parcelas: t === 'Fixo' ? p.parcelas : null }))}>
                      {t}
                    </button>
                  ))}
                </div>
                {coverageForm.coverage_type === 'Consultoria' && (
                  <div className="mt-2">
                    <label className="label">Como ela recebe? *</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {([
                        [false, 'Por visita', 'Cada visita tem um valor (por unidade).'],
                        [true, 'Salário fixo mensal', 'Faz consultorias da agenda e recebe um salário por mês.'],
                      ] as const).map(([v, t, d]) => (
                        <button key={String(v)} type="button"
                          onClick={() => setCoverageForm(p => ({ ...p, consult_salario: v }))}
                          className={`text-left p-2.5 rounded-lg border-2 transition-colors ${coverageForm.consult_salario === v ? 'border-primary-600 bg-primary-50' : 'border-line hover:border-ink-300'}`}>
                          <p className="text-sm font-medium text-ink-900">{t}</p>
                          <p className="text-xs text-ink-500">{d}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Cliente */}
              <div>
                <label className="label">Cliente *</label>
                <select className="input" value={coverageForm.client_id}
                  onChange={e => setCoverageForm(p => ({ ...p, client_id: e.target.value, unit_id: '', unit_ids: [] }))}>
                  <option value="">Selecionar cliente...</option>
                  {clientsForCoverage?.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              {/* Cliente sem unidade cadastrada: o bloco abaixo não tem o que mostrar,
                  mas a validação exige unidade com valor. Sem este aviso a pessoa via
                  "falta escolher uma unidade" sem nenhum lugar para escolher — beco sem saída. */}
              {coverageForm.client_id && coverageClientUnits && coverageClientUnits.length === 0 && (
                <div className="notice flex-col !gap-1">
                  <p className="font-semibold">Este cliente não tem unidades cadastradas</p>
                  <p className="text-xs leading-snug">
                    {coverageForm.coverage_type === 'Consultoria'
                      ? 'Na consultoria o pagamento sai do valor da vistoria de cada unidade — sem unidade não há como calcular.'
                      : 'A unidade é onde a pessoa vai trabalhar — é obrigatória.'}
                    {' '}Cadastre em <strong>Clientes → abrir o cliente → Unidades</strong> e volte aqui.
                  </p>
                  <button type="button" onClick={() => navigate('/clientes')}
                    className="btn-secondary btn-sm mt-1">Ir para Clientes</button>
                </div>
              )}

              {/* Unidade — Fixo: select único; Consultoria: lista com valor por unidade */}
              {coverageForm.client_id && coverageClientUnits && coverageClientUnits.length > 0 && !(coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario) && (
                <div>
                  <label className="label">{coverageForm.coverage_type === 'Fixo' ? 'Unidade (opcional)' : 'Valor diferente só para esta pessoa (opcional)'}</label>
                  {coverageForm.coverage_type !== 'Fixo' && (
                    <p className="text-xs text-ink-500 mb-1.5">Ela escolhe a unidade no portal e vale o valor cadastrado no cliente. Marque aqui só se esta pessoa recebe um valor diferente.</p>
                  )}
                  {coverageForm.coverage_type === 'Fixo' ? (
                    <select className="input" value={coverageForm.unit_id}
                      onChange={e => setCoverageForm(p => ({ ...p, unit_id: e.target.value }))}>
                      <option value="">Selecionar unidade...</option>
                      {coverageClientUnits.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  ) : (
                    <div className="space-y-2 border border-line rounded-lg p-2">
                      {coverageClientUnits.map(u => {
                        const cu = coverageForm.coverage_units.find(x => x.unit_id === u.id)
                        const checked = !!cu
                        return (
                          <div key={u.id} className="flex items-center gap-2">
                            <input type="checkbox" className="rounded shrink-0"
                              checked={checked}
                              onChange={e => {
                                if (e.target.checked) {
                                  setCoverageForm(p => ({ ...p, coverage_units: [...p.coverage_units, { unit_id: u.id, unit_name: u.name, visit_rate: '' }] }))
                                } else {
                                  setCoverageForm(p => ({ ...p, coverage_units: p.coverage_units.filter(x => x.unit_id !== u.id) }))
                                }
                              }} />
                            <span className="text-sm text-ink-700 flex-1">{u.name}{Number(u.visit_rate) > 0 && <span className="text-ink-500"> · cliente: R$ {Number(u.visit_rate).toFixed(2).replace('.', ',')}</span>}</span>
                            {checked && (
                              <input type="number" step="0.01" placeholder="R$ valor/visita"
                                className="input py-1 text-sm w-36"
                                value={cu?.visit_rate || ''}
                                onChange={e => setCoverageForm(p => ({
                                  ...p,
                                  coverage_units: p.coverage_units.map(x => x.unit_id === u.id ? { ...x, visit_rate: e.target.value } : x)
                                }))} />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Consultoria: com que frequência ela vai ao cliente */}
              {coverageForm.coverage_type === 'Consultoria' && (
                <div>
                  <div>
                    <label className="label">Frequência</label>
                    <select className="input" value={coverageForm.visit_frequency}
                      onChange={e => setCoverageForm(p => ({ ...p, visit_frequency: e.target.value as 'Semanal' | 'Quinzenal' | 'Mensal' | 'Avulso' }))}>
                      <option value="Avulso">Em aberto — sem frequência fixa</option>
                      <option value="Semanal">Semanal</option>
                      <option value="Quinzenal">Quinzenal</option>
                      <option value="Mensal">Mensal</option>
                    </select>
                    {coverageForm.visit_frequency === 'Avulso' && (
                      <p className="text-xs text-ink-500 mt-1">
                        Sem cota de horas no mês. Os dias vêm da agenda — pode ter mês sem nenhuma visita.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* As horas mandam no pagamento: com horas definidas, a visita paga
                  proporcional (horas feitas ÷ horas combinadas). Sem horas, paga o
                  valor cheio da unidade. Antes isso ficava escondido atrás de um
                  "(opcional)" — quem deixava em branco não sabia o que estava abrindo mão. */}
              {coverageForm.coverage_type === 'Consultoria' && (
                <div className="rounded-lg border border-line p-3">
                  <label className="label ">{coverageForm.consult_salario ? 'Tem horas combinadas por visita? *' : 'A visita tem tempo mínimo? *'}</label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(coverageForm.consult_salario ? [
                      { v: 'sim', t: 'Por visita', d: 'Fica registrado quantas horas ela faz em cada visita. Não muda o salário.' },
                      { v: 'mes', t: 'Total no mês', d: 'Ela precisa fechar X horas no mês, não importa quantas horas tem cada visita.' },
                      { v: 'nao', t: 'Não', d: 'Sem horas definidas neste cliente.' },
                    ] as const : [
                      { v: 'sim', t: 'Sim, por visita', d: 'Se ela ficar menos que o combinado, recebe proporcional às horas feitas.' },
                      { v: 'mes', t: 'Total de horas no mês', d: 'Cada visita paga cheia; passando do total do mês, o excedente espera aprovação.' },
                      { v: 'nao', t: 'Não, o que vale é a visita', d: 'Recebe o valor cheio da unidade, independente de quanto tempo ficar.' },
                    ] as const).map(o => (
                      <button key={o.v} type="button"
                        onClick={() => setCoverageForm(p => ({ ...p, horas_obrigatorias: o.v, weekly_hours_quota: o.v !== 'sim' ? '' : p.weekly_hours_quota, horas_mes: o.v !== 'mes' ? '' : p.horas_mes }))}
                        className={`text-left p-2.5 rounded-lg border-2 transition-colors ${coverageForm.horas_obrigatorias === o.v ? 'border-primary-600 bg-primary-50' : 'border-line hover:border-ink-300'}`}>
                        <p className="text-sm font-semibold text-ink-800">{o.t}</p>
                        <p className="text-xs text-ink-500 leading-snug mt-0.5">{o.d}</p>
                      </button>
                    ))}
                  </div>
                  {coverageForm.horas_obrigatorias === 'mes' && (
                    <div className="mt-2">
                      <label className="label">Horas no mês *</label>
                      <input className="input" type="number" step="0.5" min="0.5" placeholder="Ex: 48"
                        value={coverageForm.horas_mes}
                        onChange={e => setCoverageForm(p => ({ ...p, horas_mes: e.target.value }))} />
                    </div>
                  )}
                  {coverageForm.horas_obrigatorias === 'sim' && (
                    <div className="mt-2">
                      <label className="label">Horas por visita *</label>
                      <input className="input" type="number" step="0.5" min="0.5" placeholder="Ex: 4"
                        value={coverageForm.weekly_hours_quota}
                        onChange={e => setCoverageForm(p => ({ ...p, weekly_hours_quota: e.target.value }))} />
                      {Number(coverageForm.weekly_hours_quota) > 0 && !coverageForm.consult_salario && (
                        <p className="notice mt-2 text-xs">
                          <span>
                            Ela só recebe 100% da visita se cumprir as {coverageForm.weekly_hours_quota}h.
                            Ficando menos, o sistema paga na proporção e pede confirmação dela antes de lançar.
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Campos de escala — somente Fixo */}
              {coverageForm.coverage_type === 'Fixo' && (
                <>
                  <div>
                    <label className="label">Escala *</label>
                    <select className="input" value={coverageForm.work_schedule_type}
                      onChange={e => setCoverageForm(p => ({ ...p, work_schedule_type: e.target.value, days_off: [], schedule_anchor_date: '' }))}>
                      <option value="">Selecionar escala...</option>
                      <option value="5x2">5×2 (5 dias / 2 folgas)</option>
                      <option value="6x1">6×1 (6 dias / 1 folga)</option>
                      <option value="12x36">12×36 (12h trabalho / 36h folga)</option>
                      <option value="horas">Horas por semana (ela escolhe os dias)</option>
                      <option value="cliente">Escala do cliente (varia; só preenche o ponto)</option>
                    </select>
                  </div>
                  {coverageForm.work_schedule_type === 'horas' ? (
                    <div>
                      <label className="label">Horas por semana *</label>
                      <input className="input" type="number" step="0.5" min="1" max="168" placeholder="Ex: 30"
                        value={coverageForm.horas_semana} onChange={e => setCoverageForm(p => ({ ...p, horas_semana: e.target.value }))} />
                      <p className="text-[11px] text-ink-500 mt-1">Ela bate o ponto nos dias que quiser (10h seg, 10h qua, 10h sex, ou picado). A Jornada soma de segunda a domingo e avisa a semana que não fechou.</p>
                    </div>
                  ) : (
                    <div>
                      <label className="label">Horas por dia *</label>
                      <input className="input" type="number" step="0.5" min="1" max="24" placeholder="Ex: 8"
                        value={coverageForm.daily_hours} onChange={e => setCoverageForm(p => ({ ...p, daily_hours: e.target.value }))} />
                    </div>
                  )}
                  {coverageForm.work_schedule_type && !['12x36', 'horas', 'cliente'].includes(coverageForm.work_schedule_type) && (
                    <div>
                      <label className="label">Dias de folga</label>
                      <div className="flex gap-1.5 flex-wrap">
                        {['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map((d, i) => (
                          <button key={i} type="button"
                            className={`px-3 py-1.5 text-xs rounded-lg border font-medium transition-colors ${coverageForm.days_off.includes(i) ? 'bg-primary-700 text-white border-primary-700' : 'bg-white text-ink-600 border-ink-300'}`}
                            onClick={() => setCoverageForm(p => ({ ...p, days_off: p.days_off.includes(i) ? p.days_off.filter(d => d !== i) : [...p.days_off, i] }))}>
                            {d}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {coverageForm.work_schedule_type === '12x36' && (
                    <div>
                      <label className="label">Data âncora (primeiro dia de trabalho)</label>
                      <input className="input" type="date" value={coverageForm.schedule_anchor_date}
                        onChange={e => setCoverageForm(p => ({ ...p, schedule_anchor_date: e.target.value }))} />
                    </div>
                  )}
                </>
              )}

              {/* Datas */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="label">Data início <span className="text-ink-500 font-normal">(vazio = começa hoje)</span></label>
                  <input className="input" type="date" value={coverageForm.start_date} onChange={e => setCoverageForm(p => ({ ...p, start_date: e.target.value }))} />
                  {/* Fixo permanente não precisa: os dias de trabalho vêm da escala a partir do início.
                      Consultoria é agendável: só marca se já houver dia combinado. */}
                  {!(coverageForm.coverage_type === 'Fixo' && coverageForm.vinculo_tipo === 'permanente') && <label className="flex items-start gap-2 mt-2 text-xs text-ink-700 cursor-pointer select-none">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-ink-300 text-primary-700"
                      checked={coverageForm.marcar_primeiro_dia}
                      onChange={e => setCoverageForm(p => ({ ...p, marcar_primeiro_dia: e.target.checked }))} />
                    <span>Já marcar este dia na agenda dela
                      <span className="block text-ink-400">Deixe desmarcado se ainda não há dia combinado.</span>
                    </span>
                  </label>}
                </div>
                <div>
                  <label className="label">
                    Data fim <span className="text-ink-500 font-normal">(vazio = por tempo indeterminado)</span>
                  </label>
                  <input className="input" type="date" min={coverageForm.start_date || undefined} value={coverageForm.end_date}
                    // Sem data fim não existe "datas combinadas": volta para todo mês
                    onChange={e => setCoverageForm(p => ({ ...p, end_date: e.target.value, parcelas: e.target.value ? p.parcelas : null }))} />
                </div>
              </div>

              {/* Só o Fixo pede valor aqui: informa o MENSAL e o sistema mostra a
                  diária (mensal ÷ 30), a mesma conta usada em dia extra.
                  Na Consultoria o valor já foi definido por unidade lá em cima —
                  pedir uma diária também só confundia. */}
              <div className={`grid grid-cols-1 gap-3 ${coverageForm.coverage_type === 'Fixo' || coverageForm.consult_salario ? 'sm:grid-cols-2' : ''}`}>
                {coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && salarioDoFixo > 0 && (
                  // Já é consultor fixo: o cliente entra no vínculo dela, sem outro salário
                  <div className="rounded-lg bg-white border border-ink-200 px-3 py-2.5">
                    <p className="text-sm text-ink-800">Entra no vínculo de <strong>consultor fixo</strong> dela — salário de <strong>{formatCurrency(salarioDoFixo)}/mês</strong> para todos os clientes.</p>
                    <p className="text-xs text-ink-500 mt-0.5">Aqui você só define o cliente, o horário e as horas (se tiver). Para mudar o salário, use o cartão do consultor fixo.</p>
                  </div>
                )}
                {!(coverageForm.coverage_type === 'Fixo' && coverageForm.parcelas) && (coverageForm.coverage_type === 'Fixo' || (coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && !(salarioDoFixo > 0))) && (
                  <div>
                    <label className="label">Salário mensal (R$) *</label>
                    <input className="input" type="number" step="0.01" placeholder="Ex: 3000.00"
                      value={coverageForm.monthly_amount}
                      onChange={e => setCoverageForm(p => ({ ...p, monthly_amount: e.target.value }))} />
                    {coverageForm.coverage_type === 'Consultoria' && (
                      <p className="text-[11px] text-ink-500 mt-1">Fixo de consultoria: o salário é um só para todos os clientes dela. Preencha em um vínculo; nos outros, deixe em branco. Na folha tudo vira uma linha só.</p>
                    )}
                    {diariaFromMensal(coverageForm.monthly_amount) != null && (
                      <p className="hint">
                        Diária: <strong className="text-ink-900 tnum">{formatCurrency(diariaFromMensal(coverageForm.monthly_amount)!)}</strong>
                        <span> (mensal ÷ 30) — usada em dia extra</span>
                      </p>
                    )}
                  </div>
                )}
                {(coverageForm.coverage_type === 'Fixo' || (coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario)) && (
                  <HorarioVinculo inicio={coverageForm.work_start} fim={coverageForm.work_end}
                    onChange={(i, f) => setCoverageForm(p => ({ ...p, work_start: i, work_end: f }))}
                    intervalo={coverageForm.break_minutes} onIntervalo={v => setCoverageForm(p => ({ ...p, break_minutes: v }))} />
                )}
                {coverageForm.coverage_type === 'Consultoria' && !coverageForm.consult_salario ? (
                  <p className="text-xs text-ink-600 bg-ink-50 rounded-lg px-3 py-2">
                    <strong>Pagamento:</strong> visitas de 1 a 15 no dia 20; visitas de 16 ao fim do mês no dia 8 do mês seguinte.
                  </p>
                ) : !(coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && grupoFixo.length > 0) && <div className={coverageForm.parcelas ? 'sm:col-span-2' : ''}>
                  {/* Uma pergunta só: todo mês (8/15/20) OU datas combinadas. Antes as duas
                      apareciam juntas e diziam coisas diferentes (pedido de 13/10/2026). */}
                  {coverageForm.coverage_type === 'Fixo' && coverageForm.vinculo_tipo === 'permanente' && (
                    <ComoRecebe datas={!!coverageForm.parcelas} podeDatas={!!coverageForm.end_date}
                      onDatas={on => setCoverageForm(p => ({
                        ...p,
                        parcelas: on ? sugerirOuVazio(p.start_date || hojeISO(), p.end_date, Number(p.monthly_amount) || 0, Number(p.pay_days[0]) || 15) : null,
                        ajuda_periodo: on && !(Number(p.ajuda_valor) > 0) ? 'semana' : p.ajuda_periodo,
                      }))} />
                  )}
                  {coverageForm.parcelas ? (
                    <CampoDatasCombinadas parcelas={coverageForm.parcelas} ini={coverageForm.start_date || hojeISO()} fim={coverageForm.end_date}
                      dia={Number(coverageForm.pay_days[0]) || 15}
                      onChange={v => setCoverageForm(p => ({ ...p, parcelas: v }))} />
                  ) : <>
                  <label className="label">Dia(s) de pagamento * <span className="text-ink-500 font-normal">— pode marcar dois</span></label>
                  <div className="flex gap-1.5">
                    {(['8', '15', '20'] as const).map(d => {
                      const on = coverageForm.pay_days.includes(d)
                      return (
                        <button key={d} type="button"
                          className={`flex-1 py-2 text-sm rounded-lg border font-medium transition-colors ${on ? 'bg-primary-700 text-white border-primary-700' : 'bg-white text-ink-600 border-ink-300 hover:border-primary-300'}`}
                          onClick={() => setCoverageForm(p => ({
                            ...p,
                            pay_days: on ? p.pay_days.filter(x => x !== d) : [...p.pay_days, d],
                          }))}>
                          {d}
                        </button>
                      )
                    })}
                  </div>
                  {coverageForm.pay_days.length >= 2 && (
                    <p className="hint">
                      Quinzenal: o que ela fizer entre os dias {[...coverageForm.pay_days].map(Number).sort((a, b) => a - b).join(' e ')} cai no pagamento seguinte.
                    </p>
                  )}
                  </>}
                </div>}
              </div>

              {/* Ajuda de custo já na hora de vincular (pedido de 12/10/2026). Antes só
                  dava para pôr depois, editando o vínculo, e acabavam lançando à mão. */}
              {!(coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && grupoFixo.length > 0) && (
                <div>
                  <CampoAjuda valor={coverageForm.ajuda_valor} periodo={coverageForm.ajuda_periodo} comDatas={!!coverageForm.parcelas}
                    onValor={v => setCoverageForm(p => ({ ...p, ajuda_valor: v }))}
                    onPeriodo={v => setCoverageForm(p => ({ ...p, ajuda_periodo: v }))} />
                </div>
              )}

              {/* Contrato assinado. Vale igual para freela e permanente. Enquanto
                  não for anexado, o portal da pessoa não abre. */}
              {!(coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario && grupoFixo.length > 0) && <div className="rounded-lg border border-line p-3">
                <label className="label ">Exige contrato assinado? *</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {([
                    { v: 'sim', t: 'Sim, exige', d: 'O portal dela só abre depois que o contrato assinado for anexado.' },
                    { v: 'nao', t: 'Não precisa', d: 'Ela já pode usar o portal e registrar ponto.' },
                  ] as const).map(o => (
                    <button key={o.v} type="button" onClick={() => setCoverageForm(p => ({ ...p, contrato: o.v }))}
                      className={`text-left p-2.5 rounded-lg border-2 transition-colors ${coverageForm.contrato === o.v ? 'border-primary-600 bg-primary-50' : 'border-line hover:border-ink-300'}`}>
                      <p className="text-sm font-semibold text-ink-800">{o.t}</p>
                      <p className="text-xs text-ink-500 leading-snug mt-0.5">{o.d}</p>
                    </button>
                  ))}
                </div>
                {coverageForm.contrato === 'sim' && (
                  <div className="mt-2">
                    <label className="label">Em quantas horas precisa estar em mãos? *</label>
                    <div className="flex gap-1.5 flex-wrap">
                      {(['24', '48', '72', '168'] as const).map(h => (
                        <button key={h} type="button"
                          onClick={() => setCoverageForm(p => ({ ...p, contrato_horas: h }))}
                          className={`px-3 py-2 text-sm rounded-lg border font-medium transition-colors ${coverageForm.contrato_horas === h ? 'bg-primary-700 text-white border-primary-700' : 'bg-white text-ink-600 border-ink-300 hover:border-primary-300'}`}>
                          {h === '168' ? '1 semana' : `${h}h`}
                        </button>
                      ))}
                    </div>
                    <p className="hint">
                      Passado o prazo sem o contrato anexado, aparece como pendência crítica no painel.
                    </p>
                  </div>
                )}
              </div>}

              {(() => {
                // Fixo cobra o mensal; consultoria se paga pelo valor por unidade.
                const consultSalario = coverageForm.coverage_type === 'Consultoria' && coverageForm.consult_salario
                // Fixo de consultoria: o salário é um só para todos os clientes dela.
                // Se já está em outro vínculo, aqui fica em branco (a folha soma tudo).
                const jaTemSalario = (links || []).some(o => salarioConsultoria(o as VinculoCadastro) && Number(o.monthly_amount) > 0 && vinculoAtivo(o, hojeStr))
                const faltaValor = (coverageForm.coverage_type === 'Fixo' || (consultSalario && !jaTemSalario)) && !coverageForm.monthly_amount && !coverageForm.parcelas
                // Datas combinadas + ajuda MENSAL diriam duas coisas: a ajuda mensal iria junto de qual data?
                const ajudaMensalComDatas = !!coverageForm.parcelas && coverageForm.ajuda_periodo === 'mes' && Number(coverageForm.ajuda_valor) > 0
                // Unidade é obrigatória nos dois: no Fixo é o local de trabalho;
                // na Consultoria é de onde sai o valor da visita (sem ela vale R$ 0).
                // Salário fixo: basta marcar as unidades (o valor por visita não existe)
                // Desde 29/09 a pessoa é vinculada ao CLIENTE e escolhe a unidade no
                // portal; o valor da visita vem do cadastro do cliente. Marcar unidade
                // aqui é opcional (só para um valor diferente para esta pessoa).
                // Consultoria por visita só precisa que o cliente tenha unidade com valor.
                const unidadesCliente = coverageClientUnits || []
                const faltaUnidade = coverageForm.coverage_type === 'Consultoria'
                  ? (unidadesCliente.length === 0
                      || (!consultSalario && !unidadesCliente.some(u => Number(u.visit_rate) > 0)
                          && !coverageForm.coverage_units.some(u => Number(u.visit_rate) > 0)))
                  : false
                // Freela sem data fim = por tempo indeterminado. Não bloqueia.
                const entraNoFixo = consultSalario && grupoFixo.length > 0
                const faltaPag = coverageForm.pay_days.length === 0 && !coverageForm.parcelas && !entraNoFixo && !(coverageForm.coverage_type === 'Consultoria' && !consultSalario)
                const isConsult = coverageForm.coverage_type === 'Consultoria'
                const faltaRegraHoras = isConsult && !consultSalario && !coverageForm.horas_obrigatorias
                // Escolheu "tem tempo certo" mas não disse quanto: o pagamento
                // proporcional ficaria sem base de cálculo.
                const faltaHoras = isConsult && ((coverageForm.horas_obrigatorias === 'sim'
                  && !(Number(coverageForm.weekly_hours_quota) > 0))
                  || (coverageForm.horas_obrigatorias === 'mes' && !(Number(coverageForm.horas_mes) > 0)))
                // A ESCALA É O QUE DIZ QUAIS DIAS SÃO DELA. Sem isso o portal não
                // mostra dia nenhum pra bater ponto e a folha estima 22 dias no
                // chute — foi assim que gente correta apareceu com falta na folha.
                // Só vale para PERMANENTE: freela é avulso, os dias vêm da agenda
                // (marcados um a um) e o pagamento é por dia efetivamente feito.
                const isFixoEscala = coverageForm.coverage_type === 'Fixo'
                  && coverageForm.vinculo_tipo === 'permanente'
                const faltaEscala = isFixoEscala && !coverageForm.work_schedule_type
                const faltaFolgas = isFixoEscala
                  && ['5x2', '6x1'].includes(coverageForm.work_schedule_type)
                  && coverageForm.days_off.length === 0
                const faltaHorasSemana = coverageForm.coverage_type === 'Fixo'
                  && coverageForm.work_schedule_type === 'horas' && !(Number(coverageForm.horas_semana) > 0)
                const faltaAncora = isFixoEscala
                  && coverageForm.work_schedule_type === '12x36'
                  && !coverageForm.schedule_anchor_date
                // Fim antes do início passava calado (13/11 a 12/11) e a folha nunca pagava
                const fimAntesDoInicio = !!coverageForm.end_date && coverageForm.end_date < (coverageForm.start_date || hojeISO())
                const datasComProblema = !!coverageForm.parcelas && (!coverageForm.parcelas.length || problemasDasParcelas(coverageForm.parcelas, coverageForm.end_date).length > 0)
                const bloqueado = !coverageForm.vinculo_tipo || !coverageForm.agenda_mode
                  || !coverageForm.client_id || faltaValor || faltaUnidade || faltaPag || (!coverageForm.contrato && !entraNoFixo)
                  || faltaRegraHoras || faltaHoras || faltaEscala || faltaFolgas || faltaHorasSemana || faltaAncora || fimAntesDoInicio || datasComProblema || ajudaMensalComDatas
                const pendencias = [
                  fimAntesDoInicio && 'a data fim (está antes do início)',
                  datasComProblema && 'acertar as datas de pagamento combinadas',
                  ajudaMensalComDatas && 'a ajuda de custo (com datas combinadas ela é semanal — a mensal some no valor das datas)',
                  !coverageForm.vinculo_tipo && 'o tipo do vínculo',
                  !coverageForm.client_id && 'o cliente',
                  !coverageForm.agenda_mode && 'quem monta os dias',
                  faltaValor && 'o salário mensal',
                  faltaUnidade && ((coverageClientUnits?.length ?? 0) === 0
                    ? 'cadastrar as unidades deste cliente primeiro (não há nenhuma)'
                    : 'o valor da visita nas unidades do cliente (em Clientes → Unidades) — sem isso a visita vale R$ 0'),
                  faltaRegraHoras && 'se a visita tem tempo mínimo',
                  faltaHoras && (coverageForm.horas_obrigatorias === 'mes' ? 'quantas horas no mês' : 'quantas horas tem a visita'),
                  faltaEscala && 'a escala de trabalho',
                  faltaFolgas && 'quais dias da semana são folga (sem isso ela não vê os dias no portal)',
                  faltaHorasSemana && 'quantas horas por semana',
                  faltaAncora && 'a data do primeiro plantão (é dela que sai o dia sim, dia não)',
                  faltaPag && 'pelo menos um dia de pagamento',
                  !coverageForm.contrato && 'se exige contrato assinado',
                ].filter(Boolean) as string[]
                return (
                  <>
                    {pendencias.length > 0 && (
                      <p className="text-xs text-amber-700">Falta escolher: {pendencias.join(', ')}.</p>
                    )}
                    <div className="flex gap-2">
                      <button className="btn-primary text-sm" disabled={bloqueado || addCoverage.isPending} onClick={() => addCoverage.mutate()}>
                        {addCoverage.isPending ? 'Salvando...' : 'Salvar vínculo'}
                      </button>
                      <button className="btn-secondary text-sm" onClick={() => setShowCoverageForm(false)}>Cancelar</button>
                    </div>
                  </>
                )
              })()}
            </div>
          )}

          {links && links.length === 0 && !showCoverageForm && (
            <div className="card empty-state">
              <p className="empty-title">Ainda não está em nenhum cliente</p>
              <p className="empty-text">Use <strong>Vincular</strong> — permanente ou temporário.</p>
            </div>
          )}
        </div>
      )}

      {tab === 'vinculos' && (
        <div className="space-y-3">
          <input ref={linkFileRef} type="file" accept=".pdf,.doc,.docx" className="hidden"
            onChange={async e => {
              const file = e.target.files?.[0]
              if (!file || !uploadingLinkId) return
              await uploadLinkContract(uploadingLinkId, file)
              e.target.value = ''
            }}
          />

          <div className="space-y-3">
            {(() => {
              // noFixo = cliente dentro do cartão do consultor fixo (o salário fica no cartão)
              const cardDoVinculo = (l: NonNullable<typeof links>[number], noFixo = false) => {
              const contractEnd = (l as { contract_end_date?: string }).contract_end_date
              const contractFile = (l as { contract_file_url?: string }).contract_file_url
              const linkCreated = (l as { created_at?: string }).created_at
              const contractPendingHours = !noFixo && !contractFile && (l.service_type === 'Fixo' || l.service_type === 'Consultoria') && linkCreated
                ? Math.floor((Date.now() - new Date(linkCreated).getTime()) / 3600000)
                : null
              const contractYellow = contractPendingHours !== null && contractPendingHours >= 24 && contractPendingHours < 48
              const contractRed = contractPendingHours !== null && contractPendingHours >= 48
              const daysLeft = diasAteFim(contractEnd, hojeStr)
              // Último dia ainda é dia de trabalho. Encerrado só no dia seguinte.
              const encerrado = vinculoEncerrado(l, hojeStr)
              const expiringSoon = !encerrado && daysLeft !== null && daysLeft >= 0 && daysLeft <= 40
              const expired = !encerrado && daysLeft !== null && daysLeft < 0
              // Sai da folha no mês seguinte ao encerramento — no mês em que
              // acabou ele ainda entra, porque houve dias trabalhados.
              const saiDaFolhaEm = contractEnd
                ? (() => {
                    const [y, m] = contractEnd.split('-').map(Number)
                    const d = new Date(y, m, 1)
                    return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
                  })()
                : null
              // Vínculo criado sem os campos que fazem o sistema funcionar. Sem
              // este aviso, só aparecia lá na frente: portal sem dias pra bater
              // ponto, ou pagamento saindo R$ 0. Melhor avisar aqui, na ficha.
              const escalaL = (l as { work_schedule_type?: string }).work_schedule_type
              const ehConsult = l.service_type === 'Consultoria'
                || (l.service_type === 'Volante' && (l as { coverage_type?: string }).coverage_type === 'Consultoria')
              // Uma regra só (utils.pendenciasDoVinculo), igual à do Dashboard
              const pendCadastro = encerrado ? [] : pendenciasDoVinculo(l as VinculoCadastro, {
                unidadesComValor: (((l.client as { client_units?: { visit_rate?: number | null }[] } | undefined)?.client_units) || []).some(u => Number(u.visit_rate) > 0),
                // Fixo de consultoria: o salário vale para todos os clientes dela
                salarioNoGrupo: (links || []).some(o => salarioConsultoria(o as VinculoCadastro) && Number(o.monthly_amount) > 0 && vinculoAtivo(o, hojeStr)),
              })
              return (
                // Situação re-tinge o cartão inteiro: vermelho = atrasado, âmbar = atenção, cinza = encerrado
                <div key={l.id} className={`${noFixo ? 'rounded-lg p-3' : 'card p-4 md:p-5'} ${encerrado ? 'bg-ink-50/60' : contractRed || expired ? 'border-red-200 bg-red-50/60' : contractYellow || expiringSoon ? 'border-amber-200 bg-amber-50/50' : ''}`}>
                  {pendCadastro.length > 0 && (
                    <div className="notice mb-4">
                      <AlertTriangle size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-semibold">Falta completar este vínculo</p>
                        <ul className="text-[13px] mt-0.5 list-disc list-inside">
                          {pendCadastro.map((m, i) => <li key={i}>{m}</li>)}
                        </ul>
                        <p className="text-xs mt-1">Clique em <strong>Editar</strong> aqui embaixo para completar.</p>
                      </div>
                    </div>
                  )}
                  <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                      {(() => {
                        // Cartão do vínculo em blocos (pedido de 12/10/2026: "o vínculo tem que ser
                        // melhor apresentado"). Antes era uma fileira de 10+ etiquetas soltas.
                        const x = l as { cost_assistance?: number; cost_assistance_periodo?: string; visit_frequency?: string; work_schedule_type?: string; start_date?: string; pay_full_salary?: boolean; visits_per_week?: number; monthly_hours_quota?: number; work_start?: string; work_end?: string; pay_mode?: string }
                        const ajuda = Number(x.cost_assistance) || 0
                        const semanal = x.cost_assistance_periodo === 'semana'
                        const porVisita = ehConsult && x.pay_mode !== 'salario_fixo'
                        const dias = (l.payment_dates || []).map(d => Number(d.day_of_month)).sort((a, b) => a - b)
                        const horario = x.work_start && x.work_end ? `${x.work_start.slice(0, 5)}–${x.work_end.slice(0, 5)}` : ''
                        const rotina = ehConsult
                          ? [x.visit_frequency === 'Avulso' ? 'Em aberto' : x.visit_frequency, x.visits_per_week ? `${x.visits_per_week}x/sem` : '', l.weekly_hours_quota ? `${l.weekly_hours_quota}h/visita` : Number(x.monthly_hours_quota) > 0 ? `${x.monthly_hours_quota}h/mês` : '', horario].filter(Boolean).join(' · ')
                          : x.work_schedule_type === 'horas'
                            ? [`${String((l as { horas_semana?: number }).horas_semana || '?').replace('.', ',')}h por semana · dias livres`, horario].filter(Boolean).join(' · ')
                            : x.work_schedule_type === 'cliente'
                              ? ['Escala do cliente · salário inteiro', horario].filter(Boolean).join(' · ')
                              : [x.work_schedule_type, horario].filter(Boolean).join(' · ')
                        const statusContrato: { t: string; tom?: Tom } | null = encerrado ? { t: contractEnd ? `Encerrado em ${formatDate(contractEnd)}` : 'Encerrado', tom: 'muted' }
                          : daysLeft !== null ? { t: daysLeft < 0 ? `Vencido há ${Math.abs(daysLeft)}d` : daysLeft === 0 ? 'Vence hoje' : `Vence em ${daysLeft}d`, tom: daysLeft < 0 ? 'late' : expiringSoon ? 'attention' : undefined }
                          : !noFixo && (l.service_type === 'Fixo' || l.service_type === 'Consultoria') ? { t: 'Sem data de fim', tom: 'muted' } : null
                        return (
                          <>
                            <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap">
                              <p className="text-[15px] leading-[22px] font-semibold text-ink-900">{(l as { client?: { name: string } }).client?.name}</p>
                              <span className="text-[13px] text-ink-500">{rotuloDoVinculo(l)}</span>
                              {statusContrato && <Pill tom={statusContrato.tom}>{statusContrato.t}</Pill>}
                              {!encerrado && (
                                <button type="button"
                                  title={l.so_acesso ? 'Só acesso: registra quando for, sem obrigação. Clique para voltar a vínculo normal.' : 'Marcar como só acesso: ela registra quando for cobrir, sem obrigação, sem falta e sem pendência'}
                                  onClick={async () => {
                                    const { error } = await supabase.from('employee_client_links').update({ so_acesso: !l.so_acesso }).eq('id', l.id)
                                    if (error) { toast.error(/so_acesso/.test(error.message) ? 'Rode a migração 098 no Supabase.' : error.message); return }
                                    toast.success(l.so_acesso ? 'Voltou a vínculo normal' : 'Marcado como só acesso')
                                    qc.invalidateQueries({ queryKey: ['employee-links', id] })
                                  }}
                                  className={`badge text-xs border ${l.so_acesso ? 'border-ink-300 bg-ink-100 text-ink-800' : 'border-dashed border-ink-300 bg-white text-ink-500 hover:text-ink-800'}`}>
                                  {l.so_acesso ? 'Só acesso' : '+ só acesso'}
                                </button>
                              )}
                            </div>
                            <dl className={`mt-4 grid grid-cols-1 sm:grid-cols-2 ${noFixo ? '' : 'lg:grid-cols-4'} gap-x-6 gap-y-4 ${encerrado ? 'opacity-60' : ''}`}>
                              {!noFixo && (
                                (() => {
                                  // Datas combinadas: o que vale é o total das datas. O monthly_amount aqui é só o
                                  // mensal equivalente (total ÷ duração), base de falta e dia extra — mostrar como
                                  // "salário" confundia (21/10: R$ 6.500 em 15/09–15/10 aparecia R$ 6.290,53/mês).
                                  const datas = !porVisita ? ordenarParcelas((l as { parcelas?: Parcela[] | null }).parcelas) : []
                                  const totalDatas = datas.reduce((t, p) => t + (Number(p.valor) || 0), 0)
                                  if (totalDatas > 0) return (
                                    <InfoVinculo rotulo="Total do contrato"
                                      valor={role !== 'chefe' ? '—' : formatCurrency(totalDatas)}
                                      sub={role === 'chefe' && l.monthly_amount ? `base de falta: ${formatCurrency(l.monthly_amount)}/mês` : undefined} />
                                  )
                                  return (
                                    <InfoVinculo rotulo={porVisita ? 'Valor' : 'Salário'}
                                      valor={role !== 'chefe' ? '—' : porVisita ? 'Por visita' : l.monthly_amount ? `${formatCurrency(l.monthly_amount)}/mês` : 'Não informado'}
                                      sub={porVisita ? (l.monthly_amount && role === 'chefe' ? `~${formatCurrency(l.monthly_amount)}/mês estimado` : 'pelas visitas e horas') : x.pay_full_salary ? 'salário inteiro (sem proporcional)' : undefined} />
                                  )
                                })()
                              )}
                              {!noFixo && !(ehConsult && x.pay_mode === 'salario_fixo' && grupoFixo.length > 0) && (
                                <InfoVinculo rotulo="Ajuda de custo" destaque={ajuda > 0}
                                  valor={ajuda > 0 ? (vePagamentos ? `${formatCurrency(ajuda)}/${semanal ? 'semana' : 'mês'}` : `Por ${semanal ? 'semana' : 'mês'}`) : 'Sem ajuda'}
                                  sub={ajuda > 0 ? (semanal ? 'toda segunda, na aba Ajuda de custo' : 'junto com o salário') : undefined}
                                  acao={encerrado ? undefined : { texto: ajuda > 0 ? 'Alterar' : '+ Adicionar', onClick: () => abrirEdicaoDoVinculo(l) }} />
                              )}
                              {!noFixo && (
                                <InfoVinculo rotulo="Pagamento"
                                  valor={porVisita ? 'Dias 8 e 20' : dias.length ? `Dia${dias.length > 1 ? 's' : ''} ${dias.join(' e ')}` : 'Sem dia'}
                                  sub={porVisita ? '1–15 no dia 20 · 16–fim no dia 8' : (() => { const p = parcelasDoVinculo(l as Parameters<typeof parcelasDoVinculo>[0], dias[0] || 15); return p.length ? `datas combinadas: ${p.map(x => formatDate(x.data).slice(0, 5)).join(', ')}` : undefined })()} alerta={!porVisita && !dias.length} />
                              )}
                              <InfoVinculo rotulo={ehConsult ? 'Visitas' : 'Escala'} valor={rotina || 'Não informado'}
                                sub={x.start_date ? `início ${formatDate(x.start_date)}` : undefined} />
                            </dl>
                          </>
                        )
                      })()}

                      {/* Encerrado: o resumo do encerramento fica embaixo dos números, não em cima do nome */}
                      {encerrado && (() => {
                        const enc = l as VinculoParaEncerrar
                        return (
                          <div className="mt-4 rounded-lg bg-white border border-line px-4 py-3 space-y-1">
                            <p className="text-[13px] text-ink-700">
                              <strong>{contractEnd ? `Contrato encerrado em ${formatDate(contractEnd)}` : 'Contrato encerrado'}</strong>
                              {enc.end_initiated_by && <> · {QUEM_ENCERROU[enc.end_initiated_by] || enc.end_initiated_by}</>}
                            </p>
                            {enc.end_reason && <p className="text-xs text-ink-600">Motivo: {enc.end_reason}</p>}
                            {enc.end_fine_amount ? (
                              <p className="text-xs text-ink-600">Multa/indenização{vePagamentos ? `: ${formatCurrency(Number(enc.end_fine_amount))}` : ''}{enc.end_fine_description ? ` — ${enc.end_fine_description}` : ''}</p>
                            ) : null}
                            <p className="text-xs text-ink-500">
                              Nada foi apagado. O acerto aparece em Pagamentos no mês do encerramento; sai da folha a partir de <strong>{saiDaFolhaEm}</strong>.
                            </p>
                            <div className="flex items-center gap-x-4 gap-y-1 flex-wrap pt-1">
                              {enc.end_document_url
                                ? <SignedLink value={enc.end_document_url} bucket="arquivos" className="link-action">Ver distrato</SignedLink>
                                : null}
                              <button className="link-action" onClick={() => setEncerrandoLink(enc)}>
                                {enc.ended_at ? 'Editar encerramento' : 'Registrar motivo e distrato'}
                              </button>
                              <button className="text-[13px] text-ink-500 hover:underline underline-offset-2" onClick={() => desfazerEncerramento.mutate(enc.id)}>
                                Desfazer encerramento
                              </button>
                            </div>
                          </div>
                        )
                      })()}

                      {/* Rodapé único: contrato, vencimento e ações. Antes o contrato aparecia
                          duas vezes (etiqueta + quadro grande), o vencimento também, e o
                          encerrado ainda pedia "contrato urgente". */}
                      <div className={`flex gap-x-4 gap-y-2 ${noFixo ? 'mt-3 pt-3' : 'mt-4 pt-4'} border-t border-line-soft flex-wrap items-center text-[13px]`}>
                        {!noFixo && !encerrado && (l.service_type === 'Fixo' || l.service_type === 'Consultoria') && (
                          <button type="button" className="link-action" onClick={() => navigate(`/contratos/novo?vinculo=${l.id}`)}>
                            Gerar contrato
                          </button>
                        )}
                        {!noFixo && !encerrado && (l.service_type === 'Fixo' || l.service_type === 'Consultoria') && (contractFile ? (
                          <span className="inline-flex items-center gap-2.5">
                            <Pill tom="done">Contrato assinado</Pill>
                            <SignedLink value={contractFile} bucket="arquivos" className="link-action">ver</SignedLink>
                            <button className="text-[13px] text-ink-500 hover:underline underline-offset-2" disabled={uploadingLinkId === l.id}
                              onClick={() => { setUploadingLinkId(l.id); setTimeout(() => linkFileRef.current?.click(), 50) }}>
                              {uploadingLinkId === l.id ? 'enviando…' : 'trocar'}
                            </button>
                          </span>
                        ) : (
                          // Vermelho só quando já passou do prazo (48h); antes disso é a ação principal do cartão
                          <button className={`${contractRed ? 'btn-danger' : 'btn-primary'} btn-sm`}
                            title="Anexe o PDF do contrato assinado. Sem ele o portal dela fica bloqueado."
                            disabled={uploadingLinkId === l.id}
                            onClick={() => { setUploadingLinkId(l.id); setTimeout(() => linkFileRef.current?.click(), 50) }}>
                            <Upload size={14} strokeWidth={1.75} />
                            {uploadingLinkId === l.id ? 'Enviando…' : `Anexar contrato assinado${contractPendingHours ? ` · há ${contractPendingHours >= 48 ? `${Math.floor(contractPendingHours / 24)} dias` : `${contractPendingHours}h`}` : ''}`}
                          </button>
                        ))}
                        {encerrado && contractFile && !noFixo && (
                          <SignedLink value={contractFile} bucket="arquivos" className="link-action">Ver contrato</SignedLink>
                        )}
                        {!noFixo && !encerrado && (editContractDate?.linkId === l.id ? (
                          <span className="inline-flex items-center gap-1.5">
                            <input type="date" className="input w-auto py-1" aria-label="Data de vencimento" value={editContractDate.date}
                              onChange={e => setEditContractDate({ linkId: l.id, date: e.target.value })} />
                            <button className="btn-primary btn-sm" onClick={() => saveContractEndDate(l.id, editContractDate.date)}>OK</button>
                            <button className="btn-icon" aria-label="Cancelar" title="Cancelar" onClick={() => setEditContractDate(null)}><X size={16} strokeWidth={1.75} /></button>
                          </span>
                        ) : (
                          <button className="link-action" onClick={() => setEditContractDate({ linkId: l.id, date: contractEnd || '' })}>
                            {contractEnd ? `Vencimento ${formatDate(contractEnd)} · alterar` : '+ Definir vencimento'}
                          </button>
                        ))}
                        <div className="ml-auto flex items-center gap-1.5">
                          {confirmRemoveLinkId === l.id ? (
                            <>
                              <span className="text-ink-700">Apagar este vínculo?</span>
                              <button className="btn-danger btn-sm" onClick={() => removeLink.mutate(l.id)}>Apagar</button>
                              <button className="btn-ghost btn-sm" onClick={() => setConfirmRemoveLinkId(null)}>Cancelar</button>
                            </>
                          ) : (
                            <>
                              <button className="btn-secondary btn-sm" onClick={() => abrirEdicaoDoVinculo(l)}>
                                <Edit size={14} strokeWidth={1.75} />Editar
                              </button>
                              {!encerrado && (
                                <button className="btn-ghost btn-sm hover:!text-red-700"
                                  title="Registra o último dia, o motivo e o distrato. Nada é apagado."
                                  onClick={() => setEncerrandoLink(l as VinculoParaEncerrar)}>
                                  Encerrar
                                </button>
                              )}
                              <button className="btn-icon hover:!text-red-700"
                                title="Apagar vínculo criado por engano (só funciona se não tiver visita nem pagamento)"
                                aria-label="Apagar vínculo"
                                onClick={() => setConfirmRemoveLinkId(l.id)}>
                                <Trash2 size={16} strokeWidth={1.75} />
                              </button>
                            </>
                          )}
                        </div>
                        {liberacaoDoPonto(l.id, (l as { ponto_liberado_ate?: string | null }).ponto_liberado_ate)}
                      </div>

                      {/* Inline edit */}
                      {editLinkValues?.linkId === l.id && (() => {
                        // Freela é auditoria: pago por visita, igual consultoria.
                        // Mesma tela para os dois, como o Gabriel pediu — antes o
                        // freela caía no formulário de salário, que não é o caso dele.
                        const isConsult = editLinkValues.serviceType === 'Consultoria' || editLinkValues.serviceType === 'ConsultoriaSalario'
                        const consultSalario = editLinkValues.serviceType === 'ConsultoriaSalario'
                        // Descarta unidades "fantasma" que não existem mais na lista atual do cliente
                        const validUnitIds = new Set((editClientUnits || []).map(u => u.id))
                        const ratedUnits = isConsult ? editLinkValues.units.filter(u => u.visit_rate && (validUnitIds.size === 0 || validUnitIds.has(u.unit_id))) : []
                        const avgRate = ratedUnits.length ? ratedUnits.reduce((s, u) => s + Number(u.visit_rate), 0) / ratedUnits.length : 0
                        // "Em aberto" (Avulso) = sem frequência fixa: o trabalho
                        // acontece quando o cliente libera. Aí não existe previsão
                        // mensal nem cota de horas — só o que for realizado.
                        const emAberto = editLinkValues.visit_frequency === 'Avulso'
                        const freqMultiplier = emAberto ? 0
                          : editLinkValues.visit_frequency === 'Mensal' ? 1
                          : editLinkValues.visit_frequency === 'Quinzenal' ? 2 : 4
                        // Visitas por semana (só na frequência semanal) entram nas horas do mês
                        const visitasSemana = editLinkValues.visit_frequency === 'Semanal' ? (Number(editLinkValues.visits_per_week) || 1) : 1
                        const consultTotal = avgRate * freqMultiplier * visitasSemana
                        const fixoTotal = !isConsult ? (Number(editLinkValues.monthly_amount) || 0) + (editLinkValues.ajuda_periodo === 'mes' ? Number(editLinkValues.cost_assistance) || 0 : 0) : 0

                        return (
                          <div className="mt-4 p-4 rounded-lg space-y-4 border border-line bg-ink-50/40">
                            <p className="text-sm font-semibold text-ink-900">
                              {consultSalario ? 'Consultor fixo — horário e horas' : isConsult ? 'Consultoria — Unidades & Valores' : 'Editar valores'}
                            </p>

                            {/* Trocar o grupo do vínculo. Cadastrar no grupo errado
                                acontece, e até aqui só dava pra corrigir apagando e
                                refazendo — o que levava junto o histórico. É o mesmo
                                agrupamento da folha: Consultoria, Fixo/Plantão e Freela. */}
                            <div>
                              <label className="label text-xs">Grupo na folha de pagamento</label>
                              <div className="flex gap-1.5 flex-wrap">
                                {([
                                  ['Fixo', 'Fixo / Plantão', 'Salário mensal.'],
                                  ['Diaria', 'Fixo · por diária', 'Paga os dias trabalhados × diária (salário ÷ 30).'],
                                  ['Consultoria', 'Consultoria', 'Paga por visita.'],
                                  ['ConsultoriaSalario', 'Consultoria · salário fixo', 'Faz consultorias da agenda e recebe salário mensal.'],
                                ] as const).map(([v, t, d]) => (
                                  <button key={v} type="button" title={d}
                                    onClick={() => setEditLinkValues(p => p ? { ...p, serviceType: v } : p)}
                                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border-2 transition-colors ${
                                      editLinkValues.serviceType === v
                                        ? 'border-primary-600 bg-primary-50 text-primary-700'
                                        : 'border-ink-200 bg-white text-ink-500 hover:border-ink-300'}`}>
                                    {t}
                                  </button>
                                ))}
                              </div>
                              {editLinkValues.serviceType !== grupoDoVinculo(l) && (
                                <p className="notice mt-2 text-xs">
                                  <span>
                                    Mudando de <strong>{NOME_GRUPO[grupoDoVinculo(l)]}</strong> para <strong>{NOME_GRUPO[editLinkValues.serviceType] || editLinkValues.serviceType}</strong>.
                                    Muda como esta pessoa é paga e em qual grupo ela aparece na folha.
                                    O histórico de visitas e pagamentos é preservado.
                                  </span>
                                </p>
                              )}
                            </div>

                            {isConsult ? (
                              <>
                                {consultSalario && !noFixo && (
                                  <div>
                                    <label className="label text-xs">Salário mensal (R$)</label>
                                    <input className="input text-sm" type="number" step="0.01" value={editLinkValues.monthly_amount}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, monthly_amount: e.target.value } : p)} />
                                    <p className="text-[11px] text-ink-500 mt-1">O salário é um só para todos os clientes dela: preencha em um vínculo e deixe os outros em branco — na folha tudo vira uma linha. As consultorias vêm da agenda (programadas × realizadas).</p>
                                  </div>
                                )}
                                {consultSalario && (
                                  <HorarioVinculo compacto inicio={editLinkValues.work_start} fim={editLinkValues.work_end}
                                    onChange={(i, f) => setEditLinkValues(p => p ? { ...p, work_start: i, work_end: f } : p)}
                                    intervalo={editLinkValues.break_minutes} onIntervalo={v => setEditLinkValues(p => p ? { ...p, break_minutes: v } : p)} />
                                )}
                                {/* Frequência + Horas por visita */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <div>
                                    <label className="label text-xs">Frequência</label>
                                    <select className="input text-sm" value={editLinkValues.visit_frequency}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, visit_frequency: e.target.value } : p)}>
                                      {/* Faltava aqui e existia só na criação: auditoria
                                          e visita pontual não têm cadência. */}
                                      <option value="Avulso">Em aberto — sem frequência fixa</option>
                                      <option value="Semanal">Semanal (4×/mês)</option>
                                      <option value="Quinzenal">Quinzenal (2×/mês)</option>
                                      <option value="Mensal">Mensal (1×/mês)</option>
                                    </select>
                                  </div>
                                  <div className="sm:col-span-2">
                                    <label className="label text-xs">Horas combinadas</label>
                                    <div className="flex gap-2">
                                      {([['visita', 'Por visita'], ['mes', 'Total no mês']] as const).map(([v, t]) => (
                                        <button key={v} type="button"
                                          onClick={() => setEditLinkValues(p => p ? { ...p, horas_modo: v } : p)}
                                          className={`px-3 py-1.5 rounded-lg border text-sm ${editLinkValues.horas_modo === v ? 'border-primary-600 bg-primary-50 text-primary-800 font-medium' : 'border-line bg-white text-ink-600'}`}>
                                          {t}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  {editLinkValues.horas_modo === 'mes' ? (
                                    <div>
                                      <label className="label text-xs">Horas no mês</label>
                                      <input className="input text-sm" type="number" step="0.5" placeholder="Ex: 48"
                                        value={editLinkValues.horas_mes}
                                        onChange={e => setEditLinkValues(p => p ? { ...p, horas_mes: e.target.value } : p)} />
                                      <p className="text-[11px] text-ink-500 mt-1">Não importa quantas horas tem cada visita; no mês ela precisa fechar esse total.</p>
                                    </div>
                                  ) : (<>
                                  <div>
                                    <label className="label text-xs">
                                      Horas por visita <span className="text-ink-500 font-normal">(opcional)</span>
                                    </label>
                                    <input className="input text-sm" type="number" placeholder="Ex: 4"
                                      value={editLinkValues.weekly_hours}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, weekly_hours: e.target.value } : p)} />
                                  </div>
                                  {/* Horas/mês só faz sentido com cadência definida.
                                      Em aberto, não há quantas visitas terá no mês. */}
                                  {!emAberto && (
                                    <div>
                                      <label className="label text-xs">Horas/mês — automático</label>
                                      <div className="input text-sm bg-white/60 text-ink-600 flex items-center">
                                        {editLinkValues.weekly_hours ? `${Number(editLinkValues.weekly_hours) * freqMultiplier * visitasSemana}h` : '—'}
                                      </div>
                                    </div>
                                  )}
                                  </>)}
                                </div>
                                {emAberto && !consultSalario && (
                                  <p className="text-xs text-ink-600 bg-white border border-line rounded-lg px-2.5 py-1.5">
                                    Sem frequência fixa: não há cota de horas nem previsão no mês.
                                    Cada visita registrada é paga pelo valor da unidade.
                                  </p>
                                )}

                                {/* Unidades — cada uma com o valor da vistoria dela.
                                    Consultor fixo recebe salário: não tem valor por unidade. */}
                                {!consultSalario && <div className="space-y-2">
                                  <label className="label text-xs">Unidades e valor da vistoria</label>
                                  {(editClientUnits || []).map(unit => {
                                    const row = editLinkValues.units.find(u => u.unit_id === unit.id)
                                    const isActive = !!row
                                    return (
                                      <div key={unit.id} className={`rounded-lg border px-3 py-2 flex items-center gap-3 ${isActive ? 'border-primary-600 bg-white' : 'border-line bg-ink-50'}`}>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (isActive) {
                                              setEditLinkValues(p => p ? { ...p, units: p.units.filter(u => u.unit_id !== unit.id) } : p)
                                            } else {
                                              setEditLinkValues(p => p ? { ...p, units: [...p.units, { unit_id: unit.id, unit_name: unit.name, visit_rate: '' }] } : p)
                                            }
                                          }}
                                          aria-label={isActive ? `Tirar ${unit.name}` : `Incluir ${unit.name}`}
                                          className={`w-7 h-7 inline-flex items-center justify-center text-sm rounded-full font-medium flex-shrink-0 ${isActive ? 'bg-ink-100 text-ink-700 hover:bg-ink-200' : 'bg-primary-50 text-primary-700 hover:bg-primary-100'}`}
                                        >
                                          {isActive ? '−' : '+'}
                                        </button>
                                        <span className="flex-1 text-sm font-medium text-ink-800">{unit.name}</span>
                                        {isActive && (
                                          <div className="flex items-center gap-1.5">
                                            <span className="text-xs text-ink-500">Vistoria R$</span>
                                            <input className="input text-sm w-24" type="number" placeholder="0,00"
                                              value={row!.visit_rate}
                                              onChange={e => setEditLinkValues(p => p ? { ...p, units: p.units.map(u => u.unit_id === unit.id ? { ...u, visit_rate: e.target.value } : u) } : p)}
                                            />
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })}
                                  {(editClientUnits || []).length === 0 && (
                                    <p className="text-xs text-amber-700">Este cliente não tem unidades cadastradas. Cadastre em Clientes → Unidades.</p>
                                  )}
                                </div>}

                                {/* Combinado de pagamento = horas no mês (definidas acima). Visitas em si são livres. */}
                                <div className="border-t border-line pt-3 space-y-2">
                                  <p className="text-xs text-ink-600">
                                    {consultSalario
                                      ? 'Consultor fixo: as horas são só o combinado com o cliente — o pagamento é o salário.'
                                      : editLinkValues.weekly_hours
                                      ? `Combinado: ${Number(editLinkValues.weekly_hours) * freqMultiplier * visitasSemana}h no mês. Se ela passar disso em +1h, o excedente vai pra sua aprovação em Visitas → Consultoria.`
                                      : 'Sem combinado de horas — toda visita registrada é paga pela fórmula.'}
                                  </p>
                                  <div>
                                    <label className="label text-xs">Visitas por semana <span className="text-ink-500 font-normal">— {editLinkValues.visit_frequency === 'Semanal' ? 'entra nas horas do mês' : 'só na frequência semanal'}</span></label>
                                    <input className="input text-sm" type="number" min={1} placeholder="Livre"
                                      value={editLinkValues.visits_per_week}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, visits_per_week: e.target.value } : p)} />
                                  </div>
                                </div>

                                {consultTotal > 0 && !consultSalario && (
                                  <div className="bg-white border border-line rounded-lg px-3 py-2 text-sm font-semibold text-ink-900 tnum">
                                    Estimativa mensal: R$ {consultTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                    <span className="text-xs font-normal text-ink-500 ml-1">(média das unidades R$ {avgRate.toFixed(2)} × {freqMultiplier * visitasSemana}x/mês — o pagamento real é pelas horas da folha de ponto)</span>
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {!editLinkValues.parcelas && <div>
                                  <label className="label text-xs">Salário Mensal (R$)</label>
                                  <input className="input" type="number" value={editLinkValues.monthly_amount}
                                    onChange={e => setEditLinkValues(p => p ? { ...p, monthly_amount: e.target.value } : p)} />
                                </div>}
                                <div className="sm:col-span-2">
                                  <CampoAjuda valor={editLinkValues.cost_assistance} periodo={editLinkValues.ajuda_periodo} comDatas={!!editLinkValues.parcelas}
                                    onValor={v => setEditLinkValues(p => p ? { ...p, cost_assistance: v } : p)}
                                    onPeriodo={v => setEditLinkValues(p => p ? { ...p, ajuda_periodo: v } : p)} />
                                </div>
                                {fixoTotal > 0 && editLinkValues.ajuda_periodo === 'mes' && !editLinkValues.parcelas && (
                                  <div className="col-span-2 text-xs text-ink-700 font-medium tnum">
                                    Total: {formatCurrency(fixoTotal)}/mês (salário + ajuda)
                                  </div>
                                )}

                                {/* Escala — sem ela o portal não cobra os dias nem calcula hora extra */}
                                <div>
                                  <label className="label text-xs">Escala de trabalho</label>
                                  <select className="input text-sm" value={editLinkValues.work_schedule_type}
                                    onChange={e => setEditLinkValues(p => p ? { ...p, work_schedule_type: e.target.value, days_off: [], schedule_anchor_date: '' } : p)}>
                                    <option value="">Selecionar...</option>
                                    <option value="5x2">5x2</option>
                                    <option value="6x1">6x1</option>
                                    <option value="12x36">12x36</option>
                                    <option value="Plantão">Plantão</option>
                                    <option value="horas">Horas por semana</option>
                                    <option value="cliente">Escala do cliente</option>
                                  </select>
                                </div>
                                {editLinkValues.work_schedule_type === 'horas' ? (
                                  <div>
                                    <label className="label text-xs">Horas por semana</label>
                                    <input className="input text-sm" type="number" step="0.5" min={1} max={168} placeholder="Ex: 30" value={editLinkValues.horas_semana}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, horas_semana: e.target.value } : p)} />
                                  </div>
                                ) : (
                                  <div>
                                    <label className="label text-xs">Horas por dia</label>
                                    <input className="input text-sm" type="number" min={1} max={24} placeholder="Ex: 8" value={editLinkValues.daily_hours}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, daily_hours: e.target.value } : p)} />
                                  </div>
                                )}
                                {editLinkValues.work_schedule_type === 'horas' && (
                                  <p className="col-span-2 text-[11px] text-ink-500 -mt-1">Ela escolhe os dias. A Jornada soma de segunda a domingo e avisa a semana que não fechou.</p>
                                )}
                                <HorarioVinculo compacto inicio={editLinkValues.work_start} fim={editLinkValues.work_end}
                                  onChange={(i, f) => setEditLinkValues(p => p ? { ...p, work_start: i, work_end: f } : p)}
                                    intervalo={editLinkValues.break_minutes} onIntervalo={v => setEditLinkValues(p => p ? { ...p, break_minutes: v } : p)} />
                                {(editLinkValues.work_schedule_type === '5x2' || editLinkValues.work_schedule_type === '6x1') && (() => {
                                  const maxOff = editLinkValues.work_schedule_type === '5x2' ? 2 : 1
                                  const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
                                  return (
                                    <div className="col-span-2">
                                      <label className="label text-xs">Dia(s) de folga — escolha {maxOff}</label>
                                      <div className="flex gap-1.5 flex-wrap mt-1">
                                        {DAYS.map((name, idx) => {
                                          const sel = editLinkValues.days_off.includes(idx)
                                          const dis = !sel && editLinkValues.days_off.length >= maxOff
                                          return (
                                            <button key={idx} type="button" disabled={dis}
                                              onClick={() => setEditLinkValues(p => p ? { ...p, days_off: sel ? p.days_off.filter(x => x !== idx) : [...p.days_off, idx] } : p)}
                                              className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${sel ? 'bg-primary-700 text-white border-primary-700' : dis ? 'bg-ink-50 text-ink-300 border-line' : 'bg-white text-ink-700 border-ink-300'}`}>
                                              {name}
                                            </button>
                                          )
                                        })}
                                      </div>
                                    </div>
                                  )
                                })()}
                                {editLinkValues.work_schedule_type === '12x36' && (
                                  <div className="col-span-2">
                                    <label className="label text-xs">Primeiro dia de trabalho da escala 12x36</label>
                                    <input className="input text-sm" type="date" value={editLinkValues.schedule_anchor_date}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, schedule_anchor_date: e.target.value } : p)} />
                                  </div>
                                )}
                                <div className="col-span-2">
                                  <label className="flex items-center gap-2 cursor-pointer select-none">
                                    <input
                                      type="checkbox"
                                      checked={editLinkValues.pay_full_salary}
                                      onChange={e => setEditLinkValues(p => p ? { ...p, pay_full_salary: e.target.checked } : p)}
                                      className="h-4 w-4 rounded border-ink-300 text-primary-600 focus:ring-primary-500"
                                    />
                                    <span className="text-sm text-ink-700">Pagar salário inteiro</span>
                                  </label>
                                  <p className="text-xs text-ink-500 mt-0.5 ml-6">Ignora cálculo proporcional do ciclo de pagamento.</p>
                                </div>
                                <div className="col-span-2">
                                  <label className="label text-xs">Dias esperados de trabalho no mês</label>
                                  <input className="input text-sm" type="number" min={1} max={31} placeholder="Automático pela escala (ex: 22)"
                                    value={editLinkValues.expected_days_month}
                                    onChange={e => setEditLinkValues(p => p ? { ...p, expected_days_month: e.target.value } : p)} />
                                  <p className="text-xs text-ink-500 mt-0.5">Valor-dia = salário ÷ este número. Vazio = calculado pela escala (5x2, 6x1, 12x36). Útil para 12x36 conforme o dia de início.</p>
                                </div>
                              </div>
                            )}

                            {/* Ajuda de custo da consultoria. No consultor fixo ela fica no cartão dele (vale para todos os clientes) */}
                            {isConsult && !consultSalario && (
                              <CampoAjuda valor={editLinkValues.cost_assistance} periodo={editLinkValues.ajuda_periodo}
                                onValor={v => setEditLinkValues(p => p ? { ...p, cost_assistance: v } : p)}
                                onPeriodo={v => setEditLinkValues(p => p ? { ...p, ajuda_periodo: v } : p)} />
                            )}
                            {consultSalario && (
                              <p className="text-xs text-ink-500">Ajuda de custo do consultor fixo: no cartão do consultor fixo, acima (vale para todos os clientes dele).</p>
                            )}

                            {/* Início vale para todos os tipos: antes a consultoria não tinha como corrigir */}
                            <div>
                              <label className="label text-xs">Data de início neste cliente</label>
                              <input className="input text-sm" type="date" value={editLinkValues.start_date}
                                onChange={e => setEditLinkValues(p => p ? { ...p, start_date: e.target.value } : p)} />
                              <p className="text-xs text-ink-500 mt-0.5">{isConsult ? 'Visitas e ajuda semanal contam a partir deste dia.' : 'Usado para calcular ciclo proporcional no pagamento.'}</p>
                            </div>

                            {/* Datas de pagamento — dia 8, 15 e 20 */}
                            <div className="border-t border-line pt-3 space-y-2">
                              <div className="flex items-center justify-between">
                                <label className="label text-xs mb-0">{isConsult && !consultSalario ? 'Dias de pagamento' : 'Como recebe'}</label>
                                {!editLinkValues.parcelas && (() => {
                                  const n = editLinkValues.payDays.length
                                  // Por visita não divide nada: cada quinzena paga as visitas feitas nela
                                  const total = isConsult && !consultSalario ? 0 : Number(editLinkValues.monthly_amount) || 0
                                  return n > 0 && total > 0 ? (
                                    <span className="text-xs text-ink-500">{n === 1 ? 'valor inteiro' : `R$ ${(total / n).toFixed(2)} em cada`}</span>
                                  ) : null
                                })()}
                              </div>
                              {isConsult && !consultSalario ? (
                                <div className="bg-white border border-line rounded-lg px-3 py-2 text-xs text-ink-600">
                                  Consultoria: pagamento quinzenal nos dias <strong>8</strong> e <strong>20</strong> (automático).
                                </div>
                              ) : editLinkValues.parcelas ? (
                                <>
                                  {!isConsult && <ComoRecebe datas podeDatas onDatas={() => setEditLinkValues(p => p ? { ...p, parcelas: null } : p)} />}
                                  <CampoDatasCombinadas parcelas={editLinkValues.parcelas} ini={editLinkValues.start_date || hojeISO()} fim={editLinkValues.contract_end_date}
                                    dia={Number(editLinkValues.payDays[0]) || 15}
                                    onChange={v => setEditLinkValues(p => p ? { ...p, parcelas: v } : p)} />
                                </>
                              ) : (
                                <>
                                {!isConsult && (
                                  <ComoRecebe datas={false} podeDatas={!!editLinkValues.contract_end_date}
                                    onDatas={() => setEditLinkValues(p => p ? { ...p, parcelas: sugerirOuVazio(p.start_date || hojeISO(), p.contract_end_date, Number(p.monthly_amount) || 0, Number(p.payDays[0]) || 15),
                                      ajuda_periodo: !(Number(p.cost_assistance) > 0) ? 'semana' : p.ajuda_periodo } : p)} />
                                )}
                                <div className="flex gap-3">
                                  {[8, 15, 20].map(day => {
                                    const checked = editLinkValues.payDays.includes(String(day))
                                    return (
                                      <label key={day} className="flex items-center gap-1.5 cursor-pointer">
                                        <input type="checkbox" className="rounded" checked={checked}
                                          onChange={e => setEditLinkValues(p => {
                                            if (!p) return p
                                            let days = e.target.checked
                                              ? [...p.payDays, String(day)].sort((a, b) => Number(a) - Number(b))
                                              : p.payDays.filter(d => d !== String(day))
                                            // Fixo: um dia só. Consultoria: um dia ou os dois 8 e 20. Outra combinação fica só com o que acabou de marcar
                                            if (days.length > 1 && (!isConsult || days.join() !== '8,20')) days = [String(day)]
                                            return { ...p, payDays: days }
                                          })} />
                                        <span className="text-sm font-medium">Dia {day}</span>
                                      </label>
                                    )
                                  })}
                                </div>
                                </>
                              )}
                              {!isConsult && !editLinkValues.parcelas && editLinkValues.payDays.length === 0 && (
                                <p className="text-xs text-amber-700">Selecione pelo menos um dia de pagamento.</p>
                              )}
                              {!editLinkValues.parcelas && <p className="text-[11px] text-ink-500">{isConsult ? 'Um dia (8, 15 ou 20) ou os dois: 8 e 20.' : 'Fixo recebe uma vez por mês: um dia só (8, 15 ou 20).'}</p>}
                            </div>

                            <div className="flex gap-2">
                              <button className="btn-primary btn-sm" onClick={() => updateLinkValues.mutate(editLinkValues)} disabled={updateLinkValues.isPending}>
                                {updateLinkValues.isPending ? 'Salvando...' : 'Salvar'}
                              </button>
                              <button className="btn-secondary btn-sm" onClick={() => setEditLinkValues(null)}>Cancelar</button>
                            </div>
                          </div>
                        )
                      })()}
                    </div>
                  </div>
                </div>
              )
              }
              // Encerrado vai pro fim da lista: quem está ativo é o que importa
              const lista = (links || []).filter(l => !ehTemporario(l)).slice().sort((a, b) => {
                const encA = vinculoEncerrado(a, hojeStr) ? 1 : 0
                const encB = vinculoEncerrado(b, hojeStr) ? 1 : 0
                return encA - encB
              })
              const idsFixo = new Set(grupoFixo.map(l => l.id))
              const idsClientesFixo = new Set(grupoFixo.map(l => l.client_id))
              return (
                <>
                  {grupoFixo.length > 0 && (
                    // Consultor fixo: UM vínculo (contrato, salário, dia de pagamento e
                    // horário padrão) com os clientes dentro, em lista compacta
                    <section className="card">
                      <div className="card-head">
                        <h3 className="section-title">Consultor fixo</h3>
                        <span className="text-[13px] text-ink-500">{grupoFixo.length} cliente{grupoFixo.length > 1 ? 's' : ''} · salário fixo todo mês, pela agenda</span>
                      </div>
                      <div className="p-4 md:p-5 space-y-4">

                      <input ref={contratoFixoRef} type="file" accept=".pdf,.doc,.docx" className="hidden"
                        onChange={e => { const file = e.target.files?.[0]; if (file) anexarContratoDoFixo(file); e.target.value = '' }} />

                      <div className="rounded-lg border border-line divide-y divide-line-soft">
                        {role === 'chefe' && (
                          <div className="px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[13px] text-ink-500">Salário</span>
                            {editandoSalarioFixo !== null ? (
                              <div className="flex items-center gap-1.5">
                                <input className="input text-sm w-28 py-1" type="number" step="0.01" autoFocus value={editandoSalarioFixo}
                                  onChange={e => setEditandoSalarioFixo(e.target.value)} placeholder="R$" />
                                <button className="btn-primary text-xs py-1" disabled={salvarSalarioDoFixo.isPending}
                                  onClick={() => salvarSalarioDoFixo.mutate(Number(editandoSalarioFixo))}>Salvar</button>
                                <button className="btn-icon" aria-label="Cancelar" title="Cancelar" onClick={() => setEditandoSalarioFixo(null)}><X size={16} strokeWidth={1.75} /></button>
                              </div>
                            ) : (
                              <button className="flex items-baseline gap-2" onClick={() => setEditandoSalarioFixo(salarioDoFixo > 0 ? String(salarioDoFixo) : '')}>
                                <span className="text-base font-semibold text-ink-900 tnum">{salarioDoFixo > 0 ? `${formatCurrency(salarioDoFixo)}/mês` : 'Definir'}</span>
                                <span className="text-xs text-primary-700">editar</span>
                              </button>
                            )}
                          </div>
                        )}

                        {role === 'chefe' && (
                          <div className="px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[13px] text-ink-500">Ajuda de custo</span>
                            {editandoAjudaFixo !== null ? (
                              <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                <div className="inline-flex rounded-lg border border-ink-200 p-0.5 text-xs">
                                  {([['semana', 'Semanal'], ['mes', 'Mensal']] as const).map(([k, r]) => (
                                    <button key={k} type="button" onClick={() => setPeriodoEditAjuda(k)}
                                      className={`px-2 py-1 rounded-md ${periodoEditAjuda === k ? 'bg-primary-700 text-white' : 'text-ink-600'}`}>{r}</button>
                                  ))}
                                </div>
                                <input className="input text-sm w-28 py-1" type="number" step="0.01" autoFocus value={editandoAjudaFixo}
                                  onChange={e => setEditandoAjudaFixo(e.target.value)} placeholder={periodoEditAjuda === 'semana' ? 'R$ por semana' : 'R$ por mês'} />
                                <button className="btn-primary text-xs py-1" disabled={salvarAjudaDoFixo.isPending}
                                  onClick={() => salvarAjudaDoFixo.mutate({ valor: Number(editandoAjudaFixo) || 0, periodo: periodoEditAjuda })}>Salvar</button>
                                <button className="btn-icon" aria-label="Cancelar" title="Cancelar" onClick={() => setEditandoAjudaFixo(null)}><X size={16} strokeWidth={1.75} /></button>
                                <p className="basis-full text-right text-[11px] text-ink-500">
                                  {periodoEditAjuda === 'semana' ? 'Paga toda segunda-feira, em Pagamentos → Ajuda de custo. Não entra na folha.' : 'Paga junto com o salário, na folha do mês.'}
                                </p>
                              </div>
                            ) : (
                              <button className="flex items-baseline gap-2" onClick={() => { setPeriodoEditAjuda(periodoAjudaFixo); setEditandoAjudaFixo(ajudaDoFixo > 0 ? String(ajudaDoFixo) : '') }}>
                                <span className="text-sm font-medium text-ink-900 tnum">{ajudaDoFixo > 0 ? (periodoAjudaFixo === 'semana' ? `${formatCurrency(ajudaDoFixo)}/semana · toda segunda` : `${formatCurrency(ajudaDoFixo)}/mês`) : 'Não tem'}</span>
                                <span className="text-xs text-primary-700">editar</span>
                              </button>
                            )}
                          </div>
                        )}

                        <div className="px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[13px] text-ink-500">Início do contrato</span>
                          {editandoInicioFixo !== null ? (
                            <div className="flex items-center gap-1.5">
                              <input className="input text-sm py-1" type="date" value={editandoInicioFixo} onChange={e => setEditandoInicioFixo(e.target.value)} />
                              <button className="btn-primary text-xs py-1" disabled={salvarInicioDoFixo.isPending}
                                onClick={() => salvarInicioDoFixo.mutate(editandoInicioFixo)}>Salvar</button>
                              <button className="btn-icon" aria-label="Cancelar" title="Cancelar" onClick={() => setEditandoInicioFixo(null)}><X size={16} strokeWidth={1.75} /></button>
                            </div>
                          ) : (
                            <button className="flex items-baseline gap-2" onClick={() => setEditandoInicioFixo(inicioDoFixo)}>
                              <span className="text-sm font-medium text-ink-900 tnum">{inicioDoFixo ? formatDate(inicioDoFixo) : '—'}</span>
                              <span className="text-xs text-primary-700">editar</span>
                            </button>
                          )}
                        </div>

                        <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                          <span className="text-[13px] text-ink-500">Pagamento</span>
                          <select className="input text-sm py-1 w-auto" value={diaPagtoFixo ? String(diaPagtoFixo) : ''}
                            disabled={salvarDiaPagtoFixo.isPending}
                            onChange={e => e.target.value && salvarDiaPagtoFixo.mutate(Number(e.target.value))}>
                            {!diaPagtoFixo && <option value="">Escolher dia</option>}
                            {[8, 15, 20].map(d => <option key={d} value={d}>Todo dia {d}</option>)}
                          </select>
                        </div>

                        <div className="px-3 py-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] text-ink-500">Horário padrão</span>
                            {editandoHorarioFixo === null && (
                              <button className="flex items-baseline gap-2"
                                onClick={() => setEditandoHorarioFixo({ inicio: horarioPadraoFixo?.inicio || '', fim: horarioPadraoFixo?.fim || '', intervalo: horarioPadraoFixo?.intervalo ? String(horarioPadraoFixo.intervalo) : '' })}>
                                <span className="text-sm font-medium text-ink-900 tnum">
                                  {horarioPadraoFixo ? `${horarioPadraoFixo.inicio}–${horarioPadraoFixo.fim}${horarioPadraoFixo.intervalo ? ` · ${horarioPadraoFixo.intervalo}min intervalo` : ''}` : 'Sem horário'}
                                </span>
                                <span className="text-xs text-primary-700">editar</span>
                              </button>
                            )}
                          </div>
                          {editandoHorarioFixo !== null && (
                            <div className="space-y-2">
                              <div className="grid grid-cols-3 gap-2">
                                <div><label className="label text-xs">Entrada</label><input className="input text-sm" type="time" value={editandoHorarioFixo.inicio} onChange={e => setEditandoHorarioFixo(p => p && { ...p, inicio: e.target.value })} /></div>
                                <div><label className="label text-xs">Saída</label><input className="input text-sm" type="time" value={editandoHorarioFixo.fim} onChange={e => setEditandoHorarioFixo(p => p && { ...p, fim: e.target.value })} /></div>
                                <div><label className="label text-xs">Intervalo (min)</label><input className="input text-sm" type="number" min={0} placeholder="0" value={editandoHorarioFixo.intervalo} onChange={e => setEditandoHorarioFixo(p => p && { ...p, intervalo: e.target.value })} /></div>
                              </div>
                              <p className="text-[11px] text-ink-500">Vale para todos os clientes, menos os que têm horário próprio.</p>
                              <div className="flex gap-2">
                                <button className="btn-primary text-xs" disabled={salvarHorarioPadrao.isPending} onClick={() => salvarHorarioPadrao.mutate(editandoHorarioFixo)}>Salvar</button>
                                <button className="btn-secondary text-xs" onClick={() => setEditandoHorarioFixo(null)}>Cancelar</button>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                          <span className="text-[13px] text-ink-500">Contrato</span>
                          {contratoDoFixo ? (
                            <div className="flex items-center gap-3">
                              <Pill tom="done">Anexado</Pill>
                              <SignedLink value={contratoDoFixo} bucket="arquivos" className="link-action">ver</SignedLink>
                              <button className="text-[13px] text-ink-500 hover:underline underline-offset-2" disabled={enviandoContratoFixo} onClick={() => contratoFixoRef.current?.click()}>
                                {enviandoContratoFixo ? 'Enviando…' : 'trocar'}
                              </button>
                            </div>
                          ) : (
                            <button className="btn-primary btn-sm" disabled={enviandoContratoFixo} onClick={() => contratoFixoRef.current?.click()}>
                              <Upload size={14} strokeWidth={1.75} /> {enviandoContratoFixo ? 'Enviando…' : 'Anexar contrato'}
                            </button>
                          )}
                        </div>
                      </div>

                      {principalDoFixo && (
                        <HorasDoContrato employeeId={id!} principalId={principalDoFixo.id}
                          clientes={lista.filter(l => idsFixo.has(l.id)).map(l => ({
                            id: l.id, client_id: (l as { client_id?: string | null }).client_id ?? (l as { client?: { id?: string } }).client?.id ?? null,
                            nome: (l as { client?: { name?: string } }).client?.name || '—',
                            horas_semana: (l as { horas_semana?: number | null }).horas_semana,
                            contrato_horas_semana: (l as { contrato_horas_semana?: number | null }).contrato_horas_semana,
                            break_minutes: (l as { break_minutes?: number | null }).break_minutes,
                          }))} />
                      )}

                      <div>
                        <p className="lbl mb-1.5">Clientes</p>
                        <div className="space-y-1.5">
                          {lista.filter(l => idsFixo.has(l.id)).map(l => {
                            const h = horarioDoCliente(l)
                            const proprio = !!h && chaveHorario(h) !== chaveHorario(horarioPadraoFixo)
                            const aberto = clienteAbertoNoFixo === l.id
                            const freq = campoFixo<string>(l, 'visit_frequency')
                            const horas = Number(l.weekly_hours_quota) || 0
                            const info = [freq === 'Avulso' ? 'Em aberto' : freq, horas ? `${String(horas).replace('.', ',')}h/visita` : null,
                              !horas && Number((l as { monthly_hours_quota?: number }).monthly_hours_quota) > 0 ? `${String((l as { monthly_hours_quota?: number }).monthly_hours_quota).replace('.', ',')}h/mês` : null,
                              proprio ? `horário próprio ${h!.inicio}–${h!.fim}` : null].filter(Boolean).join(' · ')
                            return (
                              <div key={l.id} className="rounded-lg bg-white border border-line">
                                <div className="flex items-center gap-2 px-3 py-2">
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium text-ink-900 truncate">{(l as { client?: { name?: string } }).client?.name}</p>
                                    <p className="text-xs text-ink-500 truncate">{info || 'Sem horas definidas'}</p>
                                  </div>
                                  <button className="btn-ghost btn-sm shrink-0"
                                    onClick={() => {
                                      if (aberto) { setClienteAbertoNoFixo(null); setEditLinkValues(null) }
                                      else { setClienteAbertoNoFixo(l.id); abrirEdicaoDoVinculo(l) }
                                    }}>
                                    {aberto ? 'Fechar' : 'Editar'}
                                  </button>
                                </div>
                                {aberto && <div className="border-t border-line-soft">{cardDoVinculo(l, true)}</div>}
                              </div>
                            )
                          })}
                        </div>
                      </div>

                      {novoClienteFixo ? (
                        <div className="rounded-lg border border-line bg-ink-50/40 p-4 space-y-3">
                          <p className="text-sm font-semibold text-ink-900">Adicionar cliente</p>
                          <div>
                            <label className="label text-xs">Cliente *</label>
                            <select className="input" value={novoClienteFixo.client_id}
                              onChange={e => setNovoClienteFixo(p => p && { ...p, client_id: e.target.value })}>
                              <option value="">Escolher cliente…</option>
                              {(clientsForCoverage || []).filter(c => !idsClientesFixo.has(c.id)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="label text-xs">Frequência</label>
                              <select className="input text-sm" value={novoClienteFixo.frequencia}
                                onChange={e => setNovoClienteFixo(p => p && { ...p, frequencia: e.target.value })}>
                                <option value="Semanal">Semanal</option>
                                <option value="Quinzenal">Quinzenal</option>
                                <option value="Mensal">Mensal</option>
                                <option value="Avulso">Em aberto</option>
                              </select>
                            </div>
                            <div>
                              <label className="label text-xs">Horas por visita</label>
                              <input className="input text-sm" inputMode="decimal" placeholder="Sem horas"
                                value={novoClienteFixo.horas} onChange={e => setNovoClienteFixo(p => p && { ...p, horas: e.target.value })} />
                            </div>
                          </div>
                          <label className="flex items-center gap-2 text-sm text-ink-700">
                            <input type="checkbox" className="rounded" checked={novoClienteFixo.horarioProprio}
                              onChange={e => setNovoClienteFixo(p => p && { ...p, horarioProprio: e.target.checked })} />
                            Horário diferente do padrão{horarioPadraoFixo ? ` (${horarioPadraoFixo.inicio}–${horarioPadraoFixo.fim})` : ''}
                          </label>
                          {novoClienteFixo.horarioProprio && (
                            <div className="grid grid-cols-2 gap-2">
                              <div><label className="label text-xs">Entrada</label><input className="input text-sm" type="time" value={novoClienteFixo.inicio} onChange={e => setNovoClienteFixo(p => p && { ...p, inicio: e.target.value })} /></div>
                              <div><label className="label text-xs">Saída</label><input className="input text-sm" type="time" value={novoClienteFixo.fim} onChange={e => setNovoClienteFixo(p => p && { ...p, fim: e.target.value })} /></div>
                            </div>
                          )}
                          <div className="flex gap-2">
                            <button className="btn-primary text-sm flex-1" disabled={!novoClienteFixo.client_id || salvarClienteNoFixo.isPending}
                              onClick={() => salvarClienteNoFixo.mutate(novoClienteFixo)}>
                              {salvarClienteNoFixo.isPending ? 'Adicionando…' : 'Adicionar'}
                            </button>
                            <button className="btn-secondary text-sm" onClick={() => setNovoClienteFixo(null)}>Cancelar</button>
                          </div>
                        </div>
                      ) : (
                        <button className="btn-secondary w-full" onClick={adicionarClienteAoFixo}><Plus size={16} strokeWidth={1.75} />Adicionar cliente</button>
                      )}
                      <p className="hint">
                        Ela recebe o salário todo mês. Em <strong>Pagamentos</strong> aparece quantas consultorias da agenda ela fez —
                        se faltou alguma, você decide se desconta. Encerrar um cliente não muda o salário.
                      </p>
                      </div>
                    </section>
                  )}
                  {lista.filter(l => !idsFixo.has(l.id)).map(l => cardDoVinculo(l))}
                </>
              )
            })()}
          </div>
          {/* O botão de anexar contrato só existia na lista de Clientes Vinculados,
              que exclui freela. Como o freela também pode exigir contrato — e sem
              ele o portal fica bloqueado — a pessoa ficava travada sem nenhum lugar
              para resolver. O input de arquivo é o mesmo, declarado acima.
              (12/2026: temporários vêm depois dos vínculos que ficam, com rótulo próprio) */}
          {(links || []).some(l => ehTemporario(l)) && (
          <div className="space-y-3 pt-2">
            <h3 className="lbl">Temporários e coberturas</h3>
            {(links || []).filter(l => ehTemporario(l)).map(l => {
              const startDate = (l as { start_date?: string }).start_date
              const endDate = (l as { contract_end_date?: string }).contract_end_date
              const dailyRate = (l as { daily_rate?: number }).daily_rate
              const coverageType = (l as { coverage_type?: string }).coverage_type
              const contratoExigido = (l as { contract_required?: boolean }).contract_required
              const contratoArquivo = (l as { contract_file_url?: string }).contract_file_url
              const linkUnits = (l as { link_units?: { unit_id: string; unit_name: string }[] }).link_units || []
              const isExtending = extendLinkId === l.id
              const expired = vinculoEncerrado(l, hojeStr)
              return (
                <div key={l.id} className={`card p-4 md:p-5 space-y-3 ${expired ? 'bg-ink-50/60' : ''}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap">
                        <p className="text-[15px] leading-[22px] font-semibold text-ink-900">{(l as { client?: { name: string } }).client?.name || '—'}</p>
                        {coverageType && <span className="text-[13px] text-ink-500">{coverageType}</span>}
                      </div>
                      {linkUnits.length > 0 && (
                        <p className="text-xs text-ink-500 mt-0.5">{linkUnits.map(u => u.unit_name).join(', ')}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-[13px] text-ink-500">
                        {startDate && <span>Início <Stamp>{formatDate(startDate)}</Stamp></span>}
                        {endDate && (expired
                          ? <Pill tom="muted">Encerrado em {formatDate(endDate)}</Pill>
                          : <span>Até <Stamp>{formatDate(endDate)}</Stamp></span>)}
                        {role === 'chefe' && dailyRate ? <span>Diária <Stamp>{formatCurrency(Number(dailyRate))}</Stamp></span> : null}
                        {liberacaoDoPonto(l.id, (l as { ponto_liberado_ate?: string | null }).ponto_liberado_ate)}
                      </div>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <button className="btn-ghost btn-sm" onClick={() => { setExtendLinkId(isExtending ? null : l.id); setNewEndDate(endDate || '') }}>
                        {isExtending ? 'Cancelar' : 'Estender'}
                      </button>
                      <button className="btn-ghost btn-sm hover:!text-red-700"
                        title="Encerrar contrato — registra o último dia, o motivo e o distrato. Nada é apagado."
                        onClick={() => setEncerrandoLink(l as VinculoParaEncerrar)}>
                        {(l as { ended_at?: string }).ended_at ? 'Encerramento' : 'Encerrar'}
                      </button>
                    </div>
                  </div>
                  {isExtending && (
                    <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-line-soft">
                      <label className="label !mb-0" htmlFor={`fim-${l.id}`}>Nova data fim</label>
                      <input id={`fim-${l.id}`} type="date" className="input flex-1 min-w-[9rem]" value={newEndDate} onChange={e => setNewEndDate(e.target.value)} />
                      <button className="btn-primary btn-sm" disabled={!newEndDate || extendCoverage.isPending} onClick={() => extendCoverage.mutate({ linkId: l.id, endDate: newEndDate })}>Salvar</button>
                    </div>
                  )}

                  {/* Contrato do freela — sem isto o portal dela fica bloqueado */}
                  {contratoExigido && (
                    contratoArquivo ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-line-soft">
                        <Pill tom="done">Contrato assinado anexado</Pill>
                        <div className="flex items-center gap-3">
                          <SignedLink value={contratoArquivo} bucket="arquivos" className="link-action">
                            Ver contrato
                          </SignedLink>
                          <button onClick={() => { setUploadingLinkId(l.id); setTimeout(() => linkFileRef.current?.click(), 50) }}
                            className="btn-secondary btn-sm" disabled={uploadingLinkId === l.id}>
                            <Upload size={14} strokeWidth={1.75} /> {uploadingLinkId === l.id ? 'Enviando…' : 'Trocar'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="notice flex-wrap items-center justify-between">
                        <span className="leading-snug">
                          <strong>Falta o contrato assinado.</strong> O portal dela está bloqueado até você anexar.
                        </span>
                        <button onClick={() => { setUploadingLinkId(l.id); setTimeout(() => linkFileRef.current?.click(), 50) }}
                          className="btn-primary btn-sm shrink-0" disabled={uploadingLinkId === l.id}>
                          <Upload size={14} strokeWidth={1.75} /> {uploadingLinkId === l.id ? 'Enviando…' : 'Anexar contrato'}
                        </button>
                      </div>
                    )
                  )}
                </div>
              )
            })}
          </div>
          )}
        </div>
      )}

      {/* PAGAMENTOS (somente chefe) */}
      {tab === 'pagamentos' && vePagamentos && (
        <div className="space-y-5">
        {/* Partes do pagamento: o mês (folha), reembolsos, ajuda de custo e o que já foi lançado */}
        <div className="toolbar">
          <Segmentos<typeof subPag> rotulo="Parte do pagamento" valor={subPag} onChange={setSubPag}
            opcoes={[{ valor: 'mes', rotulo: 'Mês' }, { valor: 'reembolsos', rotulo: 'Reembolsos' }, { valor: 'ajuda', rotulo: 'Ajuda de custo' }, { valor: 'lancamentos', rotulo: 'Lançamentos' }]} />
          {subPag !== 'mes' && subPag !== 'lancamentos' && <input className="input w-full sm:w-44" type="month" aria-label="Mês" value={payMonth} onChange={e => e.target.value && setPayMonth(e.target.value)} />}
        </div>
        {subPag === 'mes' && <FolhaResumo employeeId={id!} employeeName={(employee as { full_name?: string })?.full_name || ''} links={links || []} payMonth={payMonth} onMonthChange={setPayMonth} />}
        {subPag === 'ajuda' && <div className="card p-4 md:p-5"><AjudaDaPessoa employeeId={id!} mes={payMonth} /></div>}
        {subPag === 'lancamentos' && <div className="card p-4 md:p-5"><LancamentosDaPessoa employeeId={id!} /></div>}
        {subPag === 'reembolsos' && (
          <Cartao titulo="Gastos e reembolsos" semPadding
            acao={
              <button className="btn-secondary btn-sm" onClick={() => setShowExpForm(p => !p)}>
                <Plus size={14} strokeWidth={1.75} /> Novo gasto
              </button>
            }>
            {/* Hidden receipt input */}
            <input
              ref={expReceiptRef}
              type="file"
              className="hidden"
              accept=".pdf,.jpg,.jpeg,.png"
              onChange={e => {
                const file = e.target.files?.[0]
                if (file && pendingExpUpload) uploadExpReceipt(pendingExpUpload, file)
                e.target.value = ''
              }}
            />

            {showExpForm && (
              <div className="m-4 md:m-5 rounded-lg border border-line bg-ink-50/40 p-4 space-y-3">
                <input className="input w-full" placeholder="Descrição *" aria-label="Descrição" value={expForm.description} onChange={e => setExpForm(p => ({ ...p, description: e.target.value }))} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input className="input" type="number" placeholder="Valor R$ *" aria-label="Valor" value={expForm.amount} onChange={e => setExpForm(p => ({ ...p, amount: e.target.value }))} />
                  <select className="input" aria-label="Categoria" value={expForm.category} onChange={e => setExpForm(p => ({ ...p, category: e.target.value }))}>
                    <option>Reembolso</option>
                    <option>Ajuda de Custo</option>
                    <option>Vale Transporte</option>
                    <option>Alimentação</option>
                    <option>Material</option>
                    <option>Outro</option>
                    <option value="Adiantamento">Adiantamento (desconta do pagamento)</option>
                  </select>
                </div>
                <input className="input w-full" placeholder="Observação (opcional)" aria-label="Observação" value={expForm.notes} onChange={e => setExpForm(p => ({ ...p, notes: e.target.value }))} />
                <div className="flex gap-2">
                  <button
                    className="btn-primary"
                    onClick={() => addExpense.mutate()}
                    disabled={addExpense.isPending || !expForm.description || !expForm.amount}
                  >
                    {addExpense.isPending ? 'Salvando...' : 'Registrar'}
                  </button>
                  <button className="btn-ghost" onClick={() => setShowExpForm(false)}>Cancelar</button>
                </div>
              </div>
            )}

            {expenses && expenses.length > 0 ? (
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Descrição</th>
                    <th>Categoria</th>
                    <th className="num">Valor</th>
                    <th className="actions"><span className="sr-only">Comprovante</span></th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map(exp => (
                    <tr key={exp.id}>
                      <td data-label="Descrição">
                        <span className="font-medium">{exp.description}</span>
                        {exp.notes && <span className="block text-xs text-ink-500 font-normal">{exp.notes}</span>}
                      </td>
                      <td data-label="Categoria" className="text-ink-500">{exp.category}</td>
                      <td data-label="Valor" className="num"><Stamp>{formatCurrency(Number(exp.amount))}</Stamp></td>
                      <td data-label="Comprovante" className="actions">
                        {(exp as { receipt_url?: string }).receipt_url ? (
                          <SignedLink value={(exp as { receipt_url?: string }).receipt_url} bucket="arquivos" className="link-action inline-flex items-center gap-1">
                            <ExternalLink size={14} strokeWidth={1.75} />Ver
                          </SignedLink>
                        ) : (
                          <button
                            className="link-action inline-flex items-center gap-1"
                            disabled={uploadingExpId === exp.id}
                            onClick={() => { setPendingExpUpload(exp.id); expReceiptRef.current?.click() }}
                          >
                            <Upload size={14} strokeWidth={1.75} /> {uploadingExpId === exp.id ? '…' : 'comprovante'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2} data-label="">Total gastos</td>
                    <td className="num" data-label=""><Stamp>{formatCurrency(expenses.reduce((s, e) => s + Number(e.amount), 0))}</Stamp></td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            ) : (
              <div className="empty-state">
                <p className="empty-text">Nenhum gasto registrado em {payMonth}.</p>
              </div>
            )}
          </Cartao>
        )}
        </div>
      )}

      {/* AGENDA */}
      {tab === 'agenda' && (
        <div className="space-y-5">
          <div className="toolbar">
            <input type="month" className="input w-full sm:w-44" aria-label="Mês da agenda" value={agendaMonth} onChange={e => setAgendaMonth(e.target.value)} />
            <div className="flex items-center gap-2">
              <button className="btn-secondary" onClick={imprimirAgenda}
                title="Imprime (ou salva em PDF) a agenda em calendário, com o nome de cada visita no dia">
                <Download size={16} strokeWidth={1.75} />Baixar PDF
              </button>
              <button onClick={() => setShowAgendaForm(true)} className="btn-primary"><Plus size={16} strokeWidth={1.75} />Marcar dia</button>
            </div>
          </div>

          {/* Calendário do mês — igual ao da Supervisão (pedido de 19/10/2026): o
              nome de cada visita aparece no dia, com a cor da situação, para
              printar e mostrar sem precisar clicar. Dia = marcar; nome = editar. */}
          {(() => {
            const [yr, mo] = agendaMonth.split('-').map(Number)
            const firstWeekday = new Date(yr, mo - 1, 1).getDay()
            const daysInMonth = new Date(yr, mo, 0).getDate()
            const todayStr = hojeISO()
            const itens = (agendaItems || []) as ItemAgenda[]
            // Dias que vêm da ESCALA (fixo/plantão). Quem é consultoria ou freela
            // não tem escala e devolve lista vazia — pra esses só valem os dias
            // lançados. Assim o mesmo calendário serve aos três tipos.
            const diasEscala = new Set(
              (links || []).flatMap(l => diasDaEscala(l as LinkEscala, agendaMonth)),
            )
            const temFolga = itens.some(a => situacaoAgenda(a) === 'folga')
            return (
              <div className="card p-3 md:p-5">
                <div className="grid grid-cols-7 gap-1 text-center lbl mb-1.5">
                  {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(d => <div key={d}>{d}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: firstWeekday }).map((_, i) => <div key={'b' + i} />)}
                  {Array.from({ length: daysInMonth }).map((_, i) => {
                    const dateStr = `${agendaMonth}-${String(i + 1).padStart(2, '0')}`
                    const doDia = itens.filter(a => a.planned_date === dateStr)
                      .sort((x, y) => (x.planned_time || '').localeCompare(y.planned_time || ''))
                    const naEscala = diasEscala.has(dateStr)
                    const isToday = dateStr === todayStr
                    const marcar = () => { setEditAgendaId(null); setAgendaForm(p => ({ ...p, planned_date: dateStr })); setShowAgendaForm(true) }
                    return (
                      <div key={dateStr} role="button" tabIndex={0} onClick={marcar} onKeyDown={e => { if (e.key === 'Enter') marcar() }}
                        title={doDia.length ? doDia.map(a => [a.planned_time?.slice(0, 5), a.client?.name, a.unit?.name].filter(Boolean).join(' · ')).join('\n')
                          : naEscala ? 'Dia da escala — clique para marcar um extra ou anotar algo' : 'Clique para marcar este dia'}
                        className={`min-h-[3.25rem] sm:min-h-[4.75rem] rounded-lg border p-1 text-left cursor-pointer transition-colors hover:bg-ink-50
                          ${isToday ? 'border-primary-600 bg-[var(--today-bg)]' : 'border-line-soft'} ${naEscala && !doDia.length && !isToday ? 'bg-ink-100/70' : ''}`}>
                        <span className={`text-[11px] tnum ${isToday ? 'text-primary-700 font-semibold' : naEscala ? 'text-ink-900 font-medium' : 'text-ink-500'}`}>{i + 1}</span>
                        <div className="mt-0.5 space-y-0.5">
                          {doDia.slice(0, 4).map(a => (
                            <button key={a.id} type="button" title={`Editar · ${[a.planned_time?.slice(0, 5), a.client?.name, a.unit?.name].filter(Boolean).join(' · ')}`}
                              onClick={e => { e.stopPropagation(); editarAgenda(a) }}
                              className="flex items-start gap-1 min-w-0 w-full text-left rounded hover:bg-white">
                              <span className={`dot mt-[3px] ${COR_SITUACAO[situacaoAgenda(a)]}`} />
                              <span className="hidden sm:block min-w-0 text-[10px] leading-tight text-ink-700">
                                <span className="line-clamp-2 break-words">{a.client?.name || '—'}</span>
                                {a.unit?.name && <span className="block truncate text-ink-400">{a.unit.name}</span>}
                              </span>
                            </button>
                          ))}
                          {doDia.length > 4 && <span className="text-[10px] text-ink-400">+{doDia.length - 4}</span>}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-ink-500">
                  <span className="flex items-center gap-1.5"><span className="dot dot-attention" />Agendada</span>
                  <span className="flex items-center gap-1.5"><span className="dot dot-done" />Realizada</span>
                  <span className="flex items-center gap-1.5"><span className="dot dot-late" />Não realizada / sem registro</span>
                  {temFolga && <span className="flex items-center gap-1.5"><span className="dot dot-muted" />Folga</span>}
                  {diasEscala.size > 0 && <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-ink-100 border border-line inline-block" />Dia da escala</span>}
                  <span className="text-ink-500 sm:ml-auto">Toque num dia para marcar · no nome para editar</span>
                </div>
              </div>
            )
          })()}

          {showAgendaForm && (
            <div className="card p-4 md:p-5 space-y-4">
              <h3 className="section-title">
                {editAgendaId ? 'Editar dia da agenda' : 'Marcar dia na agenda'}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="label">Data *</label>
                  <input type="date" className="input" value={agendaForm.planned_date} onChange={e => setAgendaForm(p => ({ ...p, planned_date: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Hora <span className="text-ink-500 font-normal">(opcional)</span></label>
                  <input type="time" className="input" value={agendaForm.planned_time} onChange={e => setAgendaForm(p => ({ ...p, planned_time: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Cliente *</label>
                  {/* Freela também tem agenda — a lista de permissões logo acima já
                      trata Consultoria e Volante igual. Aqui só Consultoria entrava,
                      então em quem é freela o campo abria vazio e não dava pra salvar.
                      Deduplica por cliente: dois vínculos no mesmo cliente (fixo +
                      cobertura) repetiam o nome duas vezes na lista. */}
                  {(() => {
                    // Todo cliente onde a pessoa tem vínculo. Restringir a
                    // Consultoria/Freela deixava de fora o Fixo em 12x36 e
                    // plantão, que é justamente quem precisa ter os dias
                    // marcados um a um — foi o caso do Guilherme.
                    // Vínculo encerrado não entra: não se marca dia onde ela já saiu.
                    const clientesAgenda = Array.from(new Map(
                      (links || [])
                        .filter(l => vinculoAtivo(l))
                        .map(l => l.client as { id: string; name: string })
                        .filter(c => c?.id)
                        .map(c => [c.id, c] as const)
                    ).values())
                    if (clientesAgenda.length === 0) {
                      return (
                        <div className="notice text-xs">
                          <span>
                            Esta pessoa ainda não está vinculada a nenhum cliente. Crie o vínculo em
                            <strong> Clientes → Vincular</strong> e os dias poderão ser marcados aqui.
                          </span>
                        </div>
                      )
                    }
                    return (
                      <select className="input" value={agendaForm.client_id} onChange={e => setAgendaForm(p => ({ ...p, client_id: e.target.value, unit_id: '' }))}>
                        <option value="">Selecionar...</option>
                        {clientesAgenda.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    )
                  })()}
                </div>
                {agendaClientUnits && agendaClientUnits.length > 0 && (
                  <div>
                    <label className="label">Unidade</label>
                    <select className="input" value={agendaForm.unit_id} onChange={e => setAgendaForm(p => ({ ...p, unit_id: e.target.value }))}>
                      <option value="">Todas</option>
                      {agendaClientUnits.map((u: { id: string; name: string }) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>
                )}
                <div>
                  <label className="label">Horas esperadas <span className="text-ink-500 font-normal">(opcional)</span></label>
                  <input className="input" type="number" min={0.5} step="0.5" placeholder="Ex: 4" value={agendaForm.hours_expected} onChange={e => setAgendaForm(p => ({ ...p, hours_expected: e.target.value }))} />
                </div>
                <div className={agendaClientUnits && agendaClientUnits.length > 0 ? 'col-span-2' : 'col-span-2'}>
                  <label className="label">Obs. (opcional)</label>
                  <input className="input" value={agendaForm.notes} onChange={e => setAgendaForm(p => ({ ...p, notes: e.target.value }))} />
                </div>
              </div>
              <div className="flex gap-2">
                <button className="btn-primary" onClick={() => addAgendaItem.mutate()} disabled={!agendaForm.planned_date || !agendaForm.client_id || addAgendaItem.isPending}>Salvar</button>
                <button className="btn-secondary" onClick={() => { setShowAgendaForm(false); setAgendaForm({ client_id: '', unit_id: '', planned_date: '', planned_time: '', notes: '', hours_expected: '' }) }}>Cancelar</button>
              </div>
            </div>
          )}

          {/* Lista do mês: o calendário já mostra os nomes; aqui ficam os detalhes e o apagar (recolhida) */}
          <Secao titulo="Dias marcados no mês" semPadding
            resumo={agendaItems?.length ? `${agendaItems.length} dia${agendaItems.length > 1 ? 's' : ''}` : agendaItems ? 'nenhum' : undefined}>
            {agendaItems?.length === 0 && <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhuma data agendada para este mês.</p>}
            <ul className="divide-y divide-line-soft">
            {(agendaItems || []).map((a: { id: string; planned_date: string; planned_time?: string; client?: { name?: string }; unit?: { name?: string }; notes?: string; rescheduled_at?: string; original_date?: string; hours_expected?: number; created_by_admin?: boolean }) => (
              <li key={a.id} className="flex items-center justify-between px-4 md:px-5 py-3 gap-3">
                <div className="flex items-center gap-x-3 gap-y-1 min-w-0 flex-wrap">
                  <Stamp>{formatDate(a.planned_date)}{a.planned_time ? ` · ${a.planned_time.slice(0, 5)}` : ''}</Stamp>
                  <span className="text-sm text-ink-900">{a.client?.name || '-'}</span>
                  {a.unit?.name && <span className="text-xs text-ink-500">{a.unit.name}</span>}
                  {a.hours_expected && <span className="text-xs text-ink-500 tnum">{a.hours_expected}h</span>}
                  {a.notes && <span className="text-xs text-ink-500 italic truncate">"{a.notes}"</span>}
                  {a.rescheduled_at && <Pill tom="attention">Remarcado</Pill>}
                  {a.created_by_admin && <span className="text-xs text-ink-500">fixo</span>}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {confirmDelAgenda === a.id ? (
                    <>
                      <button onClick={() => { deleteAgendaItem.mutate(a.id); setConfirmDelAgenda(null) }}
                        className="btn-danger btn-sm">
                        Confirmar
                      </button>
                      <button onClick={() => setConfirmDelAgenda(null)}
                        className="btn-ghost btn-sm">Cancelar</button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => editarAgenda(a as ItemAgenda)}
                        className="btn-ghost btn-sm">
                        Editar
                      </button>
                      <button onClick={() => setConfirmDelAgenda(a.id)}
                        title="Apagar este dia da agenda" aria-label="Apagar este dia da agenda"
                        className="btn-icon hover:!text-red-700">
                        <Trash2 size={16} strokeWidth={1.75} />
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
            </ul>
          </Secao>

          {/* Quem monta a agenda — consultoria e freela (freela é onde mais importa:
              se ela monta os próprios dias, recebe pelos dias que ela escolheu) */}
          {(links || []).filter(l => l.service_type === 'Consultoria' || l.service_type === 'Volante' || pagaPorDiaria(l)).length > 0 && (
            <Secao titulo="Quem monta a agenda" semPadding>
              <ul className="divide-y divide-line-soft">
              {(links || []).filter(l => l.service_type === 'Consultoria' || l.service_type === 'Volante' || pagaPorDiaria(l)).map(l => {
                const mode = (l as { agenda_mode?: string }).agenda_mode || 'colaborador'
                return (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-4 md:px-5 py-3 flex-wrap">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-900">
                        {(l.client as { name?: string })?.name || '—'}
                        {pagaPorDiaria(l) && <span className="ml-2 text-xs font-normal text-ink-500">por diária</span>}
                      </p>
                      <p className="text-xs text-ink-500">{mode === 'gestor' ? 'O RH monta a agenda (ela só vê)' : 'O colaborador monta a própria agenda'}</p>
                    </div>
                    <div className="segmented shrink-0" role="group" aria-label="Quem monta a agenda">
                      {([['colaborador', 'Colaborador'], ['gestor', 'RH monta']] as const).map(([v, t]) => (
                        <button key={v} type="button" aria-pressed={mode === v} onClick={() => setAgendaMode.mutate({ linkId: l.id, mode: v })}>
                          {t}
                        </button>
                      ))}
                    </div>
                  </li>
                )
              })}
              </ul>
            </Secao>
          )}
        </div>
      )}

      {/* VISITAS REALIZADAS */}
      {tab === 'visitas' && (() => {
        const durMin = (a?: string, b?: string) => {
          if (!a || !b) return 0
          const [h1, m1] = a.slice(0,5).split(':').map(Number)
          const [h2, m2] = b.slice(0,5).split(':').map(Number)
          return Math.max(0, (h2*60+m2)-(h1*60+m1))
        }
        const fmtH = (m: number) => `${Math.floor(m/60)}h${m%60>0?m%60+'min':''}`
        const visits = (visitHistory || []) as { id: string; visit_date: string; client_id?: string; client?: { name?: string }; unit_name?: string; check_in?: string; check_out?: string; break_start?: string; break_end?: string; visit_rate?: number; is_unavailable?: boolean; unavailability_reason?: string; observations?: string; is_holiday?: boolean; atestado_url?: string; report_url?: string; is_extra?: boolean; extra_approval?: string; extra_amount?: number; is_swap?: boolean }[]
        const realized = visits.filter(v => !v.is_unavailable && v.check_in && v.check_out)
        const totalMin = realized.reduce((s, v) => s + minutosLiquidos(v, intervaloDoCliente(v.client_id)), 0)
        const totalVal = realized.reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
        const faltas = visits.filter(v => v.is_unavailable)
        const feriados = visits.filter(v => v.is_holiday)
        const comRelatorio = realized.filter(v => v.report_url).length
        // Relatório exigido: vínculo Consultoria sempre; Volante em qualquer cobertura. Fixo puro não exige.
        const reportRequired = (v: { client_id?: string }) => {
          const lk = (links || []).find(l => (l as { client_id?: string }).client_id === v.client_id)
          return !!lk && (lk.service_type === 'Consultoria' || lk.service_type === 'Volante' || pagaPorDiaria(lk))
        }
        const semRelatorio = realized.filter(v => !v.report_url && reportRequired(v)).length

        return (
          <div className="space-y-5">
            <div className="toolbar">
              <input type="month" className="input w-full sm:w-44" aria-label="Mês das visitas" value={visMonth} onChange={e => setVisMonth(e.target.value)} />
              <div className="flex items-center gap-2">
                <button
                  className="btn-secondary"
                  onClick={() => {
                    const rows = realized.map(v => {
                      const net = minutosLiquidos(v, intervaloDoCliente(v.client_id))
                      return `<tr><td>${formatDate(v.visit_date)}</td><td>${v.client?.name||'-'}</td><td>${v.unit_name||'-'}</td><td>${v.check_in?.slice(0,5)||'-'}</td><td>${v.check_out?.slice(0,5)||'-'}</td><td>${fmtH(net)}</td>${vePagamentos ? `<td>${v.visit_rate?'R$ '+Number(v.visit_rate).toFixed(2):'-'}</td>` : ''}</tr>`
                    }).join('')
                    const w = window.open('', '_blank')!
                    w.document.write(`<html><head><title>Visitas ${visMonth}</title><style>body{font-family:Arial;padding:24px}table{width:100%;border-collapse:collapse;margin-top:12px}th{background:#f3f4f6;padding:8px;text-align:left;font-size:11px;text-transform:uppercase;border-bottom:2px solid #e5e7eb}td{padding:8px;border-bottom:1px solid #f3f4f6;font-size:12px}tfoot td{font-weight:bold;background:#f9fafb}h2{margin:0 0 4px}p{margin:0 0 12px;color:#6b7280;font-size:13px}</style></head><body><h2>${employee?.full_name} — Visitas ${visMonth}</h2><p>${realized.length} visita(s) · Total: ${fmtH(totalMin)}${vePagamentos ? ` · R$ ${totalVal.toFixed(2)}` : ''}</p><table><thead><tr><th>Data</th><th>Cliente</th><th>Unidade</th><th>Entrada</th><th>Saída</th><th>Duração</th>${vePagamentos ? '<th>Valor</th>' : ''}</tr></thead><tbody>${rows||'<tr><td colspan="${vePagamentos ? 7 : 6}" style="color:#aaa">Nenhuma visita</td></tr>'}</tbody><tfoot><tr><td colspan="5">Total</td><td>${fmtH(totalMin)}</td>${vePagamentos ? `<td>R$ ${totalVal.toFixed(2)}</td>` : ''}</tr></tfoot></table></body></html>`)
                    w.document.close(); w.print()
                  }}
                ><Download size={16} strokeWidth={1.75} />PDF</button>
                {/* Quando a pessoa esquece de registrar, o dia some da folha e
                    ninguém conseguia corrigir — o trabalho ficava sem pagamento. */}
                <button className="btn-primary"
                  onClick={() => { setShowVisitaRH(true); setVisitaRH({ ...EMPTY_VISITA_RH, visit_date: `${visMonth}-01` }) }}>
                  <Plus size={16} strokeWidth={1.75} />Registrar visita
                </button>
              </div>
            </div>

            {showVisitaRH && (
              <div className="card p-4 md:p-5 space-y-4">
                <div>
                  <h3 className="section-title">Registrar visita que já aconteceu</h3>
                  <p className="text-xs text-ink-500 mt-0.5">
                    Para quando a pessoa trabalhou mas não lançou no portal. O valor é calculado
                    pelo sistema, do mesmo jeito que seria se ela tivesse registrado.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label">Cliente *</label>
                    <select className="input" value={visitaRH.client_id}
                      onChange={e => setVisitaRH(p => ({ ...p, client_id: e.target.value, unit_id: '' }))}>
                      <option value="">Selecionar...</option>
                      {Array.from(new Map((links || [])
                        .map(l => l.client as { id: string; name: string })
                        .filter(c => c?.id).map(c => [c.id, c] as const)).values())
                        .map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="label">Dia *</label>
                    <input className="input" type="date" value={visitaRH.visit_date}
                      onChange={e => setVisitaRH(p => ({ ...p, visit_date: e.target.value }))} />
                  </div>
                  {(unidadesVisitaRH?.length ?? 0) > 0 && (
                    <div className="sm:col-span-2">
                      <label className="label">Unidade</label>
                      <select className="input" value={visitaRH.unit_id}
                        onChange={e => setVisitaRH(p => ({ ...p, unit_id: e.target.value }))}>
                        <option value="">Selecionar...</option>
                        {unidadesVisitaRH!.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                      <p className="text-[11px] text-ink-400 mt-0.5">É da unidade que sai o valor da vistoria.</p>
                    </div>
                  )}
                  <div>
                    <label className="label">Entrada *</label>
                    <input className="input" type="time" value={visitaRH.check_in}
                      onChange={e => setVisitaRH(p => ({ ...p, check_in: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Saída *</label>
                    <input className="input" type="time" value={visitaRH.check_out}
                      onChange={e => setVisitaRH(p => ({ ...p, check_out: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Intervalo — início <span className="text-ink-500 font-normal">(opcional)</span></label>
                    <input className="input" type="time" value={visitaRH.break_start}
                      onChange={e => setVisitaRH(p => ({ ...p, break_start: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Intervalo — fim <span className="text-ink-500 font-normal">(opcional)</span></label>
                    <input className="input" type="time" value={visitaRH.break_end}
                      onChange={e => setVisitaRH(p => ({ ...p, break_end: e.target.value }))} />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label">Observação <span className="text-ink-500 font-normal">(opcional)</span></label>
                    <input className="input" placeholder="Ex: evento, não conseguiu registrar no dia"
                      value={visitaRH.obs} onChange={e => setVisitaRH(p => ({ ...p, obs: e.target.value }))} />
                  </div>
                </div>

                <p className="hint">
                  Fica marcado que o lançamento foi feito pelo RH, com o seu usuário.
                </p>

                <div className="flex gap-2">
                  <button className="btn-primary" disabled={registrarVisitaRH.isPending}
                    onClick={() => registrarVisitaRH.mutate()}>
                    {registrarVisitaRH.isPending ? 'Registrando...' : 'Registrar'}
                  </button>
                  <button className="btn-secondary" onClick={() => setShowVisitaRH(false)}>Cancelar</button>
                </div>
              </div>
            )}

            {/* Destaques do mês (substituem as etiquetas coloridas). Zero não aparece. */}
            {visits.length > 0 && (
              <Fatos>
                <Fato rotulo="Realizadas" valor={`${realized.length} dia${realized.length !== 1 ? 's' : ''}/visita${realized.length !== 1 ? 's' : ''}`}
                  dica={[realized.length > 0 && `${fmtH(totalMin)} no total`, comRelatorio > 0 && `${comRelatorio} relatório${comRelatorio > 1 ? 's' : ''}`].filter(Boolean).join(' · ') || undefined} />
                {faltas.length > 0 && (
                  <Fato rotulo="Faltas" tom="late" valor={faltas.length}
                    dica={faltas.some(f => f.atestado_url) ? `${faltas.filter(f => f.atestado_url).length} c/ atestado` : undefined} />
                )}
                {semRelatorio > 0 && <Fato rotulo="Sem relatório" tom="attention" valor={semRelatorio} />}
                {feriados.length > 0 && <Fato rotulo="Feriados" valor={feriados.length} />}
              </Fatos>
            )}

            <div className="card overflow-hidden">
            {visits.length === 0 && (
              <div className="empty-state">
                <p className="empty-text">Nenhum registro neste mês.</p>
              </div>
            )}

            {visits.length > 0 && (
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Cliente</th>
                    <th>Unidade</th>
                    <th>Entrada</th>
                    <th>Saída</th>
                    <th className="num">Duração</th>
                    {vePagamentos && <th className="num">Valor</th>}
                    <th className="actions"><span className="sr-only">Ações</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visits.map(v => {
                    if (v.is_unavailable) return (
                      <tr key={v.id} className="row-late">
                        <td data-label="Data"><span className="tnum">{formatDate(v.visit_date)}</span></td>
                        <td data-label="Situação" colSpan={7}>
                          <span>
                            <Pill tom="late">Falta</Pill>
                            <span className="text-ink-700"> — {v.unavailability_reason || 'sem motivo'}</span>
                            {v.atestado_url
                              ? <SignedLink value={v.atestado_url} bucket="arquivos" className="link-action ml-2">ver atestado</SignedLink>
                              : <span className="text-xs text-ink-500 ml-2">sem atestado</span>}
                          </span>
                        </td>
                      </tr>
                    )
                    if (v.is_holiday) return (
                      <tr key={v.id} className="row-muted">
                        <td data-label="Data"><span className="tnum">{formatDate(v.visit_date)}</span></td>
                        <td data-label="Situação" colSpan={7}>
                          <span>
                            <Pill tom="muted">Folga</Pill>
                            {(v as { unavailability_reason?: string }).unavailability_reason && <span> · {(v as { unavailability_reason?: string }).unavailability_reason}</span>}
                            {v.observations && <span> — {v.observations}</span>}
                          </span>
                        </td>
                      </tr>
                    )
                    const net = minutosLiquidos(v, intervaloDoCliente(v.client_id))
                    const isEditing = editVisitId === v.id
                    return (
                      <>
                        <tr key={v.id}>
                          <td data-label="Data">
                            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="tnum">{formatDate(v.visit_date)}</span>
                              {v.is_extra && (
                                v.extra_approval === 'aprovada' ? <Pill tom="done">extra</Pill>
                                  : v.extra_approval === 'negada' ? <Pill tom="muted">extra</Pill>
                                  : v.extra_approval === 'pendente' ? <Pill tom="attention">extra (aguardando)</Pill>
                                  : <Pill tom="info">extra</Pill>
                              )}
                              {v.is_swap && <Pill>troca</Pill>}
                            </span>
                          </td>
                          <td data-label="Cliente">{v.client?.name || '-'}</td>
                          <td data-label="Unidade" className="text-ink-500">{v.unit_name || '-'}</td>
                          <td data-label="Entrada" className="tnum">{v.check_in?.slice(0,5) || '-'}</td>
                          <td data-label="Saída" className="tnum">{v.check_out?.slice(0,5) || '-'}</td>
                          <td data-label="Duração" className="num">{v.check_in && v.check_out ? fmtH(net) : '-'}</td>
                          {vePagamentos && <td data-label="Valor" className="num">{v.visit_rate ? <Stamp>{formatCurrency(Number(v.visit_rate))}</Stamp> : '-'}</td>}
                          <td data-label="" className="actions">
                            <div className="flex items-center gap-2 justify-end">
                              {v.report_url ? (
                                <SignedLink value={v.report_url} bucket="arquivos" className="link-action">relatório</SignedLink>
                              ) : reportRequired(v) ? (
                                <span title="Relatório obrigatório ainda não anexado"><Pill tom="attention">sem relatório</Pill></span>
                              ) : null}
                              <button
                                className="btn-icon"
                                aria-label="Editar registro"
                                title="Editar registro"
                                onClick={() => {
                                  if (isEditing) { setEditVisitId(null); return }
                                  setEditVisitId(v.id)
                                  setEditVisitForm({ check_in: v.check_in?.slice(0,5) || '', check_out: v.check_out?.slice(0,5) || '', observations: v.observations || '' })
                                }}
                              >
                                <Edit size={16} strokeWidth={1.75} />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isEditing && (
                          <tr className="row-today">
                            <td colSpan={vePagamentos ? 8 : 7} data-label="">
                              <div className="flex items-center gap-3 flex-wrap w-full">
                                <div className="flex items-center gap-2">
                                  <label className="label !mb-0" htmlFor={`ent-${v.id}`}>Entrada</label>
                                  <input id={`ent-${v.id}`} type="time" className="input py-1 w-28" value={editVisitForm.check_in} onChange={e => setEditVisitForm(p => ({ ...p, check_in: e.target.value }))} />
                                </div>
                                <div className="flex items-center gap-2">
                                  <label className="label !mb-0" htmlFor={`sai-${v.id}`}>Saída</label>
                                  <input id={`sai-${v.id}`} type="time" className="input py-1 w-28" value={editVisitForm.check_out} onChange={e => setEditVisitForm(p => ({ ...p, check_out: e.target.value }))} />
                                </div>
                                <input type="text" className="input py-1 flex-1 min-w-36" placeholder="Observação (opcional)" aria-label="Observação" value={editVisitForm.observations} onChange={e => setEditVisitForm(p => ({ ...p, observations: e.target.value }))} />
                                <button
                                  className="btn-primary btn-sm"
                                  disabled={updateVisit.isPending}
                                  onClick={() => updateVisit.mutate({ visitId: v.id, ...editVisitForm })}
                                >Salvar</button>
                                <button className="btn-ghost btn-sm" onClick={() => setEditVisitId(null)}>Cancelar</button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    )
                  })}
                </tbody>
                {realized.length > 0 && (
                  <tfoot>
                    <tr>
                      <td colSpan={5} data-label="">{realized.length} visita(s) realizadas</td>
                      <td className="num" data-label="Duração">{fmtH(totalMin)}</td>
                      {vePagamentos && <td className="num" data-label="Valor"><Stamp>{formatCurrency(totalVal)}</Stamp></td>}
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            )}
            </div>
          </div>
        )
      })()}

      {/* DOCUMENTOS */}
      {tab === 'arquivos' && (
        <div className="space-y-5">
          {/* Upload novo documento */}
          <Cartao titulo="Adicionar documento">
            <input
              ref={newDocFileRef}
              type="file"
              className="hidden"
              accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.webp"
              onChange={e => setNewDocFile(e.target.files?.[0] ?? null)}
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className="input flex-1"
                placeholder="Nome do documento (ex: Contrato, Foto 3x4, RG)"
                aria-label="Nome do documento"
                value={newDocLabel}
                onChange={e => setNewDocLabel(e.target.value)}
              />
              <div className="flex gap-2">
                <button
                  className="btn-secondary flex-1 sm:flex-none min-w-0"
                  onClick={() => newDocFileRef.current?.click()}
                >
                  <Upload size={16} strokeWidth={1.75} />
                  <span className="truncate">{newDocFile ? newDocFile.name.length > 20 ? newDocFile.name.slice(0, 20) + '…' : newDocFile.name : 'Escolher arquivo'}</span>
                </button>
                <button
                  className="btn-primary"
                  onClick={uploadNewDoc}
                  disabled={uploadingNewDoc || !newDocLabel.trim()}
                >
                  {uploadingNewDoc ? 'Salvando…' : 'Salvar'}
                </button>
              </div>
            </div>
            {newDocFile && <p className="hint">Arquivo pronto: {newDocFile.name}</p>}
          </Cartao>

          {/* Lista de arquivos */}
          <Cartao titulo="Arquivos" semPadding
            acao={docs?.length ? <span className="text-[13px] text-ink-500 tnum">{docs.length}</span> : undefined}>
            {docs?.length === 0 && (
              <div className="empty-state">
                <p className="empty-text">Nenhum documento salvo ainda.</p>
              </div>
            )}
            <ul className="divide-y divide-line-soft">
            {docs?.map(d => {
              const fileUrl = (d as { file_url?: string }).file_url
              return (
                <li key={d.id} className="flex items-center justify-between px-4 md:px-5 py-3 gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileText size={18} className={fileUrl ? 'text-ink-500 shrink-0' : 'text-ink-300 shrink-0'} strokeWidth={1.75} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-900 truncate">{d.name}</p>
                      {!fileUrl && <p className="text-xs text-[color:var(--attention-ink)]">Arquivo não enviado</p>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {fileUrl ? (
                      <SignedLink value={fileUrl} bucket="arquivos" className="btn-secondary btn-sm">
                        <ExternalLink size={14} strokeWidth={1.75} />Abrir
                      </SignedLink>
                    ) : (
                      <button
                        className="btn-secondary btn-sm"
                        disabled={uploadingDocId === d.id}
                        onClick={() => { setPendingDocUpload(d.id); docFileRef.current?.click() }}
                      >
                        <Upload size={14} strokeWidth={1.75} />
                        {uploadingDocId === d.id ? 'Enviando…' : 'Anexar arquivo'}
                      </button>
                    )}
                    <button
                      className="btn-icon hover:!text-red-700"
                      aria-label={`Apagar ${d.name}`}
                      title="Apagar documento"
                      onClick={() => deleteDoc.mutate({ docId: d.id, fileUrl: fileUrl ?? undefined })}
                    ><Trash2 size={16} strokeWidth={1.75} /></button>
                  </div>
                </li>
              )
            })}
            </ul>
          </Cartao>

          {/* hidden input para upload em docs existentes sem arquivo */}
          <input
            ref={docFileRef}
            type="file"
            className="hidden"
            accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.webp"
            onChange={e => {
              const file = e.target.files?.[0]
              if (file && pendingDocUpload) uploadDocFile(pendingDocUpload, file)
              e.target.value = ''
            }}
          />
        </div>
      )}

      {/* HISTORICO */}
      {tab === 'historico' && (
        <div className="space-y-5">
          {/* Histórico manual: é o que se escreve aqui, fica aberto e em cima */}
          <Cartao titulo="Histórico geral" semPadding
            acao={<button onClick={() => setShowHistoryForm(true)} className="btn-secondary btn-sm"><Plus size={14} strokeWidth={1.75} />Adicionar</button>}>
            {showHistoryForm && (
              <div className="m-4 md:m-5 rounded-lg border border-line bg-ink-50/40 p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label">Tipo</label>
                    <select className="input" value={histForm.type} onChange={e => setHistForm(p => ({ ...p, type: e.target.value }))}>
                      <option>Mudança de cargo</option><option>Aumento</option><option>Advertência</option><option>Anotação</option>
                    </select>
                  </div>
                  <div><label className="label">Responsável</label><input className="input" value={histForm.responsible} onChange={e => setHistForm(p => ({ ...p, responsible: e.target.value }))} /></div>
                  <div className="sm:col-span-2"><label className="label">Descrição *</label><textarea className="input" rows={2} required value={histForm.description} onChange={e => setHistForm(p => ({ ...p, description: e.target.value }))} /></div>
                </div>
                <div className="flex gap-2">
                  <button className="btn-primary" onClick={() => addHistory.mutate()} disabled={!histForm.description}>Salvar</button>
                  <button className="btn-secondary" onClick={() => setShowHistoryForm(false)}>Cancelar</button>
                </div>
              </div>
            )}
            {history?.length === 0 && <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhum histórico registrado</p>}
            <ul className="divide-y divide-line-soft">
              {history?.map(h => (
                <li key={h.id} className="px-4 md:px-5 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[13px] font-semibold text-ink-900">{h.type}</span>
                    <span className="text-xs text-ink-500 tnum shrink-0">{formatDate(h.created_at)}</span>
                  </div>
                  <p className="text-sm text-ink-700 mt-0.5">{h.description}</p>
                  {h.responsible && <p className="text-xs text-ink-500 mt-0.5">Por: {h.responsible}</p>}
                </li>
              ))}
            </ul>
          </Cartao>

          {/* Passagens: por onde já passou (vagas + coberturas). Recolhida: é consulta. */}
          <Secao titulo="Passagens" semPadding resumo={placements?.length ? `${placements.length}` : undefined}>
            {(placements?.length ?? 0) === 0 ? (
              <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhuma passagem encerrada registrada ainda.</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {placements?.map(p => {
                  const days = p.start_date && p.end_date
                    ? Math.max(1, Math.round((new Date(p.end_date).getTime() - new Date(p.start_date).getTime()) / 86400000))
                    : null
                  return (
                    <li key={p.id} className="px-4 md:px-5 py-3">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="text-sm font-medium text-ink-900 min-w-0">
                          {p.client_name}
                          {p.vacancy_title && <span className="font-normal text-ink-500"> · {p.vacancy_title}</span>}
                        </p>
                        {p.service_type && <span className="text-xs text-ink-500 shrink-0">{serviceTypeLabel(p.service_type)}</span>}
                      </div>
                      <p className="text-xs text-ink-500 mt-0.5 tnum">
                        {p.start_date ? formatDate(p.start_date) : '?'} → {formatDate(p.end_date)}
                        {days !== null && ` · ${days} dia${days === 1 ? '' : 's'}`}
                        {vePagamentos && p.monthly_amount ? ` · ${formatCurrency(Number(p.monthly_amount))}` : ''}
                      </p>
                      {p.dismissal_reason && <p className="text-xs text-ink-500 italic mt-0.5">{p.dismissal_reason}</p>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Secao>

          {/* Histórico automático de vínculos */}
          <Secao titulo="Histórico de vínculos" semPadding resumo={linkHistory?.length ? `${linkHistory.length}` : undefined}>
            {(linkHistory?.length ?? 0) === 0 ? (
              <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhuma alteração de vínculo registrada</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {linkHistory?.map((h: Record<string, unknown>) => {
                  const action = h.action as string
                  // criado = feito · encerrado = sem efeito · alteração = registro
                  const tomAcao: Tom = action === 'criado' ? 'done' : action === 'encerrado' ? 'muted' : 'info'
                  return (
                    <li key={h.id as string} className="px-4 md:px-5 py-3">
                      <div className="flex items-baseline justify-between gap-3">
                        <Pill tom={tomAcao} className="capitalize">{action}</Pill>
                        <span className="text-xs text-ink-500 tnum shrink-0">{formatDate(h.changed_at as string)}</span>
                      </div>
                      <p className="text-sm text-ink-700 mt-1">{h.description as string}</p>
                      {(h.changed_by as string | null) && (
                        <p className="text-xs text-ink-500 mt-0.5">Por: {h.changed_by as string}</p>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </Secao>
        </div>
      )}

      {/* PORTAL */}
      {tab === 'portal' && (
        <PortalTab employeeId={id!} employee={employee} />
      )}
    </div>
  )
}

// ─── VISÃO GERAL COMPONENT ───────────────────────────────────────────────────
function VisaoGeral({
  employeeId,
  employee,
  links,
  carregandoVinculos = false,
  docs,
}: {
  employeeId: string
  employee: Record<string, unknown>
  links: (EmployeeClientLink & { payment_dates: EmployeePaymentDate[]; client?: { id: string; name: string } })[]
  docs: { id: string; name: string; status: string }[]
  carregandoVinculos?: boolean
}) {
  const { role } = useAuth()
  const veValores = role === 'chefe' || (role as string) === 'contabilidade'
  const hojeResumo = hojeISO()
  const ativosHoje = links.filter(l => vinculoAtivo(l, hojeResumo))
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [dayDetail, setDayDetail] = useState<number | null>(null)
  // Intervalo do contrato do cliente (mesma regra do portal)
  const intervaloDoCliente = (cid?: string | null) =>
    Number(((links as unknown) as { client_id?: string; break_minutes?: number | null }[])
      .find(l => l.client_id === cid && Number(l.break_minutes) > 0)?.break_minutes) || 0

  const monthDate = new Date(selectedMonth + '-15')
  const monthStart = format(startOfMonth(monthDate), 'yyyy-MM-dd')
  const monthEnd = format(new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0), 'yyyy-MM-dd')

  const { data: visits } = useQuery({
    queryKey: ['visao-visits', employeeId, selectedMonth],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('id, visit_date, check_in, check_out, break_start, break_end, unit_name, visit_rate, observations, report_url, is_holiday, is_unavailable, client_id, client:clients(name)')
        .eq('employee_id', employeeId)
        .gte('visit_date', monthStart)
        .lte('visit_date', monthEnd)
        .order('visit_date')
      if (error) throw error
      return data || []
    },
  })

  // Próximas visitas agendadas (lista) — só do dia de hoje em diante
  const { data: agendaItems } = useQuery({
    queryKey: ['visao-agenda', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_agenda')
        .select('id, planned_date, planned_time, notes, original_date, rescheduled_at, client:clients!client_id(name), unit:client_units(name)')
        .eq('employee_id', employeeId)
        .gte('planned_date', format(new Date(), 'yyyy-MM-dd'))
        .order('planned_date')
        .limit(10)
      if (error) throw error
      return data || []
    },
  })

  // Agenda do MÊS selecionado — pra pintar os dias agendados no calendário (igual ao portal)
  const { data: monthAgenda } = useQuery({
    queryKey: ['visao-agenda-cal', employeeId, selectedMonth],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_agenda')
        .select('id, planned_date, planned_time, notes, client:clients!client_id(name), unit:client_units(name)')
        .eq('employee_id', employeeId)
        .gte('planned_date', monthStart)
        .lte('planned_date', monthEnd)
        .order('planned_date')
      if (error) throw error
      return data || []
    },
  })

  // Calendar data
  const daysInMonth = getDaysInMonth(monthDate)
  const firstDow = getDay(startOfMonth(monthDate)) // 0=Sun
  const today = hojeISO()
  const visitedDays = new Set(visits?.map(v => Number(v.visit_date?.slice(8, 10))) ?? [])
  const plannedDays = new Set((monthAgenda || []).map(a => Number(a.planned_date?.slice(8, 10))))
  // Dias que a escala define (fixo/plantão). Consultoria e freela devolvem
  // vazio — pra esses os dias vêm da agenda, já em plannedDays.
  const diasEscalaMes = new Set(
    (links || []).flatMap(l => diasDaEscala(l as LinkEscala, selectedMonth)),
  )
  const todayDay = selectedMonth === format(new Date(), 'yyyy-MM') ? new Date().getDate() : null

  // Stats
  const pendingDocs = docs.filter(d => d.status === 'Pendente')
  const allVisits_q = useQuery({
    queryKey: ['visao-last-visit', employeeId],
    queryFn: async () => {
      const { data } = await supabase
        .from('nutritionist_visits')
        .select('visit_date')
        .eq('employee_id', employeeId)
        .order('visit_date', { ascending: false })
        .limit(1)
      return data || []
    },
  })
  const lastVisitDate = allVisits_q.data?.[0]?.visit_date
  const daysSinceLast = lastVisitDate ? differenceInDays(new Date(), new Date(lastVisitDate + 'T12:00:00')) : null

  const totalEarningsMonth = (visits || []).reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
  const workedDaysMonth = (visits || []).filter(v => v.check_out).length

  const DOW_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

  return (
    <div className="space-y-5">
      {/* Aviso que pede ação. Documentos pendentes já aparecem na faixa de
          destaques do topo e na Documentação abaixo (12/2026: sem repetir). */}
      {daysSinceLast !== null && daysSinceLast > 7 && (
        <div className="notice notice-late">
          <AlertTriangle size={18} className="shrink-0 mt-px" strokeWidth={1.75} />
          <div>
            <p className="font-semibold">Sem visita há {daysSinceLast} dias</p>
            <p className="text-xs">Última visita em {lastVisitDate ? format(new Date(lastVisitDate + 'T12:00:00'), 'dd/MM/yyyy') : '—'}</p>
          </div>
        </div>
      )}

      {/* ── Onde atua hoje ── */}
      <Cartao titulo="Onde atua hoje" semPadding>
        {/* Só os que valem hoje: encerrado aparecia aqui como "ativo" */}
        {ativosHoje.length === 0 && <p className="px-4 md:px-5 py-4 text-sm text-ink-500">{carregandoVinculos ? "Carregando…" : "Nenhum contrato ativo"}</p>}
        <ul className="divide-y divide-line-soft">
        {ativosHoje.map(l => {
          const client = l.client as { name: string } | undefined
          return (
            <li key={l.id} className="px-4 md:px-5 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-semibold text-ink-900 min-w-0">{client?.name}</p>
                <span className="text-[13px] text-ink-500 shrink-0">{serviceTypeLabel(l.service_type)}</span>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1 text-xs text-ink-500">
                {/* Só o Fixo tem valor mensal combinado. Consultoria/Freela é estimativa —
                    o valor real sai da folha de ponto, então precisa ficar explícito. */}
                {l.monthly_amount && role === 'chefe' && (
                  l.service_type === 'Fixo'
                    ? <span className="tnum text-ink-700">{formatCurrency(l.monthly_amount)}/mês</span>
                    : <span className="tnum"
                        title="Estimativa — o valor real é calculado pelas horas da folha de ponto">
                        ~{formatCurrency(l.monthly_amount)}/mês estimado
                      </span>
                )}
                {l.weekly_hours_quota && (
                  <span className="tnum">{l.weekly_hours_quota}h por visita</span>
                )}
                {l.start_date && (
                  <span className="tnum">desde {formatDate(l.start_date)}</span>
                )}
              </div>
            </li>
          )
        })}
        </ul>
      </Cartao>

      {/* ── Calendar ── */}
      <Cartao titulo="Presença no mês"
        acao={
          <input
            type="month"
            className="input w-40 py-1"
            aria-label="Mês"
            value={selectedMonth}
            onChange={e => setSelectedMonth(e.target.value)}
          />
        }>

        {/* Month stats */}
        <p className="text-sm text-ink-700 mb-4">
          <span className="font-semibold text-ink-900 tnum">{workedDaysMonth}</span> {workedDaysMonth === 1 ? 'dia trabalhado' : 'dias trabalhados'}
          {veValores && totalEarningsMonth > 0 && <> · <span className="font-semibold text-ink-900 tnum">R$ {totalEarningsMonth.toLocaleString('pt-BR', { minimumFractionDigits: 0 })}</span> em consultoria</>}
        </p>

        {/* Day of week headers */}
        <div className="max-w-md">
        <div className="grid grid-cols-7 mb-1">
          {DOW_LABELS.map(d => (
            <div key={d} className="text-center lbl py-1">{d}</div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-1">
          {/* blank cells before day 1 */}
          {Array.from({ length: firstDow }).map((_, i) => (
            <div key={`blank-${i}`} />
          ))}
          {/* day cells */}
          {Array.from({ length: daysInMonth }).map((_, i) => {
            const day = i + 1
            const hasVisit = visitedDays.has(day)
            const isPlanned = plannedDays.has(day) && !hasVisit  // agendado mas ainda não feito
            // Dia que vem da ESCALA (fixo/plantão). Sem isso, quem é Fixo abria a
            // visão geral e via um mês vazio — os dias dele nunca foram lançados,
            // são calculados. Agora os três tipos mostram os dias de trabalho.
            const naEscala = diasEscalaMes.has(`${selectedMonth}-${String(day).padStart(2, '0')}`)
              && !hasVisit && !isPlanned
            const isToday = todayDay === day
            const isFuture = selectedMonth === format(new Date(), 'yyyy-MM') && day > (new Date().getDate())
            const clickable = hasVisit || isPlanned
            return (
              <button
                key={day}
                onClick={() => clickable && setDayDetail(day)}
                disabled={!clickable}
                className={`h-10 flex items-center justify-center rounded-md text-sm tnum transition-colors
                  ${hasVisit ? 'bg-primary-700 text-white font-medium hover:bg-primary-800 cursor-pointer'
                    : isPlanned ? 'bg-white text-primary-800 ring-1 ring-inset ring-primary-600 hover:bg-primary-50 cursor-pointer'
                    : naEscala ? 'bg-ink-100 text-ink-700'
                    : isFuture ? 'text-ink-300' : 'text-ink-500'}
                  ${isToday ? 'outline outline-2 outline-offset-1 outline-ink-900 font-semibold' : ''}
                `}
              >
                {day}
              </button>
            )
          })}
        </div>
        </div>

        <div className="flex items-center gap-x-4 gap-y-1 mt-4 text-xs text-ink-500 flex-wrap">
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-primary-700 inline-block" /> Trabalhou</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-white ring-1 ring-inset ring-primary-600 inline-block" /> Marcado, ainda sem registro</span>
          {diasEscalaMes.size > 0 && (
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-ink-100 inline-block" /> Dia da escala</span>
          )}
          <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm outline outline-2 outline-ink-900 inline-block" /> Hoje</span>
        </div>
      </Cartao>

      {/* Detalhe do dia — visitas do portal (entrada/saída, valor, obs, relatório) */}
      {dayDetail !== null && (() => {
        const dayStr = `${selectedMonth}-${String(dayDetail).padStart(2, '0')}`
        const dayVisits = (visits || []).filter(v => v.visit_date === dayStr)
        const dayPlanned = (monthAgenda || []).filter(a => a.planned_date === dayStr)
        const dur = (a?: string | null, b?: string | null) => {
          if (!a || !b) return 0
          const [h1, m1] = a.slice(0, 5).split(':').map(Number)
          const [h2, m2] = b.slice(0, 5).split(':').map(Number)
          return Math.max(0, (h2 * 60 + m2) - (h1 * 60 + m1))
        }
        const fmt = (min: number) => `${Math.floor(min / 60)}h${min % 60 > 0 ? `${min % 60}min` : ''}`
        return (
          <div className="modal-overlay" onClick={() => setDayDetail(null)}>
            <div className="modal-box max-w-md space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="section-title tnum">{formatDate(dayStr)}</h3>
                <button onClick={() => setDayDetail(null)} className="btn-icon -mr-2" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
              </div>

              {/* Agendado (pendente) — o que ela deveria fazer neste dia */}
              {dayPlanned.length > 0 && dayVisits.length === 0 && dayPlanned.map(a => (
                <div key={a.id} className="rounded-lg border border-line p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-sm text-ink-900">{(a.client as { name?: string })?.name || '—'}{(a.unit as { name?: string })?.name ? ` · ${(a.unit as { name?: string }).name}` : ''}</p>
                    <Pill tom="attention">Agendado</Pill>
                  </div>
                  <p className="text-xs text-ink-600">{a.planned_time ? `Horário: ${a.planned_time.slice(0, 5)}` : 'Sem horário definido'}{a.notes ? ` · ${a.notes}` : ''}</p>
                  <p className="text-xs text-ink-500">Ainda não registrado no portal.</p>
                </div>
              ))}

              {dayVisits.length === 0 && dayPlanned.length === 0 && <p className="text-sm text-ink-500">Sem registro neste dia.</p>}
              {dayVisits.map(v => {
                const net = minutosLiquidos(v, intervaloDoCliente(v.client_id))
                return (
                  <div key={v.id} className="rounded-lg border border-line p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p className="font-semibold text-sm text-ink-900">{(v.client as { name?: string })?.name || '—'}{v.unit_name ? ` · ${v.unit_name}` : ''}</p>
                      {v.is_unavailable ? <Pill tom="late">Falta</Pill>
                        : v.is_holiday ? <Pill tom="muted">Feriado</Pill>
                        : <Pill tom="done">Trabalhou</Pill>}
                    </div>
                    <dl className="grid grid-cols-3 gap-2">
                      <div><dt className="lbl">Entrada</dt><dd className="text-sm font-semibold text-ink-900 tnum">{v.check_in?.slice(0, 5) || '—'}</dd></div>
                      <div><dt className="lbl">Saída</dt><dd className="text-sm font-semibold text-ink-900 tnum">{v.check_out?.slice(0, 5) || '—'}</dd></div>
                      <div><dt className="lbl">Horas</dt><dd className="text-sm font-semibold text-ink-900 tnum">{v.check_in && v.check_out ? fmt(net) : '—'}</dd></div>
                    </dl>
                    {(v.break_start || v.break_end) && (
                      <p className="text-xs text-ink-500 tnum">Intervalo: {v.break_start?.slice(0, 5) || '—'} às {v.break_end?.slice(0, 5) || '—'}</p>
                    )}
                    {role === 'chefe' && v.visit_rate ? <p><Stamp>{formatCurrency(Number(v.visit_rate))}</Stamp></p> : null}
                    {v.observations && <p className="text-sm text-ink-700"><span className="text-ink-500 text-xs">Obs:</span> {v.observations}</p>}
                    <div>
                      {v.report_url
                        ? <SignedLink value={v.report_url} bucket="arquivos" className="btn-secondary btn-sm"><FileText size={14} strokeWidth={1.75} /> Ver relatório</SignedLink>
                        : <Pill tom="attention">Sem relatório anexado</Pill>}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })()}

      {/* 07/12/2026 (varredura): saiu "Próximas visitas marcadas" — repetia as datas do calendário acima; a lista está na aba Agenda */}

      {/* ── Documentação: aberta quando há pendência (pede ação), senão recolhida ── */}
      {docs.length > 0 && (
        <Secao titulo="Documentação" aberta={pendingDocs.length > 0}
          resumo={pendingDocs.length > 0 ? `${pendingDocs.length} pendente${pendingDocs.length > 1 ? 's' : ''}` : `${docs.length}`}>
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
            {docs.map(d => (
              <li key={d.id} className={`flex items-center gap-2 text-sm min-w-0 ${d.status === 'Não se aplica' ? 'text-ink-500' : 'text-ink-900'}`}>
                <span className={`dot ${DOC_DOT[d.status as DocStatus] || 'dot-muted'}`} aria-hidden="true" />
                <span className="truncate">{d.name}</span>
                {d.status === 'Pendente' && <span className="text-xs text-[color:var(--attention-ink)] shrink-0">pendente</span>}
                {d.status === 'Não se aplica' && <span className="sr-only">não se aplica</span>}
              </li>
            ))}
          </ul>
        </Secao>
      )}
    </div>
  )
}

// ─── RESUMO DA FOLHA DE PONTO (Pagamentos) ───────────────────────────────────
function FolhaResumo({ employeeId, employeeName, links, payMonth, onMonthChange }: {
  employeeId: string
  employeeName: string
  links: (EmployeeClientLink & { client?: { id: string; name: string } })[]
  payMonth: string
  onMonthChange: (m: string) => void
}) {
  const monthDate = new Date(payMonth + '-15')
  const monthStart = format(startOfMonth(monthDate), 'yyyy-MM-dd')
  const monthEnd = format(new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0), 'yyyy-MM-dd')

  const { data: visits } = useQuery({
    queryKey: ['resumo-visits', employeeId, payMonth],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('*, client:clients(name)')
        .eq('employee_id', employeeId)
        .gte('visit_date', monthStart)
        .lte('visit_date', monthEnd)
        .order('visit_date')
      if (error) throw error
      return data || []
    },
  })

  // Avisos da agenda do portal (falta avisada / troca de dia) no mês
  const { data: monthNotices } = useQuery({
    queryKey: ['resumo-notices', employeeId, payMonth],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('schedule_notices')
        .select('*')
        .eq('employee_id', employeeId)
        .gte('notice_date', monthStart)
        .lte('notice_date', monthEnd)
        .order('notice_date')
      if (error) throw error
      return data || []
    },
  })

  // Saída menor que entrada = turno noturno que vira a meia-noite (ex: 19:00 → 07:00)
  const durMin = (ci?: string, co?: string) => {
    if (!ci || !co) return 0
    const [h1, m1] = ci.slice(0, 5).split(':').map(Number)
    const [h2, m2] = co.slice(0, 5).split(':').map(Number)
    const d = (h2 * 60 + m2) - (h1 * 60 + m1)
    if (d === 0) return 0
    return d > 0 ? d : d + 24 * 60
  }
  const fmtH = (h: number) => `${Math.floor(h)}h${Math.round((h % 1) * 60) > 0 ? Math.round((h % 1) * 60) + 'min' : ''}`

  // Computa por vínculo
  const summaries = links.map(link => {
    const clientId = link.client?.id
    const isConsultoria = link.service_type === 'Consultoria'
    const v = (visits || []).filter(x => x.client_id === clientId)
    const worked = v.filter(x => x.check_out && !(x as { is_unavailable?: boolean }).is_unavailable)
    const faltas = v.filter(x => (x as { is_unavailable?: boolean }).is_unavailable)
    const extraDays = v.filter(x => (x as { is_extra?: boolean }).is_extra)
    const extraDaysTotal = extraDays.reduce((s, x) => s + (Number((x as { extra_amount?: number }).extra_amount) || 0), 0)
    const earnings = isConsultoria ? v.reduce((s, x) => s + (Number(x.visit_rate) || 0), 0) : 0

    // Fixo: horas extras
    const dailyHours = !isConsultoria ? (Number((link as { daily_hours?: number }).daily_hours) || null) : null
    let extraHours = 0
    if (dailyHours) {
      for (const x of v) {
        if ((x as { is_unavailable?: boolean }).is_unavailable || (x as { is_extra?: boolean }).is_extra) continue
        const raw = durMin(x.check_in, x.check_out)
        const brk = durMin((x as { break_start?: string }).break_start, (x as { break_end?: string }).break_end)
        const net = Math.max(0, raw - brk) / 60
        if (net > dailyHours) extraHours += net - dailyHours
      }
    }
    // Valor-hora pela escala do mês (dias de trabalho previstos), não pelos dias registrados
    const lk = link as { days_off?: number[]; work_schedule_type?: string; schedule_anchor_date?: string }
    const hasSchedule = !isConsultoria && (!!lk.days_off?.length || (lk.work_schedule_type === '12x36' && !!lk.schedule_anchor_date))
    let scheduledDays: number | null = null
    if (hasSchedule) {
      const dim = getDaysInMonth(monthDate)
      scheduledDays = 0
      for (let i = 1; i <= dim; i++) {
        const ds = `${payMonth}-${String(i).padStart(2, '0')}`
        let off = false
        if (lk.work_schedule_type === '12x36' && lk.schedule_anchor_date) {
          const diff = Math.round((new Date(ds + 'T12:00:00').getTime() - new Date(lk.schedule_anchor_date + 'T12:00:00').getTime()) / 86400000)
          off = ((diff % 2) + 2) % 2 === 1
        } else {
          off = !!lk.days_off?.includes(new Date(ds + 'T12:00:00').getDay())
        }
        if (!off) scheduledDays++
      }
    }
    const baseDays = scheduledDays || worked.length
    const hourlyRate = (!isConsultoria && Number(link.monthly_amount) && baseDays && dailyHours)
      ? Number(link.monthly_amount) / baseDays / dailyHours : null
    const extraHoursValue = hourlyRate ? Math.round(extraHours * hourlyRate * 100) / 100 : 0

    const linkNotices = (monthNotices || []).filter(n => n.client_id === clientId)
    const faltaAvisos = linkNotices.filter(n => n.type === 'falta')
    const trocas = linkNotices.filter(n => n.type === 'troca')

    // Consultoria: contagem de visitas esperadas vs realizadas
    const visitsPerWeek = isConsultoria ? (Number((link as { visits_per_week?: number }).visits_per_week) || null) : null
    const expectedVisits = visitsPerWeek ? visitsPerWeek * 4 : null
    const weeklyHoursQuota = isConsultoria ? (Number((link as { weekly_hours_quota?: number }).weekly_hours_quota) || null) : null
    const weeklyCapH = weeklyHoursQuota ?? Infinity
    // Cada visita conta no máximo a cota semanal (excesso vai para aprovação)
    const totalHoursConsultoria = isConsultoria ? v.reduce((s, x) => {
      const raw = durMin(x.check_in, x.check_out)
      const brk = durMin((x as { break_start?: string }).break_start, (x as { break_end?: string }).break_end)
      return s + Math.min(Math.max(0, raw - brk) / 60, weeklyCapH)
    }, 0) : 0
    const monthlyHoursQuota = isConsultoria ? (Number((link as { monthly_hours_quota?: number }).monthly_hours_quota) || null) : null

    return { link, isConsultoria, v, worked, faltas, extraDays, extraDaysTotal, earnings, extraHours, hourlyRate, extraHoursValue, faltaAvisos, trocas, visitsPerWeek, expectedVisits, totalHoursConsultoria, monthlyHoursQuota }
  })

  const downloadPDF = () => {
    const monthLabel = monthDate.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
    const blocks = summaries.map(s => {
      const rows = s.v.map(x => {
        const isUn = (x as { is_unavailable?: boolean }).is_unavailable
        const isEx = (x as { is_extra?: boolean }).is_extra
        const isSw = (x as { is_swap?: boolean }).is_swap
        const tag = isUn ? 'FALTA' : isEx ? 'DIA EXTRA' : isSw ? 'TROCA' : ''
        const dur = x.check_in && x.check_out ? fmtH(Math.max(0, durMin(x.check_in, x.check_out) - durMin((x as { break_start?: string }).break_start, (x as { break_end?: string }).break_end)) / 60) : '-'
        return `<tr><td>${formatDate(x.visit_date)}</td><td>${x.check_in?.slice(0,5) || '-'}</td><td>${x.check_out?.slice(0,5) || '-'}</td><td>${dur}</td><td>${x.unit_name || ''}</td><td>${tag}</td><td>${(x as { observations?: string }).observations || ''}</td></tr>`
      }).join('')
      const extras: string[] = []
      if (s.isConsultoria) {
        const visitLabel = s.expectedVisits ? `${s.v.length}/${s.expectedVisits} visitas` : `${s.v.length} visita(s)`
        const hoursLabel = s.monthlyHoursQuota ? ` · ${fmtH(s.totalHoursConsultoria)} de ${fmtH(s.monthlyHoursQuota)}h` : ''
        extras.push(`${visitLabel}${hoursLabel} · A receber: R$ ${s.earnings.toFixed(2)}`)
      }
      else {
        extras.push(`Dias trabalhados: ${s.worked.length}`)
        if (s.faltas.length) extras.push(`Faltas: ${s.faltas.length}`)
        if (s.extraDays.length) extras.push(`Dias extras: ${s.extraDays.length} (+R$ ${s.extraDaysTotal.toFixed(2)})`)
        if (s.extraHours > 0.05) extras.push(`Horas extras: ${fmtH(s.extraHours)} (+R$ ${s.extraHoursValue.toFixed(2)})`)
      }
      return `<h2>${s.link.client?.name || '—'} <span style="font-weight:normal;color:#888">(${s.link.service_type})</span></h2>
        <p style="color:#555;font-size:13px">${extras.join(' &nbsp;•&nbsp; ')}</p>
        <table><thead><tr><th>Data</th><th>Entrada</th><th>Saída</th><th>Duração</th><th>Unidade</th><th>Tipo</th><th>Obs.</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" style="color:#aaa">Nenhum registro</td></tr>'}</tbody></table>`
    }).join('<hr style="margin:24px 0;border:none;border-top:1px solid #eee"/>')

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Folha de Ponto – ${employeeName} – ${monthLabel}</title>
      <style>body{font-family:Arial,sans-serif;padding:30px;color:#1a1a1a}h1{font-size:20px;margin-bottom:2px}h2{font-size:15px;margin:16px 0 4px}.sub{color:#666;font-size:14px;margin-bottom:20px}
      table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#f3f4f6;text-align:left;padding:6px 10px;font-size:11px;text-transform:uppercase;border-bottom:2px solid #e5e7eb}
      td{padding:6px 10px;border-bottom:1px solid #f3f4f6;font-size:12px}</style></head><body>
      <h1>Folha de Ponto — ${employeeName}</h1><div class="sub">${monthLabel}</div>${blocks}
      <script>window.print()</script></body></html>`
    const w = window.open('', '_blank')!
    w.document.write(html); w.document.close()
  }

  return (
    <Cartao titulo="Resumo da folha de ponto" semPadding
      acao={
        <div className="flex items-center gap-2">
          <input className="input w-40 py-1" type="month" aria-label="Mês" value={payMonth} onChange={e => onMonthChange(e.target.value)} />
          <button onClick={downloadPDF} className="btn-secondary btn-sm"><Download size={14} strokeWidth={1.75} />PDF</button>
        </div>
      }>
      {summaries.length === 0 && <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhum vínculo cadastrado.</p>}

      <ul className="divide-y divide-line-soft">
      {summaries.map(s => (
        <li key={s.link.id} className="px-4 md:px-5 py-4">
          <div className="flex items-baseline justify-between gap-3 mb-2">
            <p className="font-semibold text-sm text-ink-900">{s.link.client?.name}</p>
            <span className="text-[13px] text-ink-500 shrink-0">{s.link.service_type}</span>
          </div>

          {s.isConsultoria ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2 flex-wrap">
                  {s.expectedVisits ? (
                    // Completo = feito · perto (75%) = atenção · abaixo = atraso
                    <span className={`font-semibold tnum ${s.v.length >= s.expectedVisits ? 'text-primary-700' : s.v.length >= s.expectedVisits * 0.75 ? 'text-[color:var(--attention-ink)]' : 'text-red-700'}`}>
                      {s.v.length}/{s.expectedVisits} visitas
                    </span>
                  ) : (
                    <span className="text-ink-700 tnum">{s.v.length} visita(s)</span>
                  )}
                  {s.monthlyHoursQuota && (
                    <span className="text-xs text-ink-500 tnum">({fmtH(s.totalHoursConsultoria)} de {fmtH(s.monthlyHoursQuota)} h)</span>
                  )}
                </div>
                <Stamp>R$ {s.earnings.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</Stamp>
              </div>
              {(() => {
                const weeklyQ = Number((s.link as { weekly_hours_quota?: number }).weekly_hours_quota) || 0
                const overVisits = weeklyQ > 0 ? s.v.filter(x => {
                  const raw = durMin(x.check_in, x.check_out)
                  const brk = durMin((x as { break_start?: string }).break_start, (x as { break_end?: string }).break_end)
                  return Math.max(0, raw - brk) / 60 > weeklyQ + 0.1
                }) : []
                if (overVisits.length === 0) return null
                return (
                  <div className="notice text-xs">
                    <span><strong>{overVisits.length} visita(s) excederam o combinado semanal de {fmtH(weeklyQ)}</strong> — o responsável precisa definir se o excedente será pago.</span>
                  </div>
                )
              })()}
              {s.monthlyHoursQuota && s.totalHoursConsultoria < s.monthlyHoursQuota - 0.1 && (
                <div className="notice notice-late text-xs">
                  <span><strong>Abaixo do combinado: {fmtH(s.totalHoursConsultoria)} de {fmtH(s.monthlyHoursQuota)} h</strong> — desconto proporcional de {((1 - s.totalHoursConsultoria / s.monthlyHoursQuota) * 100).toFixed(0)}% aplicável.</span>
                </div>
              )}
              {s.expectedVisits && s.v.length < s.expectedVisits && !s.monthlyHoursQuota && (
                <p className="text-xs text-[color:var(--attention-ink)]">Faltam {s.expectedVisits - s.v.length} visita(s) para completar o mês</p>
              )}
              {s.v.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {s.v.map(x => (
                    <span key={x.id} className="text-xs bg-white border border-line text-ink-700 px-2 py-0.5 rounded-full tnum">
                      {formatDate(x.visit_date)}{x.unit_name ? ` · ${x.unit_name}` : ''}{x.visit_rate ? ` · R$ ${Number(x.visit_rate).toFixed(0)}` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            // Fixo: só o que importa (faltas, dias extras, horas extras). Sem exceções = trabalhando normal.
            <div className="text-sm">
              <p className="text-ink-700 tnum">{s.worked.length} dia(s) trabalhado(s)</p>
              {s.faltas.length === 0 && s.extraDays.length === 0 && s.extraHours <= 0.05 && s.faltaAvisos.length === 0 && s.trocas.length === 0 ? (
                <p className="mt-1.5 text-xs text-ink-500"><Pill tom="done">Trabalhando normalmente</Pill> — sem exceções neste mês.</p>
              ) : (
                <div className="mt-1">
                  {s.extraDays.length > 0 && (
                    <div className="leader">
                      <span>{s.extraDays.length} dia(s) extra</span><i />
                      <b><Stamp>+ R$ {s.extraDaysTotal.toFixed(2)}</Stamp></b>
                    </div>
                  )}
                  {s.extraHours > 0.05 && (
                    <div className="leader">
                      <span className="tnum">{fmtH(s.extraHours)} hora extra{s.hourlyRate ? ` (R$ ${s.hourlyRate.toFixed(2)}/h)` : ''}</span><i />
                      {s.extraHoursValue ? <b><Stamp>+ R$ {s.extraHoursValue.toFixed(2)}</Stamp></b> : null}
                    </div>
                  )}
                  {s.faltas.length > 0 && (
                    <div className="py-2.5 border-t border-line-soft">
                      <span className="font-medium text-red-700">{s.faltas.length} falta(s)</span>
                      <p className="text-xs text-ink-600 mt-0.5 tnum">{s.faltas.map(f => `${formatDate(f.visit_date)}${(f as { unavailability_reason?: string }).unavailability_reason ? ` (${(f as { unavailability_reason?: string }).unavailability_reason})` : ''}`).join(', ')}</p>
                    </div>
                  )}
                  {s.faltaAvisos.length > 0 && (
                    <div className="py-2.5 border-t border-line-soft">
                      <span className="font-medium text-red-700">Falta(s) avisada(s) pela agenda</span>
                      <p className="text-xs text-ink-600 mt-0.5 tnum">{s.faltaAvisos.map(n => `${formatDate(n.notice_date)}${n.reason ? ` (${n.reason})` : ''}`).join(', ')}</p>
                    </div>
                  )}
                  {s.trocas.length > 0 && (
                    <div className="py-2.5 border-t border-line-soft">
                      <span className="font-medium text-[color:var(--attention-ink)]">Troca(s) de dia</span>
                      <p className="text-xs text-ink-600 mt-0.5 tnum">{s.trocas.map(n => `folga ${formatDate(n.notice_date)} → trabalha ${n.swap_work_date ? formatDate(n.swap_work_date) : '?'}`).join(' · ')}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </li>
      ))}
      </ul>
    </Cartao>
  )
}

function PortalTab({ employeeId, employee }: { employeeId: string; employee: Record<string, unknown> | null | undefined }) {
  const qc = useQueryClient()
  const [newPin, setNewPin] = useState('')
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [lastPin, setLastPin] = useState('') // senha recém-definida, mostrada uma vez para copiar

  // Vínculos que exigem contrato — é o que mais trava o portal sem explicação
  const { data: portalLinks } = useQuery({
    queryKey: ['portal-links-check', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('id,contract_required,contract_file_url,contract_end_date,ended_at,client:clients(name)')
        .eq('employee_id', employeeId)
      if (error) throw error
      return data || []
    },
  })

  const { data: visits } = useQuery({
    queryKey: ['portal-visits-admin', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('*, client:clients(name)')
        .eq('employee_id', employeeId)
        .order('visit_date', { ascending: false })
        .limit(30)
      if (error) throw error
      return data || []
    },
  })

  const savePin = async () => {
    if (newPin.trim().length < 6) { toast.error('A senha precisa de ao menos 6 caracteres'); return }
    setSaving(true)
    // Guardada só como hash, pela função no servidor
    const { error } = await supabase.rpc('portal_set_pin', { p_employee: employeeId, p_pin: newPin.trim() })
    if (error) toast.error('Erro ao salvar: ' + error.message)
    else {
      toast.success('Senha do portal atualizada!')
      qc.invalidateQueries({ queryKey: ['employee', employeeId] })
      qc.invalidateQueries({ queryKey: ['portal-tem-senha', employeeId] })
      qc.invalidateQueries({ queryKey: ['portal-tipo-senha', employeeId] })
      setLastPin(newPin.trim())
      setNewPin('')
    }
    setSaving(false)
  }

  const portalUrl = `${window.location.origin}/portal`

  // A senha vive num cofre separado (app_private), fora do alcance do site.
  // Olhar employees.portal_pin_hash daqui sempre daria "sem senha", porque
  // nesse desenho o campo é zerado de propósito. Quem responde é o banco.
  const { data: temSenha } = useQuery({
    queryKey: ['portal-tem-senha', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('portal_has_pin', { p_employee: employeeId })
      if (error) {
        // Migração 050 ainda não rodada: cai no jeito antigo em vez de quebrar
        console.warn('portal_has_pin:', error.message)
        return null
      }
      return !!data
    },
  })

  // Senha própria ou a padrão do portal (migração 054)
  const { data: tipoSenha } = useQuery({
    queryKey: ['portal-tipo-senha', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('portal_tipo_senha', { p_employee: employeeId })
      if (error) return null // migração 054 ainda não rodada
      return data as 'propria' | 'padrao' | 'nenhuma'
    },
  })
  const [voltando, setVoltando] = useState(false)
  const voltarParaPadrao = async () => {
    if (!(await confirmar({
      titulo: 'Voltar para a senha padrão?',
      texto: 'A senha própria desta pessoa deixa de valer e ela passa a entrar com a senha padrão do portal.',
      confirmar: 'Usar senha padrão',
    }))) return
    setVoltando(true)
    const { error } = await supabase.rpc('portal_usar_senha_padrao', { p_employee: employeeId })
    setVoltando(false)
    if (error) { toast.error('Erro: ' + error.message); return }
    toast.success('Agora usa a senha padrão do portal')
    setLastPin('')
    qc.invalidateQueries({ queryKey: ['portal-tipo-senha', employeeId] })
    qc.invalidateQueries({ queryKey: ['portal-tem-senha', employeeId] })
  }

  const hasPin = temSenha !== null && temSenha !== undefined
    ? temSenha
    : (!!(employee as { portal_pin_hash?: string })?.portal_pin_hash
      || !!(employee as { portal_pin?: string })?.portal_pin)
  const cpf = (employee as { cpf?: string })?.cpf || '-'

  const copyAccess = () => {
    const text = `Portal Time IN: ${portalUrl}\nCPF: ${cpf}\nSenha: ${lastPin || (tipoSenha === 'padrao' ? 'a senha padrão do portal' : '(defina uma nova senha abaixo)')}`
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Tudo que impede o login, numa lista só. Sem isto, "não consigo entrar no
  // portal" virava investigação no banco — a tela não contava o motivo.
  const inativo = (employee as { status?: string })?.status !== 'Ativo'
  const semCpf = !(employee as { cpf?: string })?.cpf
  const contratosPendentes = (portalLinks || []).filter(l =>
    l.contract_required && !l.contract_file_url && vinculoAtivo(l))
  const impedimentos: string[] = [
    inativo && 'O colaborador está inativo — o login só funciona com status Ativo.',
    semCpf && 'Sem CPF cadastrado — o CPF é o usuário do login.',
    !hasPin && 'Sem senha definida — crie uma abaixo.',
    ...contratosPendentes.map(l =>
      `Falta anexar o contrato assinado de ${(l.client as { name?: string })?.name || 'um cliente'} — o acesso fica bloqueado até lá (aba Vínculos).`),
  ].filter(Boolean) as string[]

  return (
    <div className="space-y-5">
      {/* Access card */}
      <Cartao titulo="Acesso ao portal"
        acao={impedimentos.length === 0 && hasPin
          ? <Pill tom="done">Consegue entrar</Pill>
          : impedimentos.length ? <Pill tom="attention">Não consegue entrar</Pill> : <Pill tom="muted">Sem acesso</Pill>}>
        <div className="space-y-4">
        {impedimentos.length > 0 && (
          <div className="notice">
            <AlertTriangle size={16} strokeWidth={1.75} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="font-semibold mb-1">Por que não consegue entrar:</p>
              <ul className="text-[13px] space-y-1 list-disc list-inside leading-snug">
                {impedimentos.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
          </div>
        )}

        {impedimentos.length === 0 && hasPin && (
          <p className="text-xs text-ink-600">
            Nada bloqueando. Se ela ainda não entrar, é a senha —
            defina uma nova abaixo (isso também destrava quem errou 5 vezes).
          </p>
        )}

        <dl className="rounded-lg border border-line divide-y divide-line-soft text-sm">
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-ink-500">Link</dt>
            <dd className="text-primary-700 tnum break-all text-right">{window.location.origin}/portal</dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-ink-500">CPF (login)</dt>
            <dd className="tnum text-ink-900">{cpf}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-2.5">
            <dt className="text-ink-500">Senha</dt>
            <dd className={`text-right ${lastPin ? 'font-mono text-ink-900' : 'text-ink-700'}`}>{lastPin ? lastPin : tipoSenha === 'padrao' ? 'senha padrão do portal' : tipoSenha === 'propria' ? 'senha própria (••••••)' : hasPin ? '•••••• (definida)' : '—'}</dd>
          </div>
        </dl>

        {lastPin ? (
          <div className="notice text-xs">
            <span>Anote/copie agora — por segurança a senha é guardada criptografada e <strong>não pode ser revelada depois</strong>. Se perder, gere uma nova.</span>
          </div>
        ) : hasPin ? (
          <p className="hint">
            A senha fica criptografada (não dá pra revelar). Se o colaborador esquecer, defina uma nova abaixo.
            {' '}Definir uma senha nova também <strong>destrava</strong> quem errou 5 vezes e ficou bloqueado.
          </p>
        ) : null}

        {(lastPin || hasPin) && (
          <button onClick={copyAccess} className="btn-secondary w-full" disabled={!lastPin && !hasPin}>
            {copied ? 'Copiado' : 'Copiar dados de acesso para enviar'}
          </button>
        )}

        <div className="border-t border-line pt-4 space-y-2">
          {tipoSenha === 'propria' && (
            <button onClick={voltarParaPadrao} disabled={voltando} className="btn-secondary w-full mb-2">
              {voltando ? 'Voltando…' : 'Voltar para a senha padrão'}
            </button>
          )}
          <label className="label" htmlFor="portal-nova-senha">{tipoSenha === 'padrao' ? 'Dar uma senha própria a esta pessoa (opcional)' : hasPin ? 'Alterar senha' : 'Criar senha de acesso'}</label>
          <div className="flex gap-2">
            <input
              id="portal-nova-senha"
              className="input flex-1"
              type="text"
              placeholder="Mínimo 6 caracteres"
              value={newPin}
              onChange={e => setNewPin(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && savePin()}
            />
            <button className="btn-primary" onClick={savePin} disabled={saving || !newPin}>
              {saving ? '...' : 'Salvar'}
            </button>
          </div>
        </div>
        </div>
      </Cartao>

      {/* Visit history: consulta, fica recolhida (últimas 30) */}
      <Secao titulo="Visitas registradas" semPadding resumo={visits?.length ? `${visits.length}` : undefined}>
        {visits?.length === 0 && (
          <p className="px-4 md:px-5 py-4 text-sm text-ink-500">Nenhuma visita registrada ainda</p>
        )}
        <ul className="divide-y divide-line-soft">
          {visits?.map(v => (
            <li key={v.id} className="px-4 md:px-5 py-3">
              <div className="flex items-center gap-x-3 gap-y-1 flex-wrap">
                <Stamp>{formatDate(v.visit_date)}</Stamp>
                <span className="text-xs text-ink-500 tnum">
                  {v.check_in?.slice(0, 5)} — {v.check_out?.slice(0, 5)}
                </span>
                <span className="text-sm text-ink-900">{(v as { client?: { name: string } }).client?.name}</span>
              </div>
              {v.observations && <p className="text-xs text-ink-500 mt-1">{v.observations}</p>}
            </li>
          ))}
        </ul>
      </Secao>
    </div>
  )
}

/**
 * Ajuda de custo do vínculo: valor + Mensal/Semanal (pedido de 12/10/2026).
 * Mensal vai junto com o salário; semanal sai toda segunda em Pagamentos →
 * Ajuda de custo, sem lançar à mão. Mesmo campo ao vincular e ao editar.
 */
function CampoAjuda({ valor, periodo, onValor, onPeriodo, comDatas }: {
  valor: string; periodo: 'mes' | 'semana'; onValor: (v: string) => void; onPeriodo: (v: 'mes' | 'semana') => void
  comDatas?: boolean   // datas combinadas: só semanal (a mensal vai no valor das datas)
}) {
  const n = Number(valor) || 0
  return (
    <div className="rounded-lg border border-line bg-white p-3 space-y-2">
      <label className="label !mb-0">Ajuda de custo <span className="text-ink-500 font-normal">(vazio = sem ajuda)</span></label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input className="input" type="number" step="0.01" min="0" inputMode="decimal" placeholder="R$ 0,00" value={valor} onChange={e => onValor(e.target.value)} />
        <div className="flex rounded-lg border border-ink-200 p-0.5 bg-ink-50">
          {([['mes', 'Mensal'], ['semana', 'Semanal']] as const).map(([v, t]) => (
            <button key={v} type="button" onClick={() => onPeriodo(v)} disabled={comDatas && v === 'mes' && periodo !== 'mes'}
              className={`flex-1 py-1.5 text-sm rounded-md font-medium transition-colors disabled:opacity-40 ${periodo === v ? 'bg-white text-ink-900 ring-1 ring-line' : 'text-ink-500 hover:text-ink-700'}`}>{t}</button>
          ))}
        </div>
      </div>
      {comDatas && periodo === 'mes' && n > 0 ? (
        <p className="text-xs text-amber-800">Com datas combinadas, a ajuda mensal não sai à parte: troque para <b>Semanal</b> ou some esse valor nas datas.</p>
      ) : n > 0 && (
        <p className="text-xs text-ink-600">{periodo === 'mes'
          ? <><b>{formatCurrency(n)}/mês</b>, junto com o salário, no dia do pagamento.</>
          : <><b>{formatCurrency(n)}/semana</b>, paga toda segunda em Pagamentos → Ajuda de custo. Não precisa lançar à mão.</>}</p>
      )}
    </div>
  )
}

/** Um par do cartão do vínculo: rótulo, valor e uma linha de explicação (dentro de um <dl>).
 *  12/2026: sem caixinha colorida em volta; o que falta vira situação "atenção". */
function InfoVinculo({ rotulo, valor, sub, alerta, acao }: {
  rotulo: string; valor: string; sub?: string; destaque?: boolean; alerta?: boolean; acao?: { texto: string; onClick: () => void }
}) {
  return (
    <div className="min-w-0">
      <dt className="lbl flex items-center justify-between gap-2">
        <span>{rotulo}</span>
        {acao && (
          <button className="normal-case tracking-normal text-xs font-semibold text-primary-700 hover:underline underline-offset-2 shrink-0" onClick={acao.onClick}>
            {acao.texto}
          </button>
        )}
      </dt>
      <dd className="mt-0.5 text-sm font-semibold text-ink-900 tnum break-words">
        {alerta ? <Pill tom="attention">{valor}</Pill> : valor}
      </dd>
      {sub && <dd className="mt-0.5 text-xs text-ink-500 leading-snug">{sub}</dd>}
    </div>
  )
}

/**
 * Contrato com datas de pagamento combinadas (089, pedido de 13/10/2026): "ela vai
 * receber só nesse dia". O sistema sugere (uma data por mês de contrato, total =
 * salário + ajuda mensal × meses) e o RH muda data e valor à vontade.
 */
function CampoDatasCombinadas({ parcelas, ini, fim, dia, onChange }: {
  parcelas: Parcela[] | null; ini: string; fim: string; dia: number; onChange: (p: Parcela[] | null) => void
}) {
  const ligado = !!parcelas
  // Dia das datas que já estão na lista (é o que a sugestão repete)
  const diaAtual = Number((parcelas || []).find(p => p.data)?.data.slice(8, 10)) || dia
  const lista = parcelas || []
  const total = lista.reduce((t, p) => t + (Number(p.valor) || 0), 0)
  const problemas = ligado ? problemasDasParcelas(lista, fim) : []
  const muda = (i: number, m: Partial<Parcela>) => onChange(lista.map((p, j) => j === i ? { ...p, ...m } : p))
  return (
    <div className="mt-2 rounded-lg border border-line bg-ink-50/60 px-3 py-2.5 text-xs">
      <p className="text-ink-700">Só sai pagamento nestas datas. Nos outros meses não sai nada.</p>
      {ligado && (
        <div className="mt-2 space-y-1.5">
          {lista.map((p, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input type="date" className="input text-sm py-1 h-9 flex-1 min-w-0" value={p.data} onChange={e => muda(i, { data: e.target.value })} />
              <div className="relative w-32 shrink-0">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-400">R$</span>
                <input type="number" inputMode="decimal" min={0} step="0.01" className="input text-sm py-1 h-9 pl-7 text-right tnum" value={p.valor || ''}
                  onChange={e => muda(i, { valor: Number(e.target.value) || 0 })} />
              </div>
              <button type="button" className="p-1.5 text-ink-400 hover:text-red-600 shrink-0" aria-label="Tirar esta data"
                onClick={() => { const n = lista.filter((_, j) => j !== i); onChange(n.length ? n : [{ data: '', valor: 0 }]) }}><X size={14} /></button>
            </div>
          ))}
          <div className="flex items-center gap-3 flex-wrap pt-0.5">
            <button type="button" className="font-medium text-primary-700 hover:underline" onClick={() => onChange([...lista, { data: '', valor: 0 }])}>+ Adicionar data</button>
            <span className="inline-flex items-center gap-1 text-ink-500">Datas no dia
              {[8, 15, 20].map(d => (
                <button key={d} type="button" className={`px-1.5 py-0.5 rounded border font-medium ${d === diaAtual ? 'border-primary-600 text-primary-700 bg-white' : 'border-ink-200 hover:border-primary-400'}`}
                  onClick={() => onChange(moverDatas(lista, ini, fim, d))}>{d}</button>
              ))}
            </span>
            <span className="ml-auto text-ink-600">Total do contrato: <strong className="tnum">{formatCurrency(total)}</strong></span>
          </div>
          {problemas.length > 0 && <ul className="text-amber-800 list-disc list-inside">{problemas.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          {total === 0 && <p className="text-amber-800">Digite quanto ela recebe em cada data.</p>}
          <p className="text-ink-500">Dias 8, 15 ou 20, uma data por mês. Não precisa de salário: o valor está nas datas. Falta desconta na data do período dela (valor do contrato ÷ dias). Ajuda de custo semanal sai toda segunda em Pagamentos → Ajuda de custo.</p>
        </div>
      )}
    </div>
  )
}

/** Mesmas datas noutro dia (8/15/20) e na quantidade do contrato, mantendo os valores digitados */
function moverDatas(lista: Parcela[], ini: string, fim: string, dia: number): Parcela[] {
  const datas = fim ? sugerirParcelas(ini, fim, 1, dia).map(p => p.data) : []
  if (!datas.length) return lista
  const ultimo = [...lista].reverse().find(p => p.valor > 0)?.valor || 0
  return datas.map((data, i) => ({ data, valor: lista[i]?.valor || ultimo }))
}

/** Sugestão das datas, ou uma linha em branco para preencher */
function sugerirOuVazio(ini: string, fim: string, mensal: number, dia: number): Parcela[] {
  // Sem salário digitado: as datas já vêm, o valor fica para preencher
  const p = fim ? sugerirParcelas(ini, fim, mensal > 0 ? mensal : 1, dia) : []
  return p.length ? p.map(x => ({ ...x, valor: mensal > 0 ? x.valor : 0 })) : [{ data: '', valor: 0 }]
}

/** Uma pergunta só para o pagamento do Fixo: todo mês (8/15/20) ou em datas combinadas */
function ComoRecebe({ datas, podeDatas, onDatas }: { datas: boolean; podeDatas: boolean; onDatas: (on: boolean) => void }) {
  return (
    <div className="mb-2">
      <div className="flex gap-1 p-0.5 rounded-lg border border-line bg-[var(--ground)]">
        {([[false, 'Todo mês', 'dia 8, 15 ou 20'], [true, 'Datas combinadas', 'só nas datas do contrato']] as const).map(([v, t, sub]) => (
          <button key={t} type="button" disabled={v && !podeDatas}
            onClick={() => { if (v !== datas) onDatas(v) }}
            className={`flex-1 rounded-lg px-2 py-1.5 text-left disabled:opacity-50 ${datas === v ? 'bg-white ring-1 ring-line' : ''}`}>
            <span className={`block text-sm font-medium ${datas === v ? 'text-ink-900' : 'text-ink-500'}`}>{t}</span>
            <span className="block text-[11px] text-ink-500">{sub}</span>
          </button>
        ))}
      </div>
      {!podeDatas && <p className="text-[11px] text-ink-400 mt-1">Datas combinadas precisam da data fim do contrato.</p>}
    </div>
  )
}
