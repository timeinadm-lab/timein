import { Fragment, useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { format, startOfMonth, endOfMonth, differenceInDays } from 'date-fns'
import {
  ChevronDown, ChevronUp, User, AlertCircle, MessageCircle, Send, ClipboardList,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { formatDate, tipoDoVinculo } from '../../lib/utils'
import { SignedLink } from '../../components/ui/SignedFile'
import { EmptyState } from '../../components/ui/Skeleton'
import { PageHeader, Fatos, Fato, Pill, Stamp } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'
import toast from 'react-hot-toast'

type VisitTab = 'consultoria' | 'fixos' | 'freelas' | 'duvidas'

// Repaginação 12/2026 (visual "Cartão de ponto"): só apresentação — nenhuma
// conta desta tela mudou e todo valor continua visível.
const COR_AVISO: Record<Tom, string> = {
  late: 'text-red-700', attention: 'text-amber-700', done: 'text-primary-700',
  today: 'text-ink-900', muted: 'text-ink-400', info: 'text-ink-700',
}
/** Frase de situação com pontinho (quebra linha; não vira carimbo) */
function Aviso({ tom, children }: { tom: Tom; children: ReactNode }) {
  return (
    <p className={`flex items-start gap-1.5 text-left text-[13px] leading-[18px] ${COR_AVISO[tom]}`}>
      <span className={`dot dot-${tom} mt-[5px]`} />
      <span className="min-w-0">{children}</span>
    </p>
  )
}
/** Célula vazia não vira linha em branco no cartão do celular */
const someNoCelular = (temConteudo: unknown) => (temConteudo ? '' : ' max-md:!hidden')
/** Linha de detalhe (abre embaixo da pessoa): ocupa a largura toda */
const CELULA_DETALHE = '!p-0 max-md:!block !font-normal !text-left'

export default function VisitsDashboard() {
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [expandedEmployee, setExpandedEmployee] = useState<string | null>(null)
  const [tab, setTab] = useState<VisitTab>('consultoria')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [extraAmounts, setExtraAmounts] = useState<Record<string, string>>({})
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { role } = useAuth()
  const isChefe = role === 'chefe'

  const monthDate = new Date(month + '-15')
  const monthStart = format(startOfMonth(monthDate), 'yyyy-MM-dd')
  const monthEnd = format(endOfMonth(monthDate), 'yyyy-MM-dd')
  const today = format(new Date(), 'yyyy-MM-dd')
  // Consultoria: "faltou/incompleto" só notifica nas últimas 24h do mês (ela pode fechar as visitas até a véspera).
  // Mês já encerrado (negativo) também mostra. Mês futuro fica quieto.
  const showShortfall = (endOfMonth(monthDate).getTime() - Date.now()) <= 24 * 60 * 60 * 1000

  const { data: employees } = useQuery({
    queryKey: ['visits-employees'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employees')
        .select('id, full_name, cpf, portal_pin, role')
        .eq('status', 'Ativo')
        .order('full_name')
      if (error) throw error
      return data || []
    },
  })

  const { data: links } = useQuery({
    queryKey: ['visits-links'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('*, client:clients(id, name)')
      if (error) throw error
      return data || []
    },
  })

  const { data: visits } = useQuery({
    queryKey: ['visits-month', month],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('*')
        .gte('visit_date', monthStart)
        .lte('visit_date', monthEnd)
        .order('visit_date', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: openVisits } = useQuery({
    queryKey: ['visits-open'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('id, employee_id, visit_date, check_in, client_id')
        .is('check_out', null)
        .not('check_in', 'is', null)
        .order('visit_date', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: lastVisits } = useQuery({
    queryKey: ['visits-last'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('nutritionist_visits')
        .select('employee_id, visit_date')
        .order('visit_date', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  // Avisos da agenda do portal: falta avisada e trocas de dia combinadas
  const { data: notices } = useQuery({
    queryKey: ['schedule-notices', month],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('schedule_notices')
        .select('*, employee:employees(full_name)')
        .or(`and(notice_date.gte.${monthStart},notice_date.lte.${monthEnd}),and(swap_work_date.gte.${monthStart},swap_work_date.lte.${monthEnd})`)
        .order('notice_date')
      if (error) throw error
      return data || []
    },
  })

  const { data: duvidas } = useQuery({
    queryKey: ['employee-questions'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_questions')
        .select('*, employee:employees(id, full_name)')
        .order('created_at', { ascending: false })
        .limit(100)
      if (error) throw error
      return data || []
    },
    enabled: tab === 'duvidas',
  })

  // Visitas extras — chefe decide: pagar ou não. isFixo=true usa extra_amount; false usa visit_rate (consultoria)
  const decideExtra = useMutation({
    mutationFn: async ({ visitId, approve, amount, isFixo }: { visitId: string; approve: boolean; amount: number | null; isFixo?: boolean }) => {
      const update = isFixo
        ? { extra_approval: approve ? 'aprovada' : 'negada', extra_amount: approve ? amount : null }
        : { extra_approval: approve ? 'aprovada' : 'negada', visit_rate: approve ? amount : null }
      const { error } = await supabase.from('nutritionist_visits').update(update).eq('id', visitId)
      if (error) throw error
    },
    onSuccess: (_d, vars) => {
      toast.success(vars.approve ? 'Extra aprovado — valor liberado!' : 'Extra marcado como não remunerado.')
      qc.invalidateQueries({ queryKey: ['visits-month', month] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const responderDuvida = useMutation({
    mutationFn: async ({ id, answer }: { id: string; answer: string }) => {
      const { error } = await supabase
        .from('employee_questions')
        .update({ answer, answered_at: new Date().toISOString(), answered_by: 'RH' })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: (_, vars) => {
      toast.success('Resposta enviada!')
      qc.invalidateQueries({ queryKey: ['employee-questions'] })
      setAnswers(prev => { const n = { ...prev }; delete n[vars.id]; return n })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Split employees by service type (based on links, not employee_type)
  // Freela acabou (migração 058): cada vínculo é Consultoria ou Fixo (mensal
  // ou por diária). Quem ainda estiver como 'Volante' cai no tipo equivalente.
  const freelaEmpIds = new Set<string>()
  const freelaEmps = (employees || []).filter(e => freelaEmpIds.has(e.id))

  const consultoriaEmpIds = new Set(
    (links || []).filter(l => l.service_type === 'Ambos' || tipoDoVinculo(l) === 'Consultoria').map(l => l.employee_id)
  )
  const fixoEmpIds = new Set(
    (links || []).filter(l => l.service_type !== 'Ambos' && tipoDoVinculo(l) === 'Fixo').map(l => l.employee_id)
  )
  const consultoriaEmps = (employees || []).filter(e => consultoriaEmpIds.has(e.id))
  const fixoEmps = (employees || []).filter(e => fixoEmpIds.has(e.id))

  const getEmployeeLinks = (empId: string) => (links || []).filter(l => l.employee_id === empId)
  const getEmployeeVisitsThisMonth = (empId: string) => (visits || []).filter(v => v.employee_id === empId)
  const getOpenVisitsForEmployee = (empId: string) => (openVisits || []).filter(v => v.employee_id === empId)
  const getLastVisitDate = (empId: string) => (lastVisits || []).find(v => v.employee_id === empId)?.visit_date || null

  const getDaysSinceLastVisit = (empId: string) => {
    const last = getLastVisitDate(empId)
    if (!last) return null
    return differenceInDays(new Date(today), new Date(last))
  }

  // Saída menor que entrada = turno noturno que vira a meia-noite (ex: 19:00 → 07:00)
  const durMins = (checkIn?: string, checkOut?: string) => {
    if (!checkIn || !checkOut) return 0
    const [h1, m1] = checkIn.slice(0, 5).split(':').map(Number)
    const [h2, m2] = checkOut.slice(0, 5).split(':').map(Number)
    const diff = (h2 * 60 + m2) - (h1 * 60 + m1)
    if (diff === 0) return 0
    return diff > 0 ? diff : diff + 24 * 60
  }

  const formatDuration = (checkIn: string, checkOut: string) => {
    const mins = durMins(checkIn, checkOut)
    if (mins <= 0) return ''
    return `${Math.floor(mins / 60)}h${mins % 60 > 0 ? `${mins % 60}min` : ''}`
  }

  const totalVisitsThisMonth = (visits || []).filter(v => consultoriaEmpIds.has(v.employee_id)).length
  const employeesWithVisit = new Set((visits || []).filter(v => consultoriaEmpIds.has(v.employee_id)).map(v => v.employee_id)).size
  const employeesWithoutVisit = consultoriaEmps.length - employeesWithVisit
  const totalEarningsThisMonth = (visits || []).filter(v => consultoriaEmpIds.has(v.employee_id)).reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
  const totalOpenVisits = (openVisits || []).length
  const pendingDuvidas = (duvidas || []).filter(d => !d.answered_at).length

  const renderConsultoriaEmployee = (emp: { id: string; full_name: string; role?: string; portal_pin?: string }) => {
    const empVisits = getEmployeeVisitsThisMonth(emp.id)
    const empLinks = getEmployeeLinks(emp.id)
    const openEmp = getOpenVisitsForEmployee(emp.id)
    const daysSince = getDaysSinceLastVisit(emp.id)
    const lastDate = getLastVisitDate(emp.id)
    const hasVisitThisMonth = empVisits.length > 0
    const isExpanded = expandedEmployee === emp.id
    const empEarnings = empVisits.reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
    const empMins = empVisits.reduce((s, v) => s + durMins(v.check_in, v.check_out), 0)
    const empHours = empMins / 60
    const consultLink = empLinks.find(l => l.service_type === 'Consultoria') as { monthly_hours_quota?: number; link_units?: { visit_rate?: number }[] } | undefined
    const monthlyQuota = Number(consultLink?.monthly_hours_quota) || null
    const noRate = consultLink && !(consultLink.link_units || []).some(u => Number(u.visit_rate) > 0)
    // A senha saiu desta tabela e foi para um cofre separado, então este campo
    // é sempre vazio: o selo "sem portal" apareceria em TODO mundo. Quem sabe
    // responder isso é a ficha da pessoa, na aba Portal.
    const hasNoPin = false
    const rawAlert = !hasVisitThisMonth ? (daysSince === null ? 'never' : daysSince > 7 ? 'danger' : 'warning') : 'ok'
    // Antes das últimas 24h do mês não cobra "sem visita" — ela tem até o fim do mês pra fechar
    const alertLevel = (!showShortfall && rawAlert !== 'ok') ? 'no_prazo' : rawAlert

    // Quinzenal: distribuição de visitas entre 1ª e 2ª quinzena
    const q1Visits = empVisits.filter(v => parseInt(v.visit_date.slice(8, 10)) <= 15).length
    const q2Visits = empVisits.filter(v => parseInt(v.visit_date.slice(8, 10)) >= 16).length
    const currentDay = new Date().getDate()
    const quinzenalIrregular = empVisits.length >= 2 && (
      (q1Visits > 0 && q2Visits === 0 && currentDay >= 16) ||
      (q2Visits > 0 && q1Visits === 0)
    )

    const horasTexto = empHours > 0
      ? `${Math.floor(empHours)}h${Math.round((empHours % 1) * 60) > 0 ? Math.round((empHours % 1) * 60) + 'min' : ''}${monthlyQuota ? ` de ${monthlyQuota}h/mês` : ''}`
      : ''
    const primeiroCliente = empLinks.length > 0 ? (empLinks[0] as { client?: { name: string } }).client?.name : ''
    const clientesTexto = `${empLinks.length} cliente${empLinks.length !== 1 ? 's' : ''}${primeiroCliente ? ` · ${primeiroCliente}` : ''}`
    const colunas = isChefe ? 6 : 5

    return (
      <Fragment key={emp.id}>
        <tr className={openEmp.length > 0 || alertLevel === 'danger' ? 'row-late' : undefined}>
          <td>
            <div className="min-w-0">
              <button
                className="font-semibold text-ink-900 hover:underline text-left"
                onClick={() => navigate(`/colaboradores/${emp.id}`)}
              >
                {emp.full_name.trim()}
              </button>
              <p className="text-xs font-normal text-ink-500">
                {[emp.role, clientesTexto].filter(Boolean).join(' · ')}
                {hasNoPin && ' · sem portal'}
              </p>
            </div>
          </td>
          <td data-label="Situação">
            <div className="flex min-w-0 flex-col items-end gap-1 md:items-start">
              {openEmp.length > 0 && <Pill tom="late">{openEmp.length} ponto em aberto</Pill>}
              {openEmp.length === 0 && alertLevel === 'ok' && (
                <Pill tom="done">{empVisits.length} visita{empVisits.length !== 1 ? 's' : ''} este mês</Pill>
              )}
              {openEmp.length === 0 && alertLevel === 'warning' && <Pill tom="attention">Nenhuma visita este mês</Pill>}
              {openEmp.length === 0 && alertLevel === 'danger' && <Pill tom="late">Sem visita há {daysSince} dias</Pill>}
              {openEmp.length === 0 && alertLevel === 'never' && <Pill tom="muted">Nenhuma visita registrada ainda</Pill>}
              {openEmp.length === 0 && alertLevel === 'no_prazo' && (
                <Pill tom="muted" className="whitespace-normal">
                  {empVisits.length > 0 ? `${empVisits.length} visita(s) — ` : ''}no prazo (fecha até o fim do mês)
                </Pill>
              )}
              {noRate && <Aviso tom="attention">valores das unidades não definidos</Aviso>}
              {quinzenalIrregular && (
                <Aviso tom="attention">Quinzenal: visitas concentradas na {q1Visits > 0 ? '1ª' : '2ª'} quinzena</Aviso>
              )}
              {lastDate && alertLevel !== 'ok' && alertLevel !== 'no_prazo' && (
                <span className="text-xs text-ink-500">última: <span className="font-mono">{formatDate(lastDate)}</span></span>
              )}
            </div>
          </td>
          <td className={`num${someNoCelular(horasTexto)}`} data-label="Horas">
            <span className={monthlyQuota && empHours >= monthlyQuota ? 'font-medium text-primary-700' : 'text-ink-700'}>{horasTexto}</span>
          </td>
          <td className={someNoCelular(empVisits.length > 0).trim() || undefined} data-label="Quinzenas">
            {empVisits.length > 0 && <span className="whitespace-nowrap text-ink-700">1ª quinzena {q1Visits} · 2ª {q2Visits}</span>}
          </td>
          {isChefe && (
            <td className={`num${someNoCelular(empEarnings > 0)}`} data-label="A pagar">
              {empEarnings > 0 && <Stamp>R$ {empEarnings.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</Stamp>}
            </td>
          )}
          <td className={`actions${someNoCelular(empVisits.length > 0)}`}>
            {empVisits.length > 0 && (
              <button
                onClick={() => setExpandedEmployee(isExpanded ? null : emp.id)}
                aria-expanded={isExpanded}
                aria-label={isExpanded ? 'Esconder visitas' : 'Ver visitas'}
                className="btn-ghost btn-sm max-md:w-full"
              >
                <span className="md:hidden">{isExpanded ? 'Esconder visitas' : 'Ver visitas'}</span>
                {isExpanded ? <ChevronUp size={16} strokeWidth={1.75} /> : <ChevronDown size={16} strokeWidth={1.75} />}
              </button>
            )}
          </td>
        </tr>
        {isExpanded && empVisits.length > 0 && (
          <tr>
            <td colSpan={colunas} className={CELULA_DETALHE}>
              <div className="rounded-lg bg-ink-50 p-3 md:rounded-none md:px-5 md:py-4">
                <div className="flex items-center justify-between gap-3 pb-2">
                  <span className="lbl">Visitas do mês</span>
                  {empEarnings > 0 && (
                    <span className="text-xs text-ink-500">Total <Stamp>R$ {empEarnings.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</Stamp></span>
                  )}
                </div>
                <ul className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line bg-white">
                  {empVisits.map(v => {
                    const clientLink = links?.find(l => l.client_id === v.client_id)
                    const clientName = (clientLink as { client?: { name: string } } | undefined)?.client?.name || '—'
                    const duration = formatDuration(v.check_in, v.check_out)
                    const isOpen = !v.check_out
                    const aprovacao = (v as { extra_approval?: string }).extra_approval
                    return (
                      <li key={v.id} className={`flex items-start justify-between gap-3 px-3 py-2.5 md:px-4 ${isOpen ? 'bg-red-50' : ''}`}>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                            <span className="font-mono font-medium text-ink-900">{formatDate(v.visit_date)}</span>
                            <span className={`font-mono ${isOpen ? 'font-medium text-red-700' : 'text-ink-600'}`}>
                              {v.check_in?.slice(0, 5)} — {isOpen ? 'sem saída' : v.check_out?.slice(0, 5)}
                              {duration && ` (${duration})`}
                            </span>
                            <span className="text-ink-600">{v.unit_name || clientName}</span>
                            {aprovacao === 'pendente' && <Pill tom="attention">extra — decidir</Pill>}
                            {aprovacao === 'aprovada' && <Pill tom="done">extra aprovada</Pill>}
                            {aprovacao === 'negada' && <Pill tom="muted">extra não paga</Pill>}
                          </div>
                          {v.observations && <p className="text-xs text-ink-500">{v.observations}</p>}
                          {(v as { report_url?: string }).report_url && (
                            <SignedLink value={(v as { report_url?: string }).report_url} bucket="arquivos" className="link-action inline-block text-xs">Ver relatório</SignedLink>
                          )}
                        </div>
                        {v.visit_rate ? <Stamp className="shrink-0">R$ {Number(v.visit_rate).toFixed(2)}</Stamp> : null}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  // Resumo financeiro mensal do colaborador Fixo: dias esperados × diária × desconto por faltas
  const getMonthWorkStats = (empId: string) => {
    type FixoLink = { client_id?: string; monthly_amount?: number; days_off?: number[]; work_schedule_type?: string; schedule_anchor_date?: string; start_date?: string }
    const fixoLinks = getEmployeeLinks(empId).filter(l => l.service_type !== 'Consultoria') as FixoLink[]
    const mStart = startOfMonth(monthDate)
    const mEnd = endOfMonth(monthDate)

    let totalExpected = 0, totalCovered = 0, totalMonthly = 0, totalDeduction = 0, totalDailyRate = 0

    for (const link of fixoLinks) {
      if (!link.monthly_amount) continue
      const has1236 = link.work_schedule_type === '12x36' && !!link.schedule_anchor_date
      if (!link.days_off?.length && !has1236) continue
      const monthly = Number(link.monthly_amount)
      totalMonthly += monthly

      // Começa do início do vínculo (não cobra antes de ser contratado)
      const linkStart = link.start_date ? new Date(link.start_date + 'T12:00:00') : mStart
      const effectiveStart = linkStart > mStart ? linkStart : mStart

      const isOff = (ds: string, wd: number) => {
        if (has1236) {
          const diff = Math.round((new Date(ds + 'T12:00:00').getTime() - new Date(link.schedule_anchor_date! + 'T12:00:00').getTime()) / 86400000)
          return ((diff % 2) + 2) % 2 === 1
        }
        return link.days_off!.includes(wd)
      }
      const linkVisits = (visits || []).filter(v => v.employee_id === empId && v.client_id === link.client_id)
      // Dias cobertos = ponto registrado (normal ou feriado) + atestado médico + dias trocados
      // Falta sem atestado = desconto. Falta com atestado = justificada, sem desconto.
      const filled = new Set(linkVisits.filter(v =>
        v.check_out ||
        (v as { is_holiday?: boolean }).is_holiday ||
        ((v as { is_unavailable?: boolean }).is_unavailable && (v as { atestado_url?: string }).atestado_url)
      ).map(v => v.visit_date))
      const swappedFrom = new Set(linkVisits.map(v => (v as { swapped_from?: string }).swapped_from).filter(Boolean))

      let exp = 0, cov = 0
      const d = new Date(effectiveStart)
      while (d <= mEnd) {
        const ds = d.toISOString().slice(0, 10)
        if (!isOff(ds, d.getDay())) {
          exp++
          if (filled.has(ds) || swappedFrom.has(ds)) cov++
        }
        d.setDate(d.getDate() + 1)
      }
      totalExpected += exp
      totalCovered += cov

      // 12x36: diária = salário / 15 | 5x2/6x1: diária = salário / 30
      const linkDailyRate = has1236 ? monthly / 15 : monthly / 30
      const linkAbsent = Math.max(0, exp - cov)
      totalDeduction += linkAbsent * linkDailyRate
      totalDailyRate += linkDailyRate
    }

    if (totalExpected === 0 || totalMonthly === 0) return null
    const dailyRate = totalDailyRate
    const absentDays = Math.max(0, totalExpected - totalCovered)
    const deduction = totalDeduction
    const extraTotal = getEmployeeVisitsThisMonth(empId)
      .filter(v => (v as { is_extra?: boolean }).is_extra && (v as { extra_approval?: string }).extra_approval === 'aprovada')
      .reduce((s, v) => s + (Number((v as { extra_amount?: number }).extra_amount) || 0), 0)
    return { expectedDays: totalExpected, coveredDays: totalCovered, absentDays, dailyRate, deduction, extraTotal, grossSalary: totalMonthly, netPay: totalMonthly - deduction + extraTotal }
  }

  // Dias da escala sem preenchimento até ontem — 5x2/6x1 (folga fixa) e 12x36 (âncora: dia sim, dia não).
  // Dias cobertos por "troca de dia" não contam como pendentes.
  const getPendingDaysForEmployee = (empId: string) => {
    const fixoLinks = getEmployeeLinks(empId).filter(l => l.service_type !== 'Consultoria') as { client_id?: string; days_off?: number[]; work_schedule_type?: string; schedule_anchor_date?: string; start_date?: string }[]
    const pending: string[] = []
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); yesterday.setHours(23, 59, 59, 0)
    const mStart = startOfMonth(monthDate)
    const mEnd = endOfMonth(monthDate)
    const limit = mEnd < yesterday ? mEnd : yesterday
    if (limit < mStart) return pending
    for (const link of fixoLinks) {
      const has1236Anchor = link.work_schedule_type === '12x36' && !!link.schedule_anchor_date
      if (!link.days_off?.length && !has1236Anchor) continue
      // Não cobrar dias anteriores ao início do vínculo
      const linkStart = link.start_date ? new Date(link.start_date + 'T12:00:00') : mStart
      const effectiveStart = linkStart > mStart ? linkStart : mStart
      if (limit < effectiveStart) continue
      const linkVisits = (visits || []).filter(v => v.employee_id === empId && v.client_id === link.client_id)
      const filled = new Set(linkVisits.map(v => v.visit_date))
      const swappedFrom = new Set(linkVisits.map(v => (v as { swapped_from?: string }).swapped_from).filter(Boolean))
      const noticed = new Set((notices || []).filter(n => n.employee_id === empId && n.client_id === link.client_id).map(n => n.notice_date))
      const isOff = (ds: string, weekday: number) => {
        if (has1236Anchor) {
          const diff = Math.round((new Date(ds + 'T12:00:00').getTime() - new Date(link.schedule_anchor_date + 'T12:00:00').getTime()) / 86400000)
          return ((diff % 2) + 2) % 2 === 1
        }
        return link.days_off!.includes(weekday)
      }
      const d = new Date(effectiveStart)
      while (d <= limit) {
        const ds = d.toISOString().slice(0, 10)
        if (!isOff(ds, d.getDay()) && !filled.has(ds) && !swappedFrom.has(ds) && !noticed.has(ds)) pending.push(ds)
        d.setDate(d.getDate() + 1)
      }
    }
    return pending.sort()
  }

  const renderFixoEmployee = (emp: { id: string; full_name: string; role?: string; portal_pin?: string }) => {
    const empVisits = getEmployeeVisitsThisMonth(emp.id)
    const isExpanded = expandedEmployee === emp.id + '_fixo'
    const workedDays = empVisits.filter(v => v.check_out && !v.is_holiday && !v.is_unavailable)
    const holidayDays = empVisits.filter(v => v.is_holiday)
    const unavailDays = empVisits.filter(v => v.is_unavailable)
    const extraDays = empVisits.filter(v => (v as { is_extra?: boolean }).is_extra)
    const pendingExtras = extraDays.filter(v => (v as { extra_approval?: string }).extra_approval === 'pendente')
    const extraTotal = extraDays.filter(v => (v as { extra_approval?: string }).extra_approval === 'aprovada').reduce((s, v) => s + (Number((v as { extra_amount?: number }).extra_amount) || 0), 0)
    const pendingDays = getPendingDaysForEmployee(emp.id)
    const oldPending = pendingDays.length > 0 && differenceInDays(new Date(today), new Date(pendingDays[0])) > 7
    const stats = getMonthWorkStats(emp.id)
    const empNotices = (notices || []).filter(n => n.employee_id === emp.id)
    const faltaNotices = empNotices.filter(n => n.type === 'falta')
    const trocaNotices = empNotices.filter(n => n.type === 'troca')
    const totalMins = workedDays.reduce((s, v) => s + durMins(v.check_in, v.check_out), 0)
    const totalH = Math.floor(totalMins / 60)
    const totalM = totalMins % 60
    const hasObservations = empVisits.some(v => v.observations)

    const aprovados = extraDays.length - pendingExtras.length
    const semExcecao = unavailDays.length === 0 && extraDays.length === 0 && pendingDays.length === 0 && empNotices.length === 0
    const textoPendentes = `Não preencheu ${pendingDays.length} dia${pendingDays.length !== 1 ? 's' : ''} da escala: ${pendingDays.slice(0, 5).map(d => formatDate(d)).join(', ')}${pendingDays.length > 5 ? '…' : ''}${oldPending ? ' — pendente há mais de 7 dias, cobrar!' : ''}`

    return (
      <Fragment key={emp.id + '_fixo'}>
        <tr className={oldPending ? 'row-late' : undefined}>
          <td>
            <div className="min-w-0">
              <button
                className="font-semibold text-ink-900 hover:underline text-left"
                onClick={() => navigate(`/colaboradores/${emp.id}`)}
              >
                {emp.full_name.trim()}
              </button>
              {hasObservations && (
                <p className="flex items-center gap-1 text-xs font-normal text-ink-500" title="Tem observação no ponto do mês">
                  <MessageCircle size={12} strokeWidth={1.75} className="text-ink-400" />obs
                </p>
              )}
            </div>
          </td>
          <td data-label="Situação">
            {/* Fixo é controle: só destaca exceções (extra, falta, pendência) — sem exceção, "trabalhando normalmente" */}
            <div className="flex min-w-0 flex-col items-end gap-1 md:items-start">
              {semExcecao ? (
                <Pill tom="done">Trabalhando normalmente</Pill>
              ) : (
                <>
                  {pendingExtras.length > 0 && (
                    <Pill tom="attention" className="whitespace-normal">{pendingExtras.length} folga{pendingExtras.length !== 1 ? 's' : ''} trabalhada{pendingExtras.length !== 1 ? 's' : ''} — definir valor</Pill>
                  )}
                  {aprovados > 0 && (
                    // Com resumo do mês, o "+R$" já aparece na coluna do salário
                    <Pill tom="done" className="whitespace-normal">{aprovados} extra{aprovados !== 1 ? 's' : ''} aprovado{aprovados !== 1 ? 's' : ''}{extraTotal > 0 && !stats ? ` (+R$ ${extraTotal.toFixed(2)})` : ''}</Pill>
                  )}
                  {unavailDays.length > 0 && (
                    <Aviso tom="late">{unavailDays.length} falta{unavailDays.length !== 1 ? 's' : ''} justificada{unavailDays.length !== 1 ? 's' : ''}</Aviso>
                  )}
                </>
              )}
              {/* Avisos feitos pela agenda do portal */}
              {faltaNotices.map(n => (
                <Aviso key={n.id} tom="late">Avisou falta em {formatDate(n.notice_date)}{n.reason ? ` — ${n.reason}` : ''}</Aviso>
              ))}
              {trocaNotices.map(n => (
                <Aviso key={n.id} tom="attention">
                  Troca combinada: folga {formatDate(n.notice_date)} → trabalha {n.swap_work_date ? formatDate(n.swap_work_date) : '?'}
                </Aviso>
              ))}
              {pendingDays.length > 0 && <Aviso tom={oldPending ? 'late' : 'attention'}>{textoPendentes}</Aviso>}
              {empVisits.length === 0 && <Aviso tom="muted">Nenhum registro de ponto este mês.</Aviso>}
            </div>
          </td>
          <td className={`num${someNoCelular(stats)}`} data-label="Dias preenchidos">
            {stats && (
              <span className="whitespace-nowrap text-ink-700">
                <span className="font-semibold text-ink-900">{stats.coveredDays}</span> de {stats.expectedDays} previstos
              </span>
            )}
          </td>
          {/* Resumo financeiro mensal: o líquido em destaque e a conta embaixo */}
          <td className={`num${someNoCelular(stats)}`} data-label="Salário líquido estimado">
            {stats && (
              <div className="space-y-0.5">
                <Stamp atrasado={stats.absentDays > 0} className="text-[14px] font-semibold">R$ {stats.netPay.toFixed(2)}</Stamp>
                <p className="whitespace-nowrap text-xs text-ink-500">diária R$ {stats.dailyRate.toFixed(2)}</p>
                {stats.absentDays > 0 && (
                  <p className="whitespace-nowrap text-xs text-red-700">
                    desconto por {stats.absentDays} falta{stats.absentDays !== 1 ? 's' : ''} − R$ {stats.deduction.toFixed(2)}
                  </p>
                )}
                {stats.extraTotal > 0 && (
                  <p className="whitespace-nowrap text-xs text-primary-700">extras aprovados + R$ {stats.extraTotal.toFixed(2)}</p>
                )}
              </div>
            )}
          </td>
          <td className={`actions${someNoCelular(empVisits.length > 0)}`}>
            {empVisits.length > 0 && (
              <button
                onClick={() => setExpandedEmployee(isExpanded ? null : emp.id + '_fixo')}
                aria-expanded={isExpanded}
                aria-label={isExpanded ? 'Esconder folha de ponto' : 'Ver folha de ponto'}
                className="btn-ghost btn-sm max-md:w-full"
              >
                <span className="md:hidden">{isExpanded ? 'Esconder folha de ponto' : 'Ver folha de ponto'}</span>
                {isExpanded ? <ChevronUp size={16} strokeWidth={1.75} /> : <ChevronDown size={16} strokeWidth={1.75} />}
              </button>
            )}
          </td>
        </tr>

        {isExpanded && empVisits.length > 0 && (
          <tr>
            <td colSpan={5} className={CELULA_DETALHE}>
              <div className="rounded-lg bg-ink-50 p-3 md:rounded-none md:px-5 md:py-4">
                <p className="lbl pb-2">Folha de ponto do mês</p>
                <ul className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line bg-white">
                  {[...empVisits].sort((a, b) => a.visit_date.localeCompare(b.visit_date)).map(v => {
                    const isHoliday = v.is_holiday
                    const isUnavail = v.is_unavailable
                    const clientLink = links?.find(l => l.client_id === v.client_id)
                    const clientName = (clientLink as { client?: { name: string } } | undefined)?.client?.name || '—'
                    const isExtra = (v as { is_extra?: boolean }).is_extra
                    const aprovacao = (v as { extra_approval?: string }).extra_approval
                    const proposto = (v as { proposed_amount?: number }).proposed_amount
                    return (
                      <li key={v.id} className={`space-y-1 px-3 py-2.5 md:px-4 ${isUnavail ? 'bg-red-50' : ''}`}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                          <span className="font-mono font-medium text-ink-900">{formatDate(v.visit_date)}</span>
                          {isHoliday && <Pill tom="info">Feriado</Pill>}
                          {isUnavail && <Aviso tom="late">Falta</Aviso>}
                          {isExtra && aprovacao === 'pendente' && <Pill tom="attention">extra — definir valor</Pill>}
                          {isExtra && aprovacao === 'aprovada' && (
                            <Pill tom="done">
                              extra aprovado{(v as { extra_amount?: number }).extra_amount ? ` +R$ ${Number((v as { extra_amount?: number }).extra_amount).toFixed(2)}` : ''}
                            </Pill>
                          )}
                          {isExtra && aprovacao === 'negada' && <Pill tom="muted">extra não pago</Pill>}
                          {(v as { is_swap?: boolean }).is_swap && (
                            <Pill tom="info" className="whitespace-normal">
                              Troca de dia{(v as { swapped_from?: string }).swapped_from ? ` (no lugar de ${formatDate((v as { swapped_from?: string }).swapped_from!)})` : ''}
                            </Pill>
                          )}
                          {!isHoliday && !isUnavail && v.check_in && (
                            <span className={`font-mono ${v.check_out ? 'text-ink-600' : 'font-medium text-red-700'}`}>
                              {v.check_in.slice(0,5)} — {v.check_out?.slice(0,5) || 'sem saída'}
                              {v.check_in && v.check_out ? ` (${formatDuration(v.check_in.slice(0,5), v.check_out.slice(0,5))})` : ''}
                            </span>
                          )}
                          <span className="text-ink-600">{clientName}</span>
                        </div>
                        {isUnavail && v.unavailability_reason && (
                          <p className="text-xs text-red-700">Motivo: {v.unavailability_reason}</p>
                        )}
                        {v.atestado_url && (
                          <SignedLink value={v.atestado_url} bucket="arquivos" className="link-action block text-xs">Ver atestado</SignedLink>
                        )}
                        {v.observations && (
                          <p className="text-xs italic text-ink-500">"{v.observations}"</p>
                        )}
                        {/* Aprovação inline de dia extra pendente — só chefe */}
                        {isChefe && isExtra && aprovacao === 'pendente' && (
                          <div className="notice mt-2 flex-col items-stretch gap-2">
                            <p className="font-semibold">Dia de folga trabalhado — definir pagamento:</p>
                            {proposto ? (
                              <p className="text-xs">Sugestão (salário÷30): R$ {Number(proposto).toFixed(2)}</p>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="number" step="0.01" placeholder="Valor R$"
                                className="input w-32"
                                value={extraAmounts[v.id] ?? ''}
                                onChange={e => setExtraAmounts(p => ({ ...p, [v.id]: e.target.value }))}
                              />
                              <button
                                className="btn-primary btn-sm"
                                disabled={!extraAmounts[v.id] || decideExtra.isPending}
                                onClick={() => decideExtra.mutate({ visitId: v.id, approve: true, amount: Number(extraAmounts[v.id]), isFixo: true })}
                              >Aprovar</button>
                              <button
                                className="btn-secondary btn-sm"
                                disabled={decideExtra.isPending}
                                onClick={() => decideExtra.mutate({ visitId: v.id, approve: false, amount: null, isFixo: true })}
                              >Não pagar</button>
                            </div>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Visitas e ponto"
        actions={<input className="input w-44" type="month" aria-label="Mês" value={month} onChange={e => setMonth(e.target.value)} />}
      />

      {/* Ponto com entrada e sem saída (todos os meses) */}
      {totalOpenVisits > 0 && (
        <div className="notice notice-late" role="alert">
          <AlertCircle size={18} strokeWidth={1.75} className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{totalOpenVisits === 1 ? '1 pessoa registrou a entrada e não a saída' : `${totalOpenVisits} registros com entrada e sem saída`}</p>
            <ul className="mt-1.5 space-y-1">
              {(openVisits || []).slice(0, 5).map(v => {
                const emp = employees?.find(e => e.id === v.employee_id)
                const link = links?.find(l => l.client_id === v.client_id && l.employee_id === v.employee_id)
                const clientName = (link as { client?: { name: string } } | undefined)?.client?.name || '—'
                return (
                  <li key={v.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-medium">{emp?.full_name || 'Colaborador'}</span>
                    <span>{clientName}, entrou às <span className="font-mono">{v.check_in?.slice(0, 5)}</span> em <span className="font-mono">{formatDate(v.visit_date)}</span></span>
                    {emp && (
                      <button className="font-semibold underline underline-offset-2" onClick={() => navigate(`/colaboradores/${emp.id}`)}>ver perfil</button>
                    )}
                  </li>
                )
              })}
              {totalOpenVisits > 5 && <li className="text-xs">...e mais {totalOpenVisits - 5} registros em aberto</li>}
            </ul>
          </div>
        </div>
      )}

      {/* Abas */}
      <div className="tabbar">
        {([
          { key: 'consultoria', label: 'Consultoria', count: consultoriaEmps.length },
          { key: 'fixos', label: 'Fixos', count: fixoEmps.length },
          { key: 'duvidas', label: 'Dúvidas', count: pendingDuvidas },
        ] as const).map(t => (
          <button
            key={t.key}
            onClick={() => { setTab(t.key); setExpandedEmployee(null) }}
            className={`tab ${tab === t.key ? 'tab-on' : ''}`}
          >
            {t.label}
            {t.count > 0 && (
              <span className={`font-mono text-[11.5px] ${
                t.key === 'duvidas' && pendingDuvidas > 0 ? 'font-semibold text-amber-700' : 'text-ink-400'
              }`}>{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* ─── CONSULTORIA TAB ─── */}
      {tab === 'consultoria' && (
        <>
          <Fatos>
            <Fato rotulo="Visitas no mês" valor={totalVisitsThisMonth} />
            <Fato rotulo="Com visita" valor={employeesWithVisit} dica="nutricionistas ativos este mês" />
            {/* Combinado com o Gabriel: "sem visita" só aparece quando tem alguém */}
            {employeesWithoutVisit > 0 && (
              <Fato rotulo="Sem visita" valor={employeesWithoutVisit} dica="sem registro este mês" tom="late" />
            )}
            {isChefe && (
              <Fato rotulo="A pagar" valor={`R$ ${totalEarningsThisMonth.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`} dica="total consultoria" />
            )}
          </Fatos>

          {/* Visitas extras aguardando decisão do chefe */}
          {isChefe && (() => {
            const pendingExtras = (visits || []).filter(v => (v as { extra_approval?: string }).extra_approval === 'pendente')
            if (!pendingExtras.length) return null
            return (
              <section className="card border-amber-200">
                <div className="card-head">
                  <h2 className="section-title">
                    {pendingExtras.length} visita{pendingExtras.length > 1 ? 's' : ''} extra{pendingExtras.length > 1 ? 's' : ''} aguardando sua decisão
                  </h2>
                  <span className="text-xs text-ink-500">passou do combinado de horas do mês</span>
                </div>
                <ul className="divide-y divide-line-soft">
                  {pendingExtras.map(v => {
                    const emp = employees?.find(e => e.id === v.employee_id)
                    const link = links?.find(l => l.client_id === v.client_id && l.employee_id === v.employee_id)
                    const clientName = (link as { client?: { name: string } } | undefined)?.client?.name || '—'
                    const proposed = Number((v as { proposed_amount?: number }).proposed_amount) || 0
                    return (
                      <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-3 md:px-5">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-ink-900">{emp?.full_name || 'Colaborador'}</p>
                          <p className="text-xs text-ink-500">
                            <span className="font-mono">{formatDate(v.visit_date)}</span> · {clientName}{v.unit_name ? ` · ${v.unit_name}` : ''}
                            {v.check_in && v.check_out ? ` · ${v.check_in.slice(0,5)}–${v.check_out.slice(0,5)} (${formatDuration(v.check_in.slice(0,5), v.check_out.slice(0,5))})` : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <button
                            className="btn-primary btn-sm"
                            disabled={decideExtra.isPending}
                            onClick={() => decideExtra.mutate({ visitId: v.id, approve: true, amount: proposed || null })}
                          >
                            Pagar{proposed ? ` R$ ${proposed.toFixed(2)}` : ''}
                          </button>
                          <button
                            className="btn-secondary btn-sm"
                            disabled={decideExtra.isPending}
                            onClick={() => decideExtra.mutate({ visitId: v.id, approve: false, amount: null })}
                          >
                            Não pagar
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })()}

          {consultoriaEmps.length === 0 ? (
            <EmptyState icon={User} title="Nenhum nutricionista de consultoria ativo" />
          ) : (
            <div className="card overflow-hidden">
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Pessoa</th>
                    <th>Situação</th>
                    <th className="num">Horas</th>
                    <th>Quinzenas</th>
                    {isChefe && <th className="num">A pagar</th>}
                    <th><span className="sr-only">Visitas</span></th>
                  </tr>
                </thead>
                <tbody>
                  {consultoriaEmps.map(emp => renderConsultoriaEmployee(emp))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ─── FIXOS TAB ─── */}
      {tab === 'fixos' && (
        <>
          {(() => {
            const semRegistro = fixoEmps.filter(e => !getEmployeeVisitsThisMonth(e.id).some(v => v.check_out)).length
            return (
              <Fatos>
                <Fato rotulo="Nutricionistas fixos" valor={fixoEmps.length} dica="ativos" />
                <Fato rotulo="Com registro" valor={fixoEmps.filter(e => getEmployeeVisitsThisMonth(e.id).some(v => v.check_out)).length} dica="registraram ponto este mês" />
                {semRegistro > 0 && <Fato rotulo="Sem registro" valor={semRegistro} dica="sem ponto registrado" tom="attention" />}
              </Fatos>
            )
          })()}

          {(() => {
            const totalPending = fixoEmps.reduce((acc, emp) => {
              return acc + getEmployeeVisitsThisMonth(emp.id).filter(v => (v as { extra_approval?: string }).extra_approval === 'pendente').length
            }, 0)
            return totalPending > 0 ? (
              <div className="notice">
                <AlertCircle size={18} strokeWidth={1.75} className="mt-0.5 shrink-0" />
                <div>
                  <p className="font-semibold">{totalPending} folga{totalPending > 1 ? 's' : ''} trabalhada{totalPending > 1 ? 's' : ''} aguardando decisão de valor</p>
                  <p className="text-xs">Expanda o colaborador para aprovar ou negar o pagamento</p>
                </div>
              </div>
            ) : null
          })()}

          {fixoEmps.length === 0 ? (
            <EmptyState icon={ClipboardList} title="Nenhum nutricionista fixo ativo" />
          ) : (
            <div className="card overflow-hidden">
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Pessoa</th>
                    <th>Situação</th>
                    <th className="num">Dias preenchidos</th>
                    <th className="num">Salário líquido estimado</th>
                    <th><span className="sr-only">Folha de ponto</span></th>
                  </tr>
                </thead>
                <tbody>
                  {fixoEmps.map(emp => renderFixoEmployee(emp))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ─── FREELAS TAB ─── */}
      {tab === 'freelas' && (
        <div className="space-y-3">
          {freelaEmps.length === 0 && (
            <EmptyState icon={User} title="Nenhum freela ativo no momento" hint="Adicione um freela pelo detalhe do colaborador." />
          )}
          {freelaEmps.map(emp => {
            const empLinks = (links || []).filter(l => l.employee_id === emp.id && l.service_type === 'Volante')
            const empVisits = getEmployeeVisitsThisMonth(emp.id)
            const workedDays = empVisits.filter(v => v.check_out && !v.is_holiday && !v.is_unavailable)
            return (
              <div key={emp.id} className="card p-4 md:p-5">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <button className="font-semibold text-ink-900 hover:underline text-left" onClick={() => navigate(`/colaboradores/${emp.id}`)}>
                      {emp.full_name}
                    </button>
                    <div className="flex gap-2 mt-1 flex-wrap text-xs">
                      {empLinks.length === 0 && <span className="text-ink-400">Sem freela ativo</span>}
                      {empLinks.map(l => {
                        const end = (l as { contract_end_date?: string }).contract_end_date
                        const dr = (l as { daily_rate?: number }).daily_rate
                        return (
                          <span key={l.id} className="text-ink-600">
                            {(l as { client?: { name: string } }).client?.name}
                            {end ? ` até ${formatDate(end)}` : ''}
                            {dr ? ` · R$ ${Number(dr).toFixed(2)}/dia` : ''}
                          </span>
                        )
                      })}
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-ink-500">{workedDays.length} dia(s) trabalhado(s)</p>
                    {empLinks.some(l => (l as { daily_rate?: number }).daily_rate) && (
                      <Stamp>
                        R$ {empLinks.reduce((total, l) => {
                          const dr = (l as { daily_rate?: number }).daily_rate || 0
                          const linkVisits = workedDays.filter(v => v.client_id === l.client_id)
                          return total + linkVisits.length * dr
                        }, 0).toFixed(2)}
                      </Stamp>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* ─── DÚVIDAS TAB ─── */}
      {tab === 'duvidas' && (
        (duvidas || []).length === 0 ? (
          <EmptyState icon={MessageCircle} title="Nenhuma dúvida enviada ainda"
            hint="Quando os colaboradores enviarem perguntas pelo portal, elas aparecerão aqui." />
        ) : (
          <ul className="card divide-y divide-line-soft overflow-hidden">
            {(duvidas || []).map(d => {
              const emp = (d as { employee?: { id: string; full_name: string } }).employee
              const isAnswered = !!d.answered_at
              return (
                <li key={d.id} className="space-y-2 px-4 py-4 md:px-5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm font-semibold text-ink-900">{emp?.full_name || 'Colaborador'}</span>
                    <span className="font-mono text-xs text-ink-500">
                      {new Date(d.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {isAnswered ? <Pill tom="done">Respondida</Pill> : <Pill tom="attention">Pendente</Pill>}
                    {emp && (
                      <button className="link-action ml-auto" onClick={() => navigate(`/colaboradores/${emp.id}`)}>
                        ver perfil
                      </button>
                    )}
                  </div>
                  <p className="rounded-lg bg-ink-50 px-3 py-2 text-sm text-ink-800">{d.message}</p>

                  {isAnswered && d.answer && (
                    <div className="rounded-lg border border-line px-3 py-2">
                      <p className="lbl mb-0.5">Resposta do RH</p>
                      <p className="text-sm text-ink-800">{d.answer}</p>
                    </div>
                  )}

                  {!isAnswered && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <input
                        className="input min-w-0 flex-1 basis-56"
                        placeholder="Digite sua resposta..."
                        aria-label={`Resposta para ${emp?.full_name || 'colaborador'}`}
                        value={answers[d.id] || ''}
                        onChange={e => setAnswers(prev => ({ ...prev, [d.id]: e.target.value }))}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && (answers[d.id] || '').trim()) {
                            responderDuvida.mutate({ id: d.id, answer: answers[d.id].trim() })
                          }
                        }}
                      />
                      <button
                        className="btn-primary"
                        disabled={!answers[d.id]?.trim() || responderDuvida.isPending}
                        onClick={() => {
                          if (answers[d.id]?.trim()) {
                            responderDuvida.mutate({ id: d.id, answer: answers[d.id].trim() })
                          }
                        }}
                      >
                        <Send size={16} strokeWidth={1.75} />
                        Responder
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )
      )}
    </div>
  )
}
