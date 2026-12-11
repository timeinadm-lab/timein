import { useState, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus, Download, Check, RefreshCw, AlertTriangle, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Trash2, FileSpreadsheet, X, Paperclip, Search, MoreHorizontal, Pencil, Wallet, ExternalLink, FileCheck2, FileX2 } from 'lucide-react'
import { supabase, fetchAll } from '../../lib/supabase'
import { parcelasDoVinculo, parcelaDoMes, proximaParcela } from '../../lib/contrato'
import { formatDate, formatCurrency, hojeISO, semAcento, tipoDoVinculo, pagaPorDiaria, ehTemporario, salarioConsultoria } from '../../lib/utils'
import { vinculoAtivo } from '../../lib/vinculo'
import { jornadaDoVinculo, desvioDoDia, TOLERANCIA_MIN } from '../../lib/jornada'
import type { VinculoJornada } from '../../lib/jornada'
import { exportToCSV } from '../../lib/exportUtils'
import { SkeletonRows } from '../../components/ui/Skeleton'
import { SignedLink } from '../../components/ui/SignedFile'
import { format, startOfMonth, endOfMonth, getDaysInMonth, addDays, addMonths, parseISO } from 'date-fns'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'
import PorDiaDePagamento from './PorDiaDePagamento'
import { carregarPagamentosDoMes, carregarGastosDoMes, carregarFolhaDoMes, contasDoMes } from '../../lib/folhaDoMes'
import type { Etapa, WorkerGroup } from '../../lib/folhaDoMes'
import { planoDaPrevisao, valorDoFechamento, correcoesDoVinculo } from '../../lib/planoLancamentos'
import type { BasePlano, Correcao, LancamentoExistente } from '../../lib/planoLancamentos'
import type { FolhaRel } from '../../lib/relatorioSaidas'
import AjudaDeCusto from './AjudaDeCusto'
import Reembolsos from './Reembolsos'
import Comprovantes from './Comprovantes'

type Tab = 'dias' | 'folha' | 'pagos' | 'ajuda' | 'comprovantes' | 'reembolsos'

const CAT_COLORS: Record<string, string> = {
  Salário: 'bg-blue-100 text-blue-700',
  Fornecedor: 'bg-purple-100 text-purple-700',
  Imposto: 'bg-red-100 text-red-700',
  Outro: 'bg-gray-100 text-gray-600',
}
const STATUS_COLORS: Record<string, string> = {
  Pendente: 'bg-amber-100 text-amber-700',
  Pago: 'bg-green-100 text-green-700',
  Cancelado: 'bg-gray-100 text-gray-600',
}

// Etapas do pagamento de um vínculo, sempre nesta ordem:
//   lancar   → ainda não tem lançamento no mês
//   conferir → tem a previsão (Fixo/Freela); falta fechar pelo realizado
//   pagar    → lançamento final aberto; falta marcar como pago
//   pago     → tudo pago
// Consultoria/auditoria não têm "conferir": o lançamento já sai das visitas.
// (o tipo Etapa mora em lib/folhaDoMes)

function Etapas({ etapa, porTrabalho }: { etapa: Etapa; porTrabalho: boolean }) {
  const ordem: Etapa[] = ['lancar', 'conferir', 'pagar', 'pago']
  const passos: Etapa[] = porTrabalho ? ['lancar', 'pagar'] : ['lancar', 'conferir', 'pagar']
  const atualIdx = ordem.indexOf(etapa)
  const nome: Record<Etapa, string> = { lancar: 'A lançar', conferir: 'A conferir', pagar: 'A pagar', pago: 'Pago' }
  // Barrinhas discretas: feito = verde, atual = âmbar, falta = cinza
  return (
    <span className="flex items-center gap-2" aria-label={`Etapa: ${nome[etapa]}`}>
      <span className="flex items-center gap-0.5" aria-hidden="true">
        {passos.map(k => {
          const i = ordem.indexOf(k)
          const cor = i < atualIdx ? 'bg-primary-600' : k === etapa ? 'bg-amber-500' : 'bg-ink-200'
          return <span key={k} className={`w-4 h-1 rounded-full ${cor}`} />
        })}
      </span>
      <span className={`text-xs font-medium ${etapa === 'pago' ? 'text-green-700' : 'text-ink-700'}`}>{nome[etapa]}</span>
    </span>
  )
}

export default function PaymentList() {
  const navigate = useNavigate()
  const qc = useQueryClient()

  // Horas acima do combinado (migração 062): pagar a hora extra ou não.
  // A visita já foi paga pelo valor inteiro; isto decide só o extra.
  // Visita registrada sem valor: recalcula com a mesma conta do portal, depois
  // que o RH coloca o preço na unidade do cliente. Só preenche o que está vazio.
  const recalcularSemValor = useMutation({
    mutationFn: async ({ empId, clientId }: { empId: string; clientId: string }) => {
      const { data, error } = await supabase.rpc('rh_recalcular_visitas_sem_valor', {
        p_employee: empId, p_client: clientId, p_ini: monthStart, p_fim: monthEnd,
      })
      if (error) throw new Error(/rh_recalcular_visitas_sem_valor|function/i.test(error.message) ? 'Falta rodar a migração 072 no Supabase.' : error.message)
      return data as { corrigidas: number; sem_preco: number }
    },
    onSuccess: (r) => {
      if (r?.corrigidas) toast.success(`${r.corrigidas} visita${r.corrigidas > 1 ? 's' : ''} com valor agora`)
      if (r?.sem_preco) toast.error(`${r.sem_preco} ainda sem valor: o cliente/unidade continua sem preço por visita.`, { duration: 8000 })
      if (r && !r.corrigidas && !r.sem_preco) toast('Nenhuma visita sem valor neste mês.')
      qc.invalidateQueries({ queryKey: ['folha-ponto'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const decidirHorasAcima = useMutation({
    mutationFn: async ({ visitId, pagar, valor }: { visitId: string; pagar: boolean; valor: number | null }) => {
      if (pagar && !(valor && valor > 0)) throw new Error('Informe o valor da hora extra')
      const { data: { user } } = await supabase.auth.getUser()
      const { error } = await supabase.from('nutritionist_visits').update({
        excesso_status: pagar ? 'pago' : 'nao_pago',
        excesso_valor: pagar ? Math.round(valor! * 100) / 100 : null,
        excesso_decidido_em: new Date().toISOString(),
        excesso_decidido_por: user?.id ?? null,
      }).eq('id', visitId)
      if (error) throw error
    },
    onSuccess: (_d, v) => {
      toast.success(v.pagar ? 'Hora extra aprovada. Entra no próximo lançamento.' : 'Hora extra marcada como não paga.')
      qc.invalidateQueries({ queryKey: ['folha-ponto'] })
      qc.invalidateQueries({ queryKey: ['avisos-sino'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  // Abre em "Por dia de pagamento": dia 8, 15, 20 e avulsos (pedido de 30/09/2026)
  // ?aba=ajuda / ?aba=comprovantes abre direto na aba (link da ficha do colaborador)
  const [tab, setTab] = useState<Tab>(() => {
    const aba = new URLSearchParams(window.location.search).get('aba')
    return aba === 'ajuda' || aba === 'comprovantes' || aba === 'folha' || aba === 'pagos' || aba === 'reembolsos' ? aba : 'dias'
  })
  // Mês pode vir no link (?mes=aaaa-mm) — a Jornada abre Pagamentos no mês dela
  const [paramsUrl] = useSearchParams()
  const [filterMonth, setFilterMonth] = useState(() => {
    const m = paramsUrl.get('mes')
    return m && /^\d{4}-\d{2}$/.test(m) ? m : format(new Date(), 'yyyy-MM')
  })
  // Filtro por etapa e busca da folha. O antigo filtro de status ia no banco e
  // escondia lançamentos: com "Pago" selecionado a linha achava que não havia
  // pendente, mostrava "Gerar" de novo e os totais saíam errados.
  const [filtroEtapa, setFiltroEtapa] = useState<'' | Etapa | 'semana' | 'atrasado'>('')
  const [busca, setBusca] = useState('')
  const mesRef = useRef<HTMLInputElement>(null)
  const [contaAberta, setContaAberta] = useState<string | null>(null)
  const [acoesDe, setAcoesDe] = useState<string | null>(null)
  // Formulário de gasto aberto: guarda o VÍNCULO (linha), não a pessoa —
  // senão quem tem dois vínculos abria o formulário nas duas linhas
  const [newExpenseEmpId, setNewExpenseEmpId] = useState<string | null>(null)
  const [confirmDelExpense, setConfirmDelExpense] = useState<string | null>(null)
  const [expForm, setExpForm] = useState({ description: '', amount: '', category: 'Reembolso', notes: '' })
  const [editAmountLink, setEditAmountLink] = useState<{ linkId: string; name: string; current: number } | null>(null)
  const [editAmountVal, setEditAmountVal] = useState('')

  const nomeDoMes = new Date(filterMonth + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  const monthStart = format(startOfMonth(new Date(filterMonth + '-15')), 'yyyy-MM-dd')
  const monthEnd = format(endOfMonth(new Date(filterMonth + '-15')), 'yyyy-MM-dd')

  // ── Pagamentos — filter by reference_month (falls back to due_date range) ──
  const { data: payments, isLoading, isFetching: pagBuscando, isSuccess: pagOk } = useQuery({
    queryKey: ['payments', filterMonth],
    queryFn: () => carregarPagamentosDoMes(filterMonth),
  })

  // ── Expenses for this month ──
  const { data: expenses, isFetching: gastosBuscando, isSuccess: gastosOk } = useQuery({
    queryKey: ['expenses', filterMonth],
    queryFn: () => carregarGastosDoMes(filterMonth),
  })

  const addExpense = useMutation({
    mutationFn: async ({ empId, clientId }: { empId: string; clientId?: string | null }) => {
      if (!expForm.description || !expForm.amount) throw new Error('Preencha descrição e valor')
      if (!(Number(expForm.amount) > 0)) throw new Error('Informe um valor maior que zero')
      const registro: Record<string, unknown> = {
        employee_id: empId,
        // De qual cliente é: quem tem dois vínculos aparecia em duas linhas e o
        // mesmo gasto entrava nas duas — pago em dobro.
        client_id: clientId || null,
        description: expForm.description,
        amount: Number(expForm.amount),
        category: expForm.category,
        notes: expForm.notes || null,
        reference_month: filterMonth,
        // Lançado aqui pelo RH já nasce aprovado: quem está lançando é quem aprova
        status: 'aprovado',
        reviewed_at: new Date().toISOString(),
      }
      let { error } = await supabase.from('employee_expenses').insert(registro)
      // Migração 053 ainda não rodada: a coluna client_id não existe. Grava sem
      // ela em vez de travar o lançamento.
      if (error && /client_id/i.test(error.message)) {
        const { client_id: _c, ...semCliente } = registro
        ;({ error } = await supabase.from('employee_expenses').insert(semCliente))
      }
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Gasto registrado!')
      qc.invalidateQueries({ queryKey: ['expenses', filterMonth] })
      setNewExpenseEmpId(null)
      setExpForm({ description: '', amount: '', category: 'Reembolso', notes: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Apagar um gasto lançado. Faltava: quem lançasse duas vezes por engano não
  // tinha como desfazer, e o valor duplicado seguia direto pro pagamento.
  const deleteExpense = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('employee_expenses').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Lançamento apagado.')
      qc.invalidateQueries({ queryKey: ['expenses', filterMonth] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Analisar reembolso pedido pelo portal. Sem isso, o que a colaboradora
  // digitava entrava sozinho no pagamento — o portal prometia uma aprovação
  // que não existia em lugar nenhum.
  // Reembolso (093, pedido de 14/10/2026): padrão = o contrato (ajuda semanal →
  // próxima segunda; o resto → no salário, no dia 8/15/20 da pessoa). Na
  // aprovação o RH pode jogar para a próxima segunda.
  const { data: comAjudaSemanal } = useQuery({
    queryKey: ['links-ajuda-semanal'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employee_client_links').select('employee_id, contract_end_date, ended_at')
        .eq('cost_assistance_periodo', 'semana').gt('cost_assistance', 0)
      if (error) return new Set<string>()
      return new Set((data || []).filter(l => vinculoAtivo(l)).map(l => l.employee_id as string))
    },
  })
  const proximaSegunda = (() => { const d = new Date(hojeISO() + 'T12:00:00'); d.setDate(d.getDate() + ((8 - (d.getDay() || 7)) % 7)); return format(d, 'dd/MM') })()
  const reviewExpense = useMutation({
    mutationFn: async ({ id, status, naSemana }: { id: string; status: 'aprovado' | 'negado'; naSemana?: boolean }) => {
      const registro: Record<string, unknown> = { status, reviewed_at: new Date().toISOString() }
      if (status === 'aprovado') registro.pagar_na_semana = !!naSemana
      const { error } = await supabase.from('employee_expenses').update(registro).eq('id', id)
      if (error && /pagar_na_semana/.test(error.message)) throw new Error('Rode a migração 093 no Supabase para escolher onde o reembolso é pago.')
      if (error) throw error
    },
    onSuccess: (_d, v) => {
      toast.success(v.status === 'negado' ? 'Reembolso negado.'
        : v.naSemana ? `Reembolso aprovado — pago na segunda ${proximaSegunda} (Ajuda de custo).` : 'Reembolso aprovado — entra no salário.')
      qc.invalidateQueries({ queryKey: ['ajudas-custo'] })
      qc.invalidateQueries({ queryKey: ['expenses', filterMonth] })
      qc.invalidateQueries({ queryKey: ['reembolsos-mes', filterMonth] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // ── Folha de ponto: vínculos ativos + desligados com visitas pendentes ──
  const { data: folhaData, isLoading: folhaLoading, isFetching: folhaBuscando, isSuccess: folhaOk } = useQuery({
    queryKey: ['folha-ponto', filterMonth],
    queryFn: () => carregarFolhaDoMes(filterMonth),
    // Always load so Estimativa tab can group correctly
    enabled: true,
  })

  const markPaid = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('payments').update({
        status: 'Pago',
        paid_at: new Date().toISOString(),
      }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Marcado como pago!'); qc.invalidateQueries({ queryKey: ['payments'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const togglePayFull = useMutation({
    mutationFn: async ({ linkId, value }: { linkId: string; value: boolean }) => {
      const { error } = await supabase.from('employee_client_links').update({ pay_full_salary: value }).eq('id', linkId)
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['folha-ponto'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Insere lançamento; se as colunas client_id/link_id ainda não existirem (migração 024
  // pendente), tenta de novo sem elas para não travar o pagamento.
  const insertPayment = async (record: Record<string, unknown>) => {
    // Mesmo vínculo, mês, vencimento e tipo já lançado (e não cancelado)? Não grava
    // de novo — dois cliques rápidos ou duas pessoas ao mesmo tempo davam lançamento em dobro.
    if (record.link_id && record.reference_month && record.due_date && record.type) {
      const { data: ja } = await supabase.from('payments').select('id')
        .eq('link_id', record.link_id as string).eq('reference_month', record.reference_month as string)
        .eq('due_date', record.due_date as string).eq('type', record.type as string)
        .neq('status', 'Cancelado').limit(1)
      if (ja?.length) {
        qc.invalidateQueries({ queryKey: ['payments'] })
        throw new Error('Esse lançamento já existe — alguém lançou agora há pouco. A tela foi atualizada.')
      }
    }
    const { error } = await supabase.from('payments').insert(record)
    if (error && /column|link_id|client_id/i.test(error.message)) {
      const { client_id: _c, link_id: _l, ...legacy } = record
      const { error: e2 } = await supabase.from('payments').insert(legacy)
      if (e2) throw e2
      return
    }
    if (error) throw error
  }

  type GenRow = {
    employee: { id: string; full_name: string } | undefined
    client: { id: string; name: string } | undefined
    linkId: string
    service_type: string
    monthly_amount: number
    adjusted_amount: number
    realAmt: number
    cost_assistance: number
    extrasAprovados: number
    payDay: number
    payDaysAll?: number[]
    visits: { visit_date: string; visit_rate?: number | null }[]
    multaEncerramento?: number
    isFreela?: boolean
    salarioConsult?: boolean
    rescisao?: { fim: string; ini: string } | null
    parcela?: { numero: number; total: number; data: string } | null
    encerradoPor?: string | null
  }

  // A conta do mês mora em lib/folhaDoMes (a mesma do relatório da semana)
  const { ehAdiantamento, donoDoGasto, gastosDaLinha, aprovadosDe, empExpensesTotal, empGastos, empAdiantamento,
    porTrabalho, lancamentosDaLinha, payForLink, r2, contaDaLinha, hojeStr, em7dias, etapaDaLinha, linhas, aguardandoRH } =
    contasDoMes(filterMonth, folhaData, payments, expenses)
  // A conta do lançamento de um vínculo — a MESMA para o botão Lançar, o
  // fechamento e a correção automática (lib/planoLancamentos, com testes)
  const baseDoPlano = (row: { service_type: string; salarioConsult?: boolean; visits: { visit_date: string; visit_rate?: number | null }[]; linkId: string; cost_assistance: number; extrasAprovados: number; multaEncerramento?: number; adjusted_amount: number; realAmt: number; payDaysAll?: number[]; payDay: number; isFreela?: boolean }): BasePlano => {
    const porVisita = row.service_type === 'Consultoria' && !row.salarioConsult
    const soma = (f: (d: number) => boolean) => row.visits
      .filter(v => f(Number(v.visit_date.slice(8, 10))))
      .reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
    return {
      mes: filterMonth, porVisita,
      q1: porVisita ? soma(d => d <= 15) : 0,
      q2: porVisita ? soma(d => d > 15) : 0,
      extras: empExpensesTotal(row.linkId) + row.cost_assistance + row.extrasAprovados + (row.multaEncerramento || 0),
      previsto: row.adjusted_amount,
      realizado: row.realAmt,
      diasPagamento: row.payDaysAll || [],
      diaPadrao: row.payDay || (row.isFreela ? 20 : 5),
    }
  }

  const expensesPendentes = (expenses ?? []).filter(e => (e as { status?: string }).status === 'pendente')

  const baseRecord = (row: GenRow) => ({
    status: 'Pendente',
    recurrence: 'Mensal',
    category: 'Salário',
    employee_id: row.employee!.id,
    client_id: row.client?.id ?? null,
    link_id: row.linkId.startsWith('dismissed-') ? null : row.linkId,
    reference_month: filterMonth,
  })

  // Lança só a 2ª quinzena da consultoria (quando a 1ª já foi lançada antes)
  const lancarSegundaQuinzena = useMutation({
    mutationFn: async ({ row, valor, vence }: { row: GenRow; valor: number; vence: string }) => {
      if (!row.employee) throw new Error('Sem colaborador')
      const monthLabel = new Date(filterMonth + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
      const who = `${row.employee.full_name}${row.client ? ` (${row.client.name})` : ''}`
      await insertPayment({
        ...baseRecord(row),
        type: 'Estimativa',
        description: `Honorários – ${who} – 2ª quinzena ${monthLabel}`,
        amount: valor,
        due_date: vence,
      })
    },
    onSuccess: () => { toast.success('2ª quinzena lançada'); qc.invalidateQueries({ queryKey: ['payments'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const autoGeneratePayment = useMutation({
    mutationFn: async (row: GenRow) => {
      if (!row.employee) throw new Error('Sem colaborador')
      const monthLabel = new Date(filterMonth + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
      const who = `${row.employee.full_name}${row.client ? ` (${row.client.name})` : ''}`
      const base = baseDoPlano(row)
      const plano = planoDaPrevisao(base)
      if (base.porVisita && base.q1 <= 0 && base.q2 <= 0 && base.extras <= 0) throw new Error('Nenhuma visita registrada neste mês — nada a lançar.')
      const isFreela = !!row.isFreela
      if (!base.porVisita && isFreela && plano.reduce((t, i) => t + i.valor, 0) <= 0) throw new Error('Sem dias na agenda neste mês — nada a lançar. Marque os dias ou feche pelo realizado.')
      // Consultoria: dia 20 (1ª quinzena) e dia 8 do mês seguinte (2ª). Fixo: dia(s) do contrato.
      const label = !base.porVisita && isFreela ? 'Diárias' : 'Honorários'
      for (const item of plano) {
        await insertPayment({
          ...baseRecord(row),
          type: 'Estimativa',
          description: `${label} – ${who} – ${item.parte === 'mês' ? monthLabel : `${item.parte} ${monthLabel}`}`,
          amount: item.valor,
          due_date: item.vencimento,
        })
      }
    },
    onSuccess: () => {
      toast.success('Lançamento gerado!')
      qc.invalidateQueries({ queryKey: ['payments'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const generateRealPayment = useMutation({
    mutationFn: async (row: GenRow) => {
      if (!row.employee) throw new Error('Sem colaborador')
      // Vence no dia do contrato do MÊS DA FOLHA — o mesmo da previsão. Antes
      // contava a partir de hoje: fechar um dia depois do vencimento jogava o
      // pagamento para o mês seguinte e ele não aparecia como atrasado.
      const payDay = row.payDay || 5
      const vencePrevisto = lancamentosDaLinha(row).filter(p => p.status === 'Pendente').map(p => p.due_date).sort()[0]
      const vence = vencePrevisto || `${filterMonth}-${String(payDay).padStart(2, '0')}`
      const monthLabel = new Date(filterMonth + '-15').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
      // O Real substitui a Estimativa do mês: o que já foi pago dela sai do
      // valor, e a parte ainda pendente é cancelada. Antes ficavam as duas
      // abertas e dava para pagar em dobro.
      const estimativas = lancamentosDaLinha(row).filter(p => p.type !== 'Real')
      const jaPago = estimativas.filter(p => p.status === 'Pago').reduce((s, p) => s + (Number(p.amount) || 0), 0)
      const pendentes = estimativas.filter(p => p.status === 'Pendente')
      await insertPayment({
        ...baseRecord(row),
        type: 'Real',
        description: row.parcela && row.rescisao
          ? `Contrato – ${row.employee.full_name}${row.client ? ` (${row.client.name})` : ''} – data ${row.parcela.numero} de ${row.parcela.total} (${formatDate(row.rescisao.ini)} a ${formatDate(row.rescisao.fim)})${jaPago > 0 ? ` (já pago ${formatCurrency(jaPago)})` : ''}`
          : row.rescisao
          ? `Rescisão – ${row.employee.full_name}${row.client ? ` (${row.client.name})` : ''} – até ${formatDate(row.rescisao.fim)}${jaPago > 0 ? ` (já pago ${formatCurrency(jaPago)})` : ''}`
          : `[REAL] ${row.isFreela ? 'Diárias' : 'Honorários'} – ${row.employee.full_name}${row.client ? ` (${row.client.name})` : ''} – ${monthLabel}${jaPago > 0 ? ` (já pago ${formatCurrency(jaPago)})` : ''}`,
        amount: valorDoFechamento(baseDoPlano(row), jaPago),
        due_date: vence,
      })
      if (pendentes.length) {
        const { error } = await supabase.from('payments').update({ status: 'Cancelado' }).in('id', pendentes.map(p => p.id))
        if (error) throw new Error('Real gerado, mas não consegui cancelar a estimativa pendente: ' + error.message)
      }
    },
    onSuccess: () => {
      toast.success('Pagamento real gerado!')
      qc.invalidateQueries({ queryKey: ['folha-ponto', filterMonth] })
      qc.invalidateQueries({ queryKey: ['payments'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const updateLinkAmount = useMutation({
    mutationFn: async ({ linkId, amount }: { linkId: string; amount: number }) => {
      const { error } = await supabase.from('employee_client_links').update({ monthly_amount: amount }).eq('id', linkId)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Valor atualizado!')
      qc.invalidateQueries({ queryKey: ['folha-ponto', filterMonth] })
      setEditAmountLink(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Baixar a folha em Excel. O mês na tela vai detalhado (resumo, dia a dia e
  // reembolsos); a aba de pagamentos traz TODOS os meses, que é o histórico
  // colaborador por colaborador.
  const [baixando, setBaixando] = useState(false)
  const baixarExcel = async () => {
    setBaixando(true)
    try {
      // Sem embed: payments.client_id e employee_id foram criados como uuid
      // solto, sem chave estrangeira, então o PostgREST não sabe ligar as
      // tabelas ("Could not find a relationship"). Buscamos os nomes à parte.
      const [{ data: pagRaw, error }, { data: emps }, { data: clis }] = await Promise.all([
        supabase.from('payments')
          .select('description, amount, due_date, status, type, reference_month, paid_at, employee_id, client_id')
          .order('due_date', { ascending: false }),
        supabase.from('employees').select('id, full_name'),
        supabase.from('clients').select('id, name'),
      ])
      if (error) throw error
      const nomeEmp = new Map((emps ?? []).map(e => [e.id, e.full_name]))
      const nomeCli = new Map((clis ?? []).map(c => [c.id, c.name]))
      const todosPagamentos = (pagRaw ?? []).map(p => ({
        ...p,
        employee: { full_name: nomeEmp.get((p as { employee_id?: string }).employee_id ?? '') ?? '' },
        client: { name: nomeCli.get((p as { client_id?: string }).client_id ?? '') ?? '' },
      }))
      const { exportFolhaExcel } = await import('../../lib/folhaExcel')
      await exportFolhaExcel(
        (folhaData ?? []) as unknown as Parameters<typeof exportFolhaExcel>[0],
        (expenses ?? []) as unknown as Parameters<typeof exportFolhaExcel>[1],
        (todosPagamentos ?? []) as unknown as Parameters<typeof exportFolhaExcel>[2],
        filterMonth,
      )
      toast.success('Planilha baixada!')
    } catch (e) {
      toast.error('Não foi possível gerar a planilha: ' + (e as Error).message)
    } finally {
      setBaixando(false)
    }
  }

  // Totals driven by active vinculos (folhaData), not by payments records
  const valorPrevisto = (r: typeof folhaData extends (infer U)[] | undefined ? U : never) =>
    porTrabalho(r) ? (r.actualAmount || 0) : (r.adjusted_amount ?? r.monthly_amount)
  const totalEstimativa = (folhaData ?? []).reduce((s, r) => s + valorPrevisto(r) + r.cost_assistance + (r.extrasAprovados || 0), 0)
  // Adiantamento não é gasto — fica fora deste total (ele reduz o pagamento)
  const totalExpenses = expenses?.filter(e => !ehAdiantamento(e)).reduce((s, e) => s + (Number(e.amount) || 0), 0) ?? 0
  const totalPago = payments?.filter(p => p.status === 'Pago').reduce((s, p) => s + (p.amount || 0), 0) ?? 0
  const totalAtrasado = payments?.filter(p => p.status === 'Pendente' && p.due_date < hojeISO()).reduce((s, p) => s + (p.amount || 0), 0) ?? 0

  type Linha = typeof linhas[number]

  // ── Lançamento pendente acompanha a conta (pedido do Gabriel, 01/10/2026) ──
  // Salário, ajuda de custo, dia de pagamento, gastos ou visitas mudaram e
  // ainda não foi pago: o lançamento pendente é corrigido sozinho, com a mesma
  // conta do "Lançar". Não mexe no que já foi pago, no que foi ajustado à mão,
  // nem em lançamento de antes de 01/10 (quando o ajuste à mão não era marcado).
  // Folha de mês passado só para consultoria (a 2ª quinzena vence no mês seguinte).
  const SINCRONIZA_DESDE = '2026-10-01'
  const sincronizando = useRef(false)
  const aplicarCorrecoes = async (correcoes: Correcao[]) => {
    let feitas = 0
    for (const c of correcoes) {
      // Só se continua pendente e com o mesmo valor (ninguém mexeu nesse meio-tempo)
      const { data, error } = await supabase.from('payments')
        .update({ amount: c.para, due_date: c.vencimentoPara })
        .eq('id', c.id).eq('status', 'Pendente').eq('amount', c.de)
        .select('id')
      if (!error && data?.length) feitas++
    }
    if (feitas) qc.invalidateQueries({ queryKey: ['payments'] })
    return feitas
  }
  useEffect(() => {
    if (sincronizando.current || !folhaOk || !pagOk || !gastosOk || folhaBuscando || pagBuscando || gastosBuscando) return
    // Sem a coluna da migração 073 não dá para saber o que foi ajustado à mão: não mexe
    if (!(payments ?? []).some(p => 'ajuste_manual' in (p as object))) return
    const mesAtual = format(new Date(), 'yyyy-MM')
    const mesAnterior = format(addDays(startOfMonth(new Date()), -1), 'yyyy-MM')
    const correcoes: Correcao[] = []
    for (const l of linhas) {
      const porVisita = l.row.service_type === 'Consultoria' && !l.row.salarioConsult
      if (filterMonth < (porVisita ? mesAnterior : mesAtual)) continue
      const ls = lancamentosDaLinha(l.row) as unknown as LancamentoExistente[]
      if (!ls.length || ls.some(p => String(p.created_at || '') < SINCRONIZA_DESDE)) continue
      correcoes.push(...correcoesDoVinculo(baseDoPlano(l.row), ls))
    }
    if (!correcoes.length) return
    sincronizando.current = true
    aplicarCorrecoes(correcoes)
      .then(n => { if (n) toast.success(`${n} lançamento${n > 1 ? 's' : ''} pendente${n > 1 ? 's' : ''} atualizado${n > 1 ? 's' : ''} com os valores de hoje`) })
      .finally(() => { sincronizando.current = false })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folhaOk, pagOk, gastosOk, folhaBuscando, pagBuscando, gastosBuscando, folhaData, payments, expenses, filterMonth])
  const corrigirAgora = useMutation({
    mutationFn: aplicarCorrecoes,
    onSuccess: n => { if (n) toast.success('Lançamento atualizado para o valor de hoje'); else toast.error('Não atualizou: o lançamento mudou ou já foi pago. Atualize a tela.') },
    onError: (e: Error) => toast.error(e.message),
  })

  const termoBusca = semAcento(busca.trim())
  const passaFiltro = (l: Linha) => {
    if (termoBusca && !semAcento(`${l.row.employee?.full_name || ''} ${l.row.client?.name || ''}`).includes(termoBusca)) return false
    if (!filtroEtapa) return true
    if (filtroEtapa === 'semana') return l.et.venceSemana
    if (filtroEtapa === 'atrasado') return l.et.atrasado
    if (filtroEtapa === 'lancar') return l.et.etapa === 'lancar' && l.conta.total > 0
    return l.et.etapa === filtroEtapa
  }
  const contagem = {
    // "A lançar" só conta quem tem algo a receber
    lancar: linhas.filter(l => l.et.etapa === 'lancar' && l.conta.total > 0).length,
    conferir: linhas.filter(l => l.et.etapa === 'conferir').length,
    pagar: linhas.filter(l => l.et.etapa === 'pagar').length,
    pago: linhas.filter(l => l.et.etapa === 'pago').length,
    semana: linhas.filter(l => l.et.venceSemana).length,
    atrasado: linhas.filter(l => l.et.atrasado).length,
  }

  // Folha para o relatório do mês: a conta, o lançado e o pago de cada vínculo
  const ROTULO_ETAPA: Record<string, string> = { lancar: 'A lançar', conferir: 'A conferir', pagar: 'A pagar', pago: 'Pago' }
  const folhaRel: FolhaRel[] = linhas.map(l => ({
    pessoa: l.row.employee?.full_name || '',
    cliente: l.row.client?.name || '',
    tipo: porTrabalho(l.row) ? 'Consultoria (por visita)' : l.row.salarioConsult ? 'Consultoria (salário)' : l.row.isFreela ? 'Fixo (diária)' : 'Fixo',
    diaPagamento: porTrabalho(l.row) ? '20 (1ª quinz.) e 8 do mês seguinte (2ª)' : ((l.row.payDaysAll || []).length ? l.row.payDaysAll.join(' e ') : String(l.row.payDay || '')),
    etapa: ROTULO_ETAPA[l.et.etapa] || l.et.etapa,
    conta: l.conta.total,
    lancado: l.lancado,
    pago: l.et.somaPaga,
    aberto: l.aberto,
  }))

  // Unlinked payment records (manual, no vínculo)
  const linkedEmpIds = new Set((folhaData ?? []).map(r => r.employee?.id).filter(Boolean))
  const unlinkedPayments = (payments ?? []).filter(p => {
    const eid = (p as { employee_id?: string }).employee_id
    return !eid || !linkedEmpIds.has(eid) || (p as { origem?: string | null }).origem === 'visita_equipe'
  })

  const cancelPayment = useMutation({
    mutationFn: async (paymentId: string) => {
      const { error } = await supabase.from('payments').update({ status: 'Cancelado' }).eq('id', paymentId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Lançamento cancelado.'); qc.invalidateQueries({ queryKey: ['payments'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Excluir de vez — só permitido para lançamento já Cancelado (2 passos de segurança)
  const deletePayment = useMutation({
    mutationFn: async (paymentId: string) => {
      const { error } = await supabase.from('payments').delete().eq('id', paymentId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Lançamento excluído.'); qc.invalidateQueries({ queryKey: ['payments'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Helper: render a payment row table (used for unlinked/manual payments)
  const PaymentTable = ({ list }: { list: typeof unlinkedPayments }) => (
    list.length === 0
      ? <p className="text-sm text-gray-400 py-3 text-center">Nenhum lançamento.</p>
      : <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left px-3 py-2 text-xs font-medium text-gray-500">COLABORADOR</th>
                <th className="text-left px-3 py-2 text-xs font-medium text-gray-500">VALOR</th>
                <th className="text-left px-3 py-2 text-xs font-medium text-gray-500">VENCIMENTO</th>
                <th className="text-left px-3 py-2 text-xs font-medium text-gray-500">STATUS</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {list.map(p => (
                <tr key={p.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2">
                    {(() => {
                      const emp = (p as { employee?: { id: string; full_name: string; status?: string } }).employee
                      return emp?.id ? (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            className="font-medium text-sm text-primary-700 hover:underline text-left"
                            onClick={() => navigate(`/colaboradores/${emp.id}`, { state: { tab: 'vinculos' } })}
                          >
                            {emp.full_name}
                          </button>
                          {emp.status && emp.status !== 'Ativo' && (
                            <span className="badge bg-red-100 text-red-600 text-xs">Inativo</span>
                          )}
                        </div>
                      ) : (
                        <p className="font-medium text-sm">{p.description}</p>
                      )
                    })()}
                    {p.category && <span className={`badge text-xs ml-1 ${CAT_COLORS[p.category] || 'bg-gray-100'}`}>{p.category}</span>}
                  </td>
                  <td className="px-3 py-2 font-semibold">{formatCurrency(p.amount)}</td>
                  <td className="px-3 py-2 text-gray-500 text-xs">{formatDate(p.due_date)}</td>
                  <td className="px-3 py-2"><span className={`badge ${STATUS_COLORS[p.status] || 'bg-gray-100'}`}>{p.status}</span></td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1 justify-end">
                      {p.status === 'Pendente' && (
                        <>
                          <button onClick={() => markPaid.mutate(p.id)} className="btn-primary text-xs flex items-center gap-1 py-1"><Check size={12} />Pago</button>
                          <button onClick={() => cancelPayment.mutate(p.id)} className="btn-ghost text-xs text-red-500 hover:text-red-700">Cancelar</button>
                        </>
                      )}
                      <button onClick={() => navigate(`/pagamentos/${p.id}/editar`)} className="btn-ghost text-xs">Editar</button>
                      {p.status === 'Cancelado' && (
                        <button
                          onClick={async () => { if (await confirmar({ titulo: 'Excluir este lançamento de vez?', texto: 'Não dá para desfazer.', perigo: true })) deletePayment.mutate(p.id) }}
                          className="btn-ghost text-xs text-red-500 hover:text-red-700 flex items-center gap-1"
                        ><Trash2 size={12} />Excluir</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
  )

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <p className="eyebrow mb-1">Financeiro</p>
          <h1 className="page-title">Pagamentos</h1>
        </div>
        <div className="flex gap-2">
          {/* Exportações da folha só na Conferência; a aba Pagar tem a planilha do contador */}
          {tab === 'folha' && <>
          <button onClick={baixarExcel} disabled={baixando} className="btn-secondary text-sm"
            title="Planilha com resumo, dia a dia, reembolsos e o histórico de pagamentos de todos os meses">
            <FileSpreadsheet size={16} /><span className="hidden sm:inline">{baixando ? 'Gerando...' : 'Baixar Excel'}</span>
          </button>
          <button onClick={() => exportToCSV(payments ?? [], 'pagamentos.csv')} className="btn-ghost text-sm hidden sm:inline-flex"><Download size={16} />CSV</button>
          </>}
          <button onClick={() => navigate('/pagamentos/novo')} className="btn-primary text-sm"><Plus size={16} />Novo</button>
        </div>
      </div>

      {/* Resumo do mês: quanto é a folha, quanto já saiu e quanto falta.
          Antes eram 4 cartões aqui e outros 4 iguais dentro da aba — e o
          "Folha do mês" somava o salário cheio mesmo de quem tinha falta. */}
      {(tab === 'folha' || tab === 'pagos') && (() => {
        const folhaTotal = r2(linhas.reduce((s, l) => s + l.conta.total, 0))
        const outrosAbertos = unlinkedPayments.filter(p => p.status === 'Pendente').reduce((s, p) => s + (Number(p.amount) || 0), 0)
        const faltaPagar = r2(linhas.reduce((s, l) => s + l.aberto, 0) + outrosAbertos)
        const pct = totalPago + faltaPagar > 0 ? Math.round((totalPago / (totalPago + faltaPagar)) * 100) : 0
        return (
          <div className="card p-4 md:p-5">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-xs text-ink-500">
                  Folha de {nomeDoMes}
                </p>
                <p className="text-3xl md:text-4xl font-semibold text-ink-900 tnum mt-1 tracking-tight">{formatCurrency(folhaTotal)}</p>
                <p className="text-xs text-ink-400 mt-0.5">{linhas.length} vínculo{linhas.length !== 1 ? 's' : ''} ativo{linhas.length !== 1 ? 's' : ''} no mês</p>
              </div>
              <div className="grid grid-cols-3 gap-2 w-full sm:w-auto">
                <div className="px-3 py-1 sm:border-l border-ink-100">
                  <p className="text-xs text-ink-500">Já pago</p>
                  <p className="text-sm md:text-base font-semibold text-green-700 tnum">{formatCurrency(totalPago)}</p>
                </div>
                <div className="px-3 py-1 border-l border-ink-100">
                  <p className="text-xs text-ink-500">Falta pagar</p>
                  <p className="text-sm md:text-base font-semibold text-ink-900 tnum">{formatCurrency(faltaPagar)}</p>
                </div>
                <div className="px-3 py-1 border-l border-ink-100">
                  <p className="text-xs text-ink-500">Atrasado</p>
                  <p className={`text-sm md:text-base font-semibold tnum ${totalAtrasado > 0 ? 'text-red-600' : 'text-ink-400'}`}>{formatCurrency(totalAtrasado)}</p>
                </div>
              </div>
            </div>
            <div className="mt-4">
              <div className="h-1.5 rounded-full bg-ink-100 overflow-hidden">
                <div className="h-1.5 rounded-full bg-primary-600 transition-all" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-[11px] text-ink-400 mt-1">{pct}% pago
                {totalExpenses > 0 && <> · gastos e reembolsos no mês: {formatCurrency(totalExpenses)}</>}
                {expensesPendentes.length > 0 && <span className="text-amber-600 font-semibold"> · {expensesPendentes.length} reembolso{expensesPendentes.length > 1 ? 's' : ''} para analisar</span>}
              </p>
            </div>
          </div>
        )
      })()}

      {/* Reembolsos pedidos pelo portal, esperando decisão. O portal promete à
          colaboradora que o gestor vai aprovar — este é o lugar onde isso
          acontece. Sem aprovar, não entra no pagamento. */}
      {expensesPendentes.length > 0 && tab !== 'reembolsos' && (
        <div className="card p-0 overflow-hidden border-l-4 border-l-amber-400">
          <div className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-center gap-x-2 gap-y-1 flex-wrap">
            <AlertTriangle size={16} className="text-amber-600 flex-shrink-0" />
            <p className="text-sm font-semibold text-amber-900">
              {expensesPendentes.length} reembolso{expensesPendentes.length > 1 ? 's' : ''} para analisar
            </p>
            <span className="text-xs text-amber-700 hidden sm:inline">— só entra no pagamento depois que você aprovar</span>
            <button className="sm:ml-auto text-xs font-semibold text-amber-800 underline whitespace-nowrap" onClick={() => setTab('reembolsos')}>Ver todos os reembolsos</button>
          </div>
          <div className="divide-y divide-ink-100">
            {expensesPendentes.map(e => {
              const exp = e as {
                id: string; description: string; amount: number; category?: string
                receipt_url?: string; notes?: string; created_at?: string
                employee?: { full_name: string }; employee_id?: string
              }
              return (
                <div key={exp.id} className="px-4 py-3 flex items-center gap-3 flex-wrap">
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-ink-900">{exp.employee?.full_name}</span>
                      <span className="text-sm text-ink-600">{exp.description}</span>
                      {exp.category && <span className="badge bg-ink-100 text-ink-600 text-xs">{exp.category}</span>}
                    </div>
                    <p className="text-xs text-ink-400 mt-0.5">
                      Pedido em {exp.created_at ? formatDate(exp.created_at.slice(0, 10)) : '—'}
                      {exp.notes ? ` · ${exp.notes}` : ''}
                    </p>
                  </div>
                  <span className="font-bold text-ink-900 tnum">{formatCurrency(Number(exp.amount))}</span>
                  {exp.receipt_url ? (
                    <SignedLink value={exp.receipt_url} bucket="arquivos"
                      className="btn-secondary text-xs inline-flex items-center gap-1 py-1">
                      <Paperclip size={12} /> Ver nota
                    </SignedLink>
                  ) : (
                    <span className="text-xs text-red-600 font-medium bg-red-50 border border-red-200 px-2 py-1 rounded-lg">
                      Sem nota anexada
                    </span>
                  )}
                  <div className="flex gap-1.5 w-full sm:w-auto flex-wrap">
                    {/* Padrão do contrato primeiro (botão cheio); a outra opção ao lado */}
                    {([false, true] as boolean[])
                      .sort((a, b) => Number(b === !!comAjudaSemanal?.has(exp.employee_id || '')) - Number(a === !!comAjudaSemanal?.has(exp.employee_id || '')))
                      .map((naSemana, i) => (
                        <button key={String(naSemana)} onClick={() => reviewExpense.mutate({ id: exp.id, status: 'aprovado', naSemana })}
                          disabled={reviewExpense.isPending}
                          className={`${i === 0 ? 'btn-primary' : 'btn-secondary'} text-xs py-2 flex-1 sm:flex-none`}>
                          <Check size={12} />{naSemana ? `Aprovar · segunda ${proximaSegunda}` : 'Aprovar · no salário'}
                        </button>
                      ))}
                    <button onClick={() => reviewExpense.mutate({ id: exp.id, status: 'negado' })}
                      disabled={reviewExpense.isPending}
                      className="btn-secondary text-xs py-2 text-red-600 flex-1 sm:flex-none"><X size={12} />Negar</button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Mês + abas */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1 card p-1">
          <button className="p-2 rounded-lg hover:bg-ink-100 active:scale-95" aria-label="Mês anterior"
            onClick={() => setFilterMonth(m => format(addDays(new Date(m + '-15'), -30), 'yyyy-MM'))}>
            <ChevronLeft size={18} />
          </button>
          {/* Nome do mês por extenso; tocar abre o calendário do próprio aparelho */}
          <label className="relative px-2 py-1.5 text-sm font-medium text-ink-800 min-w-[9.5rem] text-center cursor-pointer first-letter:uppercase">
            {nomeDoMes}
            <input ref={mesRef} className="absolute inset-0 opacity-0 cursor-pointer" type="month"
              value={filterMonth} onChange={e => e.target.value && setFilterMonth(e.target.value)}
              onClick={() => { try { mesRef.current?.showPicker?.() } catch { /* navegador sem showPicker */ } }}
              aria-label="Escolher mês" />
          </label>
          <button className="p-2 rounded-lg hover:bg-ink-100 active:scale-95" aria-label="Próximo mês"
            onClick={() => setFilterMonth(m => format(addDays(new Date(m + '-15'), 30), 'yyyy-MM'))}>
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="tabbar md:ml-auto w-full md:w-auto">
          {/* Três abas (07/10/2026): Pagar = planilha do contador por dia; Ajuda de custo =
              planilha semanal por projeto; Conferência = onde o RH fecha o mês.
              "Pagos" e "Comprovantes" viraram parte da aba Pagar (?aba= antigo ainda abre). */}
          {([
            ['dias', 'Pagar'],
            ['reembolsos', expensesPendentes.length ? `Reembolsos (${expensesPendentes.length})` : 'Reembolsos'],
            ['ajuda', 'Ajuda de custo'],
            ['folha', 'Conferência (RH)'],
          ] as const).map(([k, label]) => (
            <button key={k} onClick={() => setTab(k as Tab)}
              className={`tab ${tab === k ? 'tab-on' : ''}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Filtro por etapa + busca — acha rápido quem falta lançar, conferir ou pagar */}
      {tab === 'folha' && linhas.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
            <input className="input pl-9 pr-9" placeholder="Buscar colaborador ou cliente…" value={busca}
              onChange={e => setBusca(e.target.value)} enterKeyHint="search" />
            {busca && (
              <button onClick={() => setBusca('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-ink-400 hover:bg-ink-100" aria-label="Limpar busca">
                <X size={14} />
              </button>
            )}
          </div>
          <div className="flex gap-1.5 overflow-x-auto scrollbar-none -mx-4 px-4 md:mx-0 md:px-0 md:flex-wrap">
            {([
              ['', 'Todos', linhas.length, 'bg-ink-900 text-white'],
              ['lancar', 'A lançar', contagem.lancar, 'bg-ink-900 text-white'],
              ['conferir', 'A conferir', contagem.conferir, 'bg-ink-900 text-white'],
              ['pagar', 'A pagar', contagem.pagar, 'bg-ink-900 text-white'],
              ['semana', 'Vence em 7 dias', contagem.semana, 'bg-ink-900 text-white'],
              ['atrasado', 'Atrasados', contagem.atrasado, 'bg-ink-900 text-white'],
              ['pago', 'Pagos', contagem.pago, 'bg-ink-900 text-white'],
            ] as const).filter(([k, , n]) => k === '' || n > 0 || filtroEtapa === k).map(([k, rotulo, n, corAtiva]) => (
              <button key={k || 'todos'} onClick={() => setFiltroEtapa(k)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors active:scale-95 ${
                  filtroEtapa === k ? corAtiva : 'bg-white border border-ink-200 text-ink-600 hover:border-ink-300'}`}>
                {rotulo}
                <span className={`tnum rounded-full px-1.5 py-px text-[10px] ${filtroEtapa === k ? 'bg-white/25' : k === 'atrasado' ? 'bg-red-100 text-red-700' : 'bg-ink-100 text-ink-500'}`}>{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── POR DIA DE PAGAMENTO ── */}
      {tab === 'dias' && (
        <PorDiaDePagamento
          mes={filterMonth}
          nomeMes={nomeDoMes}
          aguardando={folhaOk ? aguardandoRH : []}
          irParaConferir={nome => { setTab('folha'); setFiltroEtapa(''); setBusca(nome) }}
          irParaFolhaDe={m => { setFilterMonth(m); setTab('folha'); setFiltroEtapa('') }}
          reembolsos={(expenses ?? []) as never}
          folha={folhaRel}
        />
      )}

      {/* ── FOLHA DO MÊS ── */}
      {tab === 'folha' && (
        <div className="space-y-4">
          {isLoading || folhaLoading
            ? <SkeletonRows count={6} />
            : (folhaData?.length ?? 0) === 0 && unlinkedPayments.length === 0
              ? <div className="card p-8 text-center text-gray-400">Nenhum colaborador com vínculo ativo e valor definido. Adicione um vínculo com salário para aparecer aqui.</div>
              : <>
              {/* Sem vínculo ativo, mas existem lançamentos avulsos no mês —
                  mostra o aviso e deixa "Outros Lançamentos" visível abaixo */}
              {(folhaData?.length ?? 0) === 0 && (
                <div className="card p-5 text-center text-gray-400 text-sm">
                  Nenhum colaborador com vínculo ativo e valor definido — abaixo estão os lançamentos avulsos deste mês.
                </div>
              )}
              {/* Os gráficos (rosca e barras) saíram em 05/10/2026: não ajudavam a pagar
                  ninguém e deixavam a tela carregada. Os números estão no resumo do topo. */}
              {/* Colaboradores agrupados por tipo. Cada linha mostra UMA próxima
                  ação (Lançar → Conferir → Pagar). Antes a mesma linha tinha
                  Gerar, Real, Pago e Editar juntos — fácil pagar a coisa errada. */}
              {linhas.filter(passaFiltro).length === 0 && (busca || filtroEtapa) && (
                <div className="card p-6 text-center">
                  <p className="text-sm font-semibold text-ink-700">Ninguém nesse filtro</p>
                  <button onClick={() => { setBusca(''); setFiltroEtapa('') }} className="text-xs text-primary-700 font-semibold mt-1 hover:underline">Limpar filtros</button>
                </div>
              )}
              {([
                { key: 'consultoria' as WorkerGroup, label: 'Consultoria' },
                { key: 'fixo_plantao' as WorkerGroup, label: 'Fixos e plantão' },
              ]).map(({ key, label }) => {
                const doGrupo = linhas.filter(l => l.row.group === key)
                const visiveis = doGrupo.filter(passaFiltro)
                if (!visiveis.length) return null
                const totalGrupo = r2(doGrupo.reduce((s, l) => s + l.conta.total, 0))
                const faltaGrupo = r2(doGrupo.reduce((s, l) => s + l.aberto, 0))
                return (
                  <div key={key} className="card overflow-hidden">
                    <div className="px-4 py-3 border-b border-ink-100 flex items-center justify-between gap-3">
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span className="text-sm font-semibold text-ink-900">{label}</span>
                        <span className="text-sm text-ink-400 tnum">{doGrupo.length}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-semibold text-ink-900 tnum">{formatCurrency(totalGrupo)}</p>
                        <p className="text-[11px] text-ink-400 tnum">{faltaGrupo > 0 ? `falta ${formatCurrency(faltaGrupo)}` : 'tudo pago'}</p>
                      </div>
                    </div>
                    <div className="divide-y divide-ink-100">
                      {visiveis.map(({ row, conta, et, lancado, divergente, encerradoEm, faltaQ2, mesSeguinte }) => {
                        const isFreela = !!row.isFreela
                        const isConsultoria = porTrabalho(row)
                        const diff = isConsultoria ? 0 : row.actualDays + row.diasFolga - row.expDaysToDate
                        const isShort = !isConsultoria && !row.salarioConsult && !row.porHoras && row.actualDays + row.diasFolga < row.expDaysToDate
                        const nome = row.employee?.full_name || '—'
                        const contaVisivel = contaAberta === row.linkId

                        // A ação principal da linha — só uma
                        // Nada a pagar ainda (consultoria sem visita no mês, fixo que começa no
                        // próximo ciclo): sem botão — antes "Lançar" só dava erro.
                        const nadaAPagar = et.etapa === 'lancar' && conta.total <= 0
                        // Encerramento de fixo/plantão: o acerto só fecha com a folha ponto
                        // completa até o último dia (regra do Gabriel, 28/09/2026)
                        const folhaIncompleta = !!row.rescisao && (row.rescisao.pendentes > 0 || row.rescisao.semSaida > 0)
                          && (et.etapa === 'lancar' || et.etapa === 'conferir')
                        const acao = folhaIncompleta ? null
                          : et.etapa === 'lancar' && !nadaAPagar
                          ? {
                              rotulo: isConsultoria ? 'Lançar pagamento' : 'Lançar previsão',
                              dica: isConsultoria ? 'Cria o pagamento pelas visitas registradas (dia 20 e dia 8)' : 'Cria a previsão do mês. Depois você confere pelo realizado.',
                              fazer: () => autoGeneratePayment.mutate(row),
                              ocupado: autoGeneratePayment.isPending,
                              icone: <Plus size={15} />,
                              estilo: 'btn-secondary',
                            }
                          : et.etapa === 'conferir'
                            ? {
                                rotulo: `Conferir e fechar · ${formatCurrency(Math.max(0, conta.fechamento - et.somaPaga))}`,
                                dica: isFreela
                                  ? `Fecha pelos dias trabalhados: ${row.actualDays} × ${formatCurrency(row.dailyRate || 0)}. A previsão pendente é cancelada.`
                                  : row.faltas > 0
                                    ? `Salário − ${row.faltas} falta(s) × ${formatCurrency(row.valorDia)}. A previsão pendente é cancelada.`
                                    : 'Escala cumprida: fecha pelo salário integral. A previsão pendente é cancelada.',
                                fazer: () => generateRealPayment.mutate(row),
                                ocupado: generateRealPayment.isPending,
                                icone: <RefreshCw size={15} />,
                                estilo: 'btn-secondary',
                              }
                            : et.etapa === 'pagar' && et.proximo
                              ? {
                                  rotulo: `Marcar pago · ${formatCurrency(Number(et.proximo.amount) || 0)}`,
                                  dica: `${et.proximo.description || ''} — vence ${formatDate(et.proximo.due_date)}`,
                                  fazer: async () => {
                                    const p = et.proximo!
                                    if (await confirmar({
                                      titulo: `Confirmar pagamento de ${formatCurrency(Number(p.amount) || 0)}?`,
                                      texto: `${nome}${row.client ? ` · ${row.client.name}` : ''}\n${p.description || ''}`,
                                      confirmar: 'Sim, foi pago',
                                    })) markPaid.mutate(p.id)
                                  },
                                  ocupado: markPaid.isPending,
                                  icone: <Check size={15} />,
                                  estilo: 'btn-secondary',
                                }
                              : null

                        return (
                          <div key={row.linkId} className="p-4 space-y-3">
                            {/* Quem é + quanto */}
                            <div className="flex items-start gap-3">
                              <div className="flex-1 min-w-0">
                                {/* Nome abre a Jornada da pessoa no mês: o que ela fez e por que recebe isso */}
                                <button
                                  className="font-medium text-ink-900 hover:underline text-left leading-snug"
                                  title="Abrir a jornada do mês"
                                  onClick={() => navigate(`/jornada?pessoa=${row.employee?.id}&mes=${filterMonth}`)}
                                >
                                  {nome}
                                </button>
                                <div className="flex items-center gap-1.5 flex-wrap mt-1 text-xs text-ink-500">
                                  {row.client?.name && <span className="font-medium text-ink-600">{row.client.name}</span>}
                                  {contaVisivel && row.work_schedule && <span className="text-ink-400">· {row.work_schedule}</span>}
                                  {isFreela && !row.freelaConsultoria && <span className="text-ink-500">· por diária</span>}
                                  {isFreela && row.startDate
                                    ? <span className="text-ink-400">{formatDate(row.startDate)}{row.freelaEnd ? ` → ${formatDate(row.freelaEnd)}` : ''}</span>
                                    : contaVisivel && row.startDate && <span className="text-ink-400">desde {formatDate(row.startDate)}</span>}
                                  {row.payFullSalary && !isConsultoria && <span className="text-ink-500">· salário inteiro</span>}
                                  {encerradoEm && <span className="text-red-600">· encerrado em {formatDate(encerradoEm)}</span>}
                                  {/* Sem dia marcado o lançamento vai para o dia 5 ("Avulsos"), fora do 8/15/20 */}
                                  {!isConsultoria && !isFreela && !(row.payDaysAll || []).some(d => [8, 15, 20].includes(d)) && row.employee?.id && (
                                    <button className="text-red-600 font-medium hover:underline" onClick={() => navigate(`/colaboradores/${row.employee!.id}`)}>
                                      · sem dia de pagamento (8, 15 ou 20) — editar vínculo
                                    </button>
                                  )}
                                </div>
                              </div>
                              <button
                                onClick={() => setContaAberta(contaVisivel ? null : row.linkId)}
                                className={`text-right shrink-0 rounded-lg px-2.5 py-1 -mr-1 transition-colors active:scale-95 ${contaVisivel ? 'bg-ink-100' : 'hover:bg-ink-50'}`}
                                title="Ver a conta"
                                aria-expanded={contaVisivel}
                              >
                                <span className="flex items-center justify-end gap-1 text-[11px] text-ink-400">
                                  A pagar {contaVisivel ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                </span>
                                <span className="block text-base md:text-lg font-semibold text-ink-900 tnum leading-tight">{formatCurrency(conta.total)}</span>
                              </button>
                            </div>

                            {/* Como está o mês */}
                            <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap text-xs">
                              {isConsultoria ? (
                                <span className="text-ink-600">
                                  {row.actualVisits} visita{row.actualVisits !== 1 ? 's' : ''} · {formatCurrency(row.actualAmount || 0)}
                                </span>
                              ) : isFreela ? (
                                <span className="text-ink-600">
                                  {row.actualDays}/{row.expDays} dias · diária {formatCurrency(row.dailyRate || 0)}
                                </span>
                              ) : (
                                <>
                                  <span className="text-ink-600">Salário {formatCurrency(row.monthly_amount)}</span>
                                  {row.salarioConsult && row.progConsultoria && (() => {
                                    const p = row.progConsultoria
                                    const faltando = Math.max(0, p.ateHoje - p.realizadas)
                                    return (
                                      <span className={faltando > 0 ? 'text-red-600 font-medium' : 'text-ink-500'}
                                        title="Todas as consultorias dela no mês, em todos os clientes com salário fixo">
                                        Consultorias: {p.realizadas} de {p.ateHoje} programadas até hoje
                                        {faltando > 0 ? ` — ${faltando} não realizada${faltando > 1 ? 's' : ''}` : ''}
                                        {p.mes > p.ateHoje ? ` · ${p.mes - p.ateHoje} ainda no mês` : ''}
                                      </span>
                                    )
                                  })()}
                                  {!row.salarioConsult && (row.faltas > 0 || contaVisivel) && <>
                                  <span className={row.faltas > 0 ? 'text-red-600 font-medium' : 'text-ink-500'}>
                                    {row.faltas > 0
                                      ? `${row.faltas} falta${row.faltas > 1 ? 's' : ''} · −${formatCurrency(row.faltas * row.valorDia)}`
                                      : row.payFullSalary ? 'Sem desconto' : row.presencaCompleta ? 'Foi todos os dias' : 'Escala OK'}
                                  </span>
                                  <span className="text-ink-400">{row.actualDays + row.diasFolga}/{row.faltas > 0 ? row.diasCobraveis : row.expDays} dias{row.diasFolga > 0 ? ` (${row.diasFolga} folga${row.diasFolga > 1 ? 's' : ''})` : ''}{row.faltas > 0 ? ' até hoje' : ''}</span>
                                  </>}
                                </>
                              )}
                              {row.ausencias.length > 0 && (
                                <span className="text-ink-500">
                                  {row.ausenciasComAtestado.length > 0 && <span className="text-blue-600">{row.ausenciasComAtestado.length} c/ atestado</span>}
                                  {row.ausenciasComAtestado.length > 0 && row.ausencias.length > row.ausenciasComAtestado.length && ' · '}
                                  {row.ausencias.length > row.ausenciasComAtestado.length && <span className="text-red-500">{row.ausencias.length - row.ausenciasComAtestado.length} s/ atestado</span>}
                                </span>
                              )}
                              {isShort && row.faltas === 0 && <span className="text-amber-600 font-medium">{Math.abs(diff)} dia(s) sem registro</span>}
                              {row.foraJornada.menos > 0 && (
                                <button type="button" onClick={() => navigate('/jornada')} className="text-amber-600 font-medium hover:underline">
                                  {row.foraJornada.menos} dia(s) abaixo da jornada
                                </button>
                              )}
                              {contaVisivel && row.foraJornada.mais > 0 && (
                                <button type="button" onClick={() => navigate('/jornada')} className="text-sky-700 hover:underline">
                                  {row.foraJornada.mais} dia(s) acima da jornada
                                </button>
                              )}
                              {row.reportRequired && row.semRelatorio > 0 && (
                                <span className="text-red-600">{row.semRelatorio} sem relatório</span>
                              )}
                              {contaVisivel && row.reportRequired && row.semRelatorio === 0 && (row.actualVisits > 0 || row.actualDays > 0) && (
                                <span className="text-ink-400">relatórios ok</span>
                              )}
                            </div>

                            {/* A conta, item por item */}
                            {contaVisivel && (
                              <div className="rounded-xl border border-ink-100 bg-ink-50/60 p-3 text-sm space-y-1.5 animate-fade-in">
                                {conta.itens.map((i, idx) => (
                                  <div key={idx} className="flex items-start justify-between gap-3">
                                    <span className="text-ink-600 min-w-0">
                                      {i.rotulo}
                                      {i.nota && <span className="block text-[11px] text-ink-400 leading-snug">{i.nota}</span>}
                                    </span>
                                    <span className={`tnum font-semibold whitespace-nowrap ${i.valor < 0 ? 'text-red-600' : 'text-ink-800'}`}>
                                      {i.valor < 0 ? '− ' : ''}{formatCurrency(Math.abs(i.valor))}
                                    </span>
                                  </div>
                                ))}
                                <div className="border-t border-ink-200 pt-1.5 flex justify-between font-bold text-ink-900">
                                  <span>A pagar</span><span className="tnum">{formatCurrency(conta.total)}</span>
                                </div>
                                {et.somaPaga > 0 && (
                                  <div className="flex justify-between text-xs text-green-700 font-medium">
                                    <span>Já pago neste mês</span><span className="tnum">{formatCurrency(et.somaPaga)}</span>
                                  </div>
                                )}
                                {conta.fechamento !== conta.total && (
                                  <p className="text-[11px] text-ink-400">Pelo realizado até hoje o fechamento daria {formatCurrency(conta.fechamento)}.</p>
                                )}
                              </div>
                            )}

                            {/* Etapa + a próxima ação */}
                            <div className="flex items-center gap-2 flex-wrap">
                              {!nadaAPagar && <Etapas etapa={et.etapa} porTrabalho={isConsultoria} />}
                              <span className="text-[11px] text-ink-500">
                                {et.etapa === 'pago'
                                  ? (et.ultimoPago ? <>em {formatDate(et.ultimoPago.slice(0, 10))}</> : null)
                                  : et.atrasado ? <span className="text-red-600 font-semibold">Atrasado desde {formatDate(et.proximo!.due_date)}</span>
                                  : et.proximo ? <>Vence {formatDate(et.proximo.due_date)}{et.pendentes.length > 1 ? ` (+${et.pendentes.length - 1})` : ''}</>
                                  : nadaAPagar ? (isConsultoria ? 'sem visitas no mês' : 'nada a pagar neste mês')
                                  : null}
                              </span>
                              <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
                                {acao && (
                                  <button onClick={acao.fazer} disabled={acao.ocupado} title={acao.dica}
                                    className={`${acao.estilo} text-sm flex-1 sm:flex-none py-2`}>
                                    {acao.icone}{acao.rotulo}
                                  </button>
                                )}
                                <button onClick={() => setAcoesDe(row.linkId)} className="btn-secondary px-2.5 py-2" aria-label="Mais ações" title="Mais ações">
                                  <MoreHorizontal size={18} />
                                </button>
                              </div>
                            </div>

                            {/* Encerramento: folha ponto precisa estar completa até o último dia */}
                            {row.rescisao && (
                              <div className={`flex items-start gap-2 rounded-xl px-3 py-2 text-xs ${folhaIncompleta ? 'bg-amber-50 border border-amber-200 text-amber-900' : 'bg-ink-50 text-ink-700'}`}>
                                <AlertTriangle size={14} className={`shrink-0 mt-0.5 ${folhaIncompleta ? 'text-amber-600' : 'text-ink-400'}`} />
                                <span>
                                  <strong>{row.parcela ? `Data combinada ${row.parcela.numero} de ${row.parcela.total}` : `Encerramento em ${formatDate(row.rescisao.fim)}`}</strong> — {row.parcela ? 'cobre' : 'acerto'} de {formatDate(row.rescisao.ini)} a {formatDate(row.rescisao.fim)} ({row.rescisao.diasCorridos} dias corridos).
                                  {row.rescisao.esperados !== null
                                    ? <> Folha ponto: {row.rescisao.registrados} de {row.rescisao.esperados} dias da escala registrados.</>
                                    : <> Escala sem dias de folga cadastrados — confira a folha ponto antes de fechar.</>}
                                  {row.rescisao.semSaida > 0 && <> {row.rescisao.semSaida} registro(s) sem horário de saída.</>}
                                  {folhaIncompleta && <> <strong>O acerto só fecha com a folha ponto completa</strong> — peça para ela preencher os dias que faltam.</>}
                                </span>
                              </div>
                            )}

                            {/* 2ª quinzena da consultoria ainda sem lançamento */}
                            {faltaQ2 > 0 && (
                              <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl bg-amber-50 border border-amber-200 px-3 py-2">
                                <span className="text-xs text-amber-900 flex items-center gap-1.5">
                                  <AlertTriangle size={13} className="text-amber-600 shrink-0" />
                                  <span><strong>Visitas do dia 16 em diante ainda não lançadas</strong> · {formatCurrency(faltaQ2)} · vence 08/{mesSeguinte.slice(5, 7)}</span>
                                </span>
                                <button className="btn-secondary text-xs py-1" disabled={lancarSegundaQuinzena.isPending}
                                  onClick={() => lancarSegundaQuinzena.mutate({ row, valor: faltaQ2, vence: `${mesSeguinte}-08` })}>
                                  Lançar 2ª quinzena
                                </button>
                              </div>
                            )}

                            {/* Lançado não bate com o que daria hoje */}
                            {divergente && (
                              <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                                <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600" />
                                <span>
                                  <strong>O valor mudou depois do lançamento.</strong> Lançado {formatCurrency(lancado)}; pelo que está registrado hoje daria {formatCurrency(conta.fechamento)}.
                                  {(() => {
                                    const corr = correcoesDoVinculo(baseDoPlano(row), lancamentosDaLinha(row) as unknown as LancamentoExistente[])
                                    return corr.length > 0 ? <> <button className="underline font-semibold" disabled={corrigirAgora.isPending} onClick={() => corrigirAgora.mutate(corr)}>Atualizar para {formatCurrency(corr.reduce((t, c) => t + c.para, 0))}</button> ·</> : null
                                  })()}
                                  {et.proximo && <> <button className="underline font-semibold" onClick={() => navigate(`/pagamentos/${et.proximo!.id}/editar`)}>Ajustar à mão</button></>}
                                </span>
                              </div>
                            )}

                            {/* Visita sem valor: o pagamento sairia sem ela. Coloca o preço
                                na unidade do cliente e recalcula (migração 072) */}
                            {(row.visitasSemValor?.length || 0) > 0 && (
                              <div className="flex items-start justify-between gap-3 flex-wrap rounded-xl bg-red-50 border border-red-200 px-3 py-2">
                                <span className="text-xs text-red-900 flex items-start gap-1.5">
                                  <AlertTriangle size={13} className="text-red-600 shrink-0 mt-0.5" />
                                  <span>
                                    <strong>{row.visitasSemValor.length} visita{row.visitasSemValor.length > 1 ? 's' : ''} sem valor</strong>
                                    {' '}— {row.visitasSemValor.map(v => formatDate(v.visit_date)).join(', ')}. Não entra{row.visitasSemValor.length > 1 ? 'm' : ''} no pagamento.
                                    {' '}Coloque o preço por visita na unidade do cliente e clique Recalcular.
                                  </span>
                                </span>
                                <span className="flex gap-3 shrink-0">
                                  {row.client && (
                                    <button onClick={() => navigate(`/clientes/${row.client!.id}`)} className="text-xs font-semibold text-red-900 underline whitespace-nowrap">Abrir cliente</button>
                                  )}
                                  <button disabled={recalcularSemValor.isPending}
                                    onClick={() => row.employee && row.client && recalcularSemValor.mutate({ empId: row.employee.id, clientId: row.client.id })}
                                    className="text-xs font-semibold text-red-900 underline whitespace-nowrap">
                                    {recalcularSemValor.isPending ? 'Recalculando…' : 'Recalcular'}
                                  </button>
                                </span>
                              </div>
                            )}

                            {/* Extra aguardando decisão. Ficava invisível aqui: só extra
                                APROVADO entra no valor, então quem lançou um extra via o
                                pagamento sair sem ele e sem nenhum aviso. */}
                            {(row.extrasPendentes?.length || 0) > 0 && (
                              <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl bg-amber-50 border border-amber-200 px-3 py-2">
                                <span className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                                  <AlertTriangle size={13} className="text-amber-600" />
                                  {row.extrasPendentes.length} extra{row.extrasPendentes.length > 1 ? 's' : ''} aguardando sua decisão
                                  <span className="font-normal text-amber-700">
                                    — {row.extrasPendentes.map(v => formatDate(v.visit_date)).join(', ')}. Só entra no pagamento depois de aprovar.
                                  </span>
                                </span>
                                <button onClick={() => navigate('/visitas')} className="text-xs font-semibold text-amber-900 underline whitespace-nowrap">
                                  Decidir agora →
                                </button>
                              </div>
                            )}

                            {(row.horasAcimaPendentes?.length || 0) > 0 && (
                              <HorasAcimaBox visitas={row.horasAcimaPendentes} salvando={decidirHorasAcima.isPending}
                                onDecidir={(visitId, pagar, valor) => decidirHorasAcima.mutate({ visitId, pagar, valor })} />
                            )}

                            {/* Situações do ciclo que mudam o valor */}
                            {row.comParcelas && (
                              <div className="flex items-start gap-1.5 rounded-xl px-3 py-2 text-xs bg-blue-50 border border-blue-200 text-blue-900">
                                <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                                <span>
                                  Contrato com <strong>datas de pagamento combinadas</strong>.
                                  {row.parcela
                                    ? <> Este mês paga a data {row.parcela.numero} de {row.parcela.total} ({formatDate(row.parcela.data)}): {formatCurrency(row.adjusted_amount)}.</>
                                    : row.proximaParcela
                                      ? <> Nada a pagar neste mês. Próxima: {formatDate(row.proximaParcela.data)} — {formatCurrency(row.proximaParcela.valor)}.</>
                                      : <> Todas as datas já foram pagas.</>}
                                  {' '}As datas mudam em Editar vínculo.
                                </span>
                              </div>
                            )}
                            {!isConsultoria && !row.comParcelas && (row.isPartialCycle || row.startsAfterCycle) && (
                              <div className={`flex items-center justify-between gap-2 flex-wrap rounded-xl px-3 py-2 text-xs ${row.startsAfterCycle && !row.payFullSalary ? 'bg-red-50 border border-red-200 text-red-800' : 'bg-amber-50 border border-amber-200 text-amber-900'}`}>
                                <span className="flex items-center gap-1.5">
                                  <AlertTriangle size={13} />
                                  {row.startsAfterCycle && !row.payFullSalary
                                    ? `Começou ${formatDate(row.startDate!)}, depois do fechamento do ciclo — nada a pagar neste mês.`
                                    : `Entrou no meio do ciclo (${formatDate(row.startDate!)}) — ${row.payFullSalary ? 'pagando salário inteiro' : `proporcional: ${formatCurrency(row.adjusted_amount)}`}.`}
                                </span>
                                <button className="font-semibold underline whitespace-nowrap"
                                  onClick={() => togglePayFull.mutate({ linkId: row.linkId, value: !row.payFullSalary })}>
                                  {row.payFullSalary ? 'Voltar ao proporcional' : 'Pagar inteiro'}
                                </button>
                              </div>
                            )}

                            {/* Formulário de gasto / adiantamento */}
                            {newExpenseEmpId === row.linkId && (
                              <div className="rounded-xl border border-ink-200 bg-white p-3 space-y-2">
                                <div className="flex items-center justify-between">
                                  <p className="text-sm font-semibold text-ink-800">Lançar gasto ou adiantamento</p>
                                  <button className="p-1 rounded-lg text-ink-400 hover:bg-ink-100" onClick={() => setNewExpenseEmpId(null)} aria-label="Fechar"><X size={16} /></button>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <input className="input text-sm sm:col-span-2" placeholder="Descrição *" value={expForm.description} onChange={e => setExpForm(p => ({ ...p, description: e.target.value }))} />
                                  <input className="input text-sm" type="number" inputMode="decimal" placeholder="Valor R$ *" value={expForm.amount} onChange={e => setExpForm(p => ({ ...p, amount: e.target.value }))} />
                                  <select className="input text-sm" value={expForm.category} onChange={e => setExpForm(p => ({ ...p, category: e.target.value }))}>
                                    <option>Reembolso</option><option>Ajuda de Custo</option><option>Vale Transporte</option>
                                    <option value="Adiantamento">Adiantamento (desconta do pagamento)</option>
                                    <option>Alimentação</option><option>Material</option><option>Outro</option>
                                  </select>
                                  <input className="input text-sm sm:col-span-2" placeholder="Observação (opcional)" value={expForm.notes} onChange={e => setExpForm(p => ({ ...p, notes: e.target.value }))} />
                                </div>
                                <div className="flex gap-2">
                                  <button className="btn-primary text-sm flex-1 sm:flex-none" onClick={() => addExpense.mutate({ empId: row.employee!.id, clientId: row.client?.id })} disabled={addExpense.isPending || !expForm.description || !expForm.amount}>Salvar</button>
                                  <button className="btn-ghost text-sm" onClick={() => setNewExpenseEmpId(null)}>Cancelar</button>
                                </div>
                              </div>
                            )}

                            <details>
                              <summary className="text-xs font-semibold text-primary-700 cursor-pointer hover:underline select-none">
                                {row.visits.length > 0 ? `${row.visits.length} registro${row.visits.length > 1 ? 's' : ''} de ponto` : 'Registros'}
                                {gastosDaLinha(row.linkId).length > 0 ? ` · ${gastosDaLinha(row.linkId).length} gasto${gastosDaLinha(row.linkId).length > 1 ? 's' : ''}` : ''}
                                {row.cycleStart && row.cycleEnd && !isConsultoria ? ` · ciclo ${formatDate(row.cycleStart)} – ${formatDate(row.cycleEnd)}` : ''}
                              </summary>
                              {row.visits.length > 0 && (
                                <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-1">
                                  {row.visits.slice(0, 31).map((v, i) => {
                                    const trabalhada = !!v.check_in && !(v as { is_unavailable?: boolean }).is_unavailable && !(v as { is_holiday?: boolean }).is_holiday
                                    return (
                                      <div key={i} className="text-xs bg-ink-50 rounded-lg px-2 py-1 flex items-center justify-between gap-1">
                                        <span className="text-ink-600">{formatDate(v.visit_date)}</span>
                                        <span className="text-ink-400">{v.check_in?.slice(0, 5)} – {v.check_out?.slice(0, 5) || '?'}</span>
                                        {row.reportRequired && trabalhada && (
                                          (v as { report_url?: string }).report_url
                                            ? <FileCheck2 size={13} className="text-green-600" aria-label="Relatório anexado" />
                                            : <FileX2 size={13} className="text-red-500" aria-label="Relatório pendente" />
                                        )}
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                              {isConsultoria && row.actualVisits > 0 && (row.visits as { observations?: string }[]).some(v => v.observations) && (
                                <p className="mt-2 text-xs text-amber-600">Há observações nos registros</p>
                              )}
                              <div className="mt-3 space-y-1">
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-semibold text-ink-500">Gastos / ajuda de custo</span>
                                  <button className="btn-secondary text-xs py-1" onClick={() => setNewExpenseEmpId(newExpenseEmpId === row.linkId ? null : row.linkId)}>
                                    <Plus size={12} /> Novo gasto
                                  </button>
                                </div>
                                {row.cost_assistance > 0 && (
                                  <div className="flex items-center justify-between text-xs bg-ink-50 rounded-lg px-2 py-1.5">
                                    <span className="text-ink-600">Ajuda de custo (contrato)</span>
                                    <span className="font-medium text-ink-800 tnum">{formatCurrency(row.cost_assistance)}</span>
                                  </div>
                                )}
                                {gastosDaLinha(row.linkId).map(e => {
                                  const exp = e as { id: string; description: string; category?: string; amount: number; status?: string; naAjuda?: boolean }
                                  const pendente = exp.status === 'pendente'
                                  const negado = exp.status === 'negado'
                                  const adiant = exp.category === 'Adiantamento'
                                  return (
                                    <div key={exp.id} className={`flex items-center justify-between gap-2 text-xs rounded-lg px-2 py-1.5 bg-ink-50 ${negado ? 'opacity-60' : ''}`}>
                                      <span className={`min-w-0 ${negado ? 'text-ink-500 line-through' : 'text-ink-700'}`}>
                                        {exp.description} <span className="text-ink-400">({adiant ? 'adiantamento — desconta' : exp.category})</span>
                                        {/* Sem isso, pendente e aprovado ficavam iguais na tela
                                            e só o aprovado entra no pagamento. */}
                                        {pendente && <span className="ml-1 text-amber-700 font-semibold">— aguardando análise</span>}
                                        {negado && <span className="ml-1 text-ink-500">— negado</span>}
                                        {exp.naAjuda && <span className="ml-1 text-primary-700">— pago na Ajuda de custo (não soma aqui)</span>}
                                      </span>
                                      <span className="flex items-center gap-1.5 shrink-0">
                                        <span className={`font-medium tnum ${negado ? 'text-ink-400' : adiant ? 'text-red-600' : 'text-ink-800'}`}>{adiant ? '−' : ''}{formatCurrency(Number(exp.amount))}</span>
                                        {confirmDelExpense === exp.id ? (
                                          <>
                                            <button onClick={() => { deleteExpense.mutate(exp.id); setConfirmDelExpense(null) }}
                                              className="text-[10px] bg-red-600 text-white px-1.5 py-0.5 rounded font-medium hover:bg-red-700">Apagar</button>
                                            <button onClick={() => setConfirmDelExpense(null)}
                                              className="text-[10px] text-ink-400 hover:text-ink-600">não</button>
                                          </>
                                        ) : (
                                          <button onClick={() => setConfirmDelExpense(exp.id)}
                                            title="Apagar este lançamento"
                                            className="text-red-400 hover:text-red-600 p-1 rounded hover:bg-red-50">
                                            <Trash2 size={12} />
                                          </button>
                                        )}
                                      </span>
                                    </div>
                                  )
                                })}
                              </div>
                            </details>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}

              {/* Mais ações de uma linha — janela que sobe de baixo no celular */}
              {(() => {
                const l = linhas.find(x => x.row.linkId === acoesDe)
                if (!l) return null
                const { row, et } = l
                const porTrab = porTrabalho(row)
                const fechar = () => setAcoesDe(null)
                const Item = ({ onClick, children, perigo }: { onClick: () => void; children: React.ReactNode; perigo?: boolean }) => (
                  <button onClick={() => { fechar(); onClick() }}
                    className={`w-full flex items-center gap-3 px-3 py-3 rounded-xl text-left text-sm font-medium active:scale-[0.99] transition-all ${perigo ? 'text-red-600 hover:bg-red-50' : 'text-ink-800 hover:bg-ink-50'}`}>
                    {children}
                  </button>
                )
                return (
                  <div className="modal-overlay" onClick={fechar}>
                    <div className="modal-box max-w-sm space-y-1" onClick={e => e.stopPropagation()}>
                      <div className="px-3 pb-2">
                        <p className="font-display font-bold text-ink-900">{row.employee?.full_name}</p>
                        <p className="text-xs text-ink-400">{row.client?.name}</p>
                      </div>
                      {et.proximo && (
                        <Item onClick={() => navigate(`/pagamentos/${et.proximo!.id}/editar`)}><Pencil size={16} className="text-ink-400" />Editar lançamento pendente</Item>
                      )}
                      {!porTrab && et.etapa === 'lancar' && (
                        <Item onClick={() => generateRealPayment.mutate(row)}><RefreshCw size={16} className="text-ink-400" />Fechar direto pelo realizado</Item>
                      )}
                      {et.etapa === 'conferir' && et.proximo && (
                        <Item onClick={async () => {
                          const p = et.proximo!
                          if (await confirmar({
                            titulo: 'Pagar a previsão sem conferir?',
                            texto: `${formatCurrency(Number(p.amount) || 0)} — faltas e dias registrados depois NÃO entram. O normal é "Conferir e fechar".`,
                            confirmar: 'Marcar previsão como paga',
                          })) markPaid.mutate(p.id)
                        }}><Check size={16} className="text-ink-400" />Marcar a previsão como paga</Item>
                      )}
                      <Item onClick={() => { setNewExpenseEmpId(row.linkId); setExpForm({ description: '', amount: '', category: 'Reembolso', notes: '' }) }}>
                        <Plus size={16} className="text-ink-400" />Lançar gasto ou adiantamento
                      </Item>
                      {!porTrab && (
                        <Item onClick={() => togglePayFull.mutate({ linkId: row.linkId, value: !row.payFullSalary })}>
                          <Wallet size={16} className="text-ink-400" />{row.payFullSalary ? 'Voltar a descontar faltas' : 'Pagar salário inteiro (sem descontar faltas)'}
                        </Item>
                      )}
                      <Item onClick={() => navigate(`/colaboradores/${row.employee?.id}`, { state: { tab: 'vinculos' } })}>
                        <ExternalLink size={16} className="text-ink-400" />Abrir ficha do colaborador
                      </Item>
                      {et.proximo && (
                        <Item perigo onClick={async () => {
                          const p = et.proximo!
                          if (await confirmar({
                            titulo: 'Cancelar este lançamento?',
                            texto: `${p.description || ''}\n${formatCurrency(Number(p.amount) || 0)} — a linha volta para a etapa anterior e dá para lançar de novo.`,
                            confirmar: 'Cancelar lançamento', cancelar: 'Voltar', perigo: true,
                          })) cancelPayment.mutate(p.id)
                        }}><X size={16} />Cancelar lançamento pendente</Item>
                      )}
                      <button onClick={fechar} className="btn-secondary w-full mt-2">Fechar</button>
                    </div>
                  </div>
                )
              })()}

              {/* Unlinked manual payments */}
              {unlinkedPayments.length > 0 && (
                <div className="card overflow-hidden">
                  <div className="px-4 py-3 bg-gray-50 border-b">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        
                        <span className="font-semibold text-gray-700">Outros Lançamentos</span>
                        <span className="badge bg-gray-200 text-gray-600 text-xs">{unlinkedPayments.length}</span>
                      </div>
                      <p className="font-bold text-gray-700">{formatCurrency(unlinkedPayments.reduce((s, p) => s + (p.amount || 0), 0))}</p>
                    </div>
                    <p className="text-xs text-gray-400 mt-1">Lançamentos manuais sem vínculo ativo.</p>
                  </div>
                  <PaymentTable list={unlinkedPayments} />
                </div>
              )}
            </>
          }
        </div>
      )}

      {/* ── PAGOS TAB ── */}
      {/* ── AJUDA DE CUSTO (semanal/mensal, controle próprio) e COMPROVANTES ── */}
      {tab === 'reembolsos' && <Reembolsos mes={filterMonth} />}
      {tab === 'ajuda' && <AjudaDeCusto mes={filterMonth} />}
      {tab === 'comprovantes' && <Comprovantes mes={filterMonth} />}

      {tab === 'pagos' && (
        <div className="space-y-4">
          {(() => {
            const paidList = (payments ?? []).filter(p => p.status === 'Pago')
            const totalReal = paidList.reduce((s, p) => s + (p.amount || 0), 0)
            if (!paidList.length) return (
              <div className="card p-8 text-center text-gray-400">
                Nenhum pagamento confirmado neste mês.<br />
                <span className="text-xs mt-1 block">Marque como <strong>Pago</strong> na aba Folha do Mês.</span>
              </div>
            )
            return (
              <div className="space-y-3">
                <div className="card p-4 bg-green-50 border-green-200 flex justify-between items-center">
                  <span className="text-sm font-medium text-green-800">Total Real Pago</span>
                  <span className="text-xl font-bold text-green-800">{formatCurrency(totalReal)}</span>
                </div>
                {/* Celular: cards — a tabela cortava o valor na lateral */}
                <div className="md:hidden space-y-2">
                  {paidList.map(p => {
                    const emp = (p as { employee?: { full_name: string } }).employee
                    return (
                      <div key={p.id} className="card p-3 cursor-pointer active:scale-[0.99] transition-transform"
                        onClick={() => navigate(`/pagamentos/${p.id}`)}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-semibold text-ink-900 truncate">{emp?.full_name || '—'}</p>
                            <p className="text-xs text-ink-500 truncate">{p.description}</p>
                            <p className="text-xs text-ink-400 mt-0.5">Vence {formatDate(p.due_date)}</p>
                          </div>
                          <span className="font-bold text-green-700 whitespace-nowrap">{formatCurrency(p.amount || 0)}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Computador: tabela */}
                <div className="hidden md:block card overflow-hidden">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 border-b">
                      <tr>
                        <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Colaborador</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Descrição</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Vencimento</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500 font-medium">Valor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {paidList.map(p => {
                        const emp = (p as { employee?: { full_name: string } }).employee
                        return (
                          <tr key={p.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => navigate(`/pagamentos/${p.id}`)}>
                            <td className="px-3 py-2 font-medium">{emp?.full_name || '—'}</td>
                            <td className="px-3 py-2 text-gray-600 max-w-xs truncate">{p.description}</td>
                            <td className="px-3 py-2 text-gray-500">{formatDate(p.due_date)}</td>
                            <td className="px-3 py-2 text-right font-semibold text-green-700">{formatCurrency(p.amount || 0)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot className="bg-gray-50 border-t">
                      <tr>
                        <td colSpan={3} className="px-3 py-2 text-xs font-semibold text-gray-600">Total</td>
                        <td className="px-3 py-2 text-right font-bold text-green-800">{formatCurrency(totalReal)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )
          })()}
        </div>
      )}


      {/* ── Modal: definir valor do vínculo ── */}
      {editAmountLink && (
        <div className="modal-overlay">
          <div className="modal-box max-w-sm space-y-4">
            <h3 className="font-bold text-lg">Definir valor mensal</h3>
            <p className="text-sm text-gray-600">{editAmountLink.name}</p>
            <div>
              <label className="label">Valor mensal (R$) *</label>
              <input
                className="input"
                type="number"
                min={0}
                step="0.01"
                placeholder="Ex: 600,00"
                value={editAmountVal}
                onChange={e => setEditAmountVal(e.target.value)}
                autoFocus
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                className="btn-primary flex-1"
                disabled={!editAmountVal || updateLinkAmount.isPending}
                onClick={() => updateLinkAmount.mutate({ linkId: editAmountLink.linkId, amount: Number(editAmountVal) })}
              >
                {updateLinkAmount.isPending ? 'Salvando...' : 'Salvar'}
              </button>
              <button className="btn-ghost px-4" onClick={() => setEditAmountLink(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Visitas que passaram das horas combinadas: o RH decide se paga a hora extra.
// Valor sugerido = valor da unidade ÷ horas combinadas × horas a mais (editável).
function HorasAcimaBox({ visitas, salvando, onDecidir }: {
  visitas: { id: string; visit_date: string; excesso_min?: number | null; excesso_sugerido?: number | null }[]
  salvando: boolean
  onDecidir: (visitId: string, pagar: boolean, valor: number | null) => void
}) {
  const [valores, setValores] = useState<Record<string, string>>({})
  const fmtMin = (m: number) => { const h = Math.floor(m / 60), r = m % 60; return r ? `${h}h${String(r).padStart(2, '0')}` : `${h}h` }
  return (
    <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 space-y-2">
      <p className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
        <AlertTriangle size={13} className="text-amber-600" />
        {visitas.length === 1 ? '1 visita passou' : `${visitas.length} visitas passaram`} das horas combinadas
        <span className="font-normal text-amber-700">· a visita já está paga pelo valor inteiro; decida a hora extra</span>
      </p>
      {visitas.map(v => {
        const valor = valores[v.id] ?? (v.excesso_sugerido != null ? String(v.excesso_sugerido) : '')
        return (
          <div key={v.id} className="flex items-center gap-2 flex-wrap bg-white rounded-lg border border-amber-100 px-2.5 py-1.5">
            <span className="text-xs text-ink-800 tnum flex-1 min-w-[9rem]">
              {formatDate(v.visit_date)} · <strong>+{fmtMin(Number(v.excesso_min) || 0)}</strong> acima
            </span>
            <span className="text-xs text-ink-500">R$</span>
            <input className="input w-20 py-1 text-xs tnum" type="number" min={0} step="0.01" inputMode="decimal" value={valor}
              onChange={e => setValores(p => ({ ...p, [v.id]: e.target.value }))} aria-label="Valor da hora extra" />
            <button className="btn-primary text-xs py-1 px-2.5" disabled={salvando}
              onClick={() => onDecidir(v.id, true, Number(valor) || null)}>Pagar</button>
            <button className="btn-secondary text-xs py-1 px-2.5" disabled={salvando}
              onClick={() => onDecidir(v.id, false, null)}>Não pagar</button>
          </div>
        )
      })}
    </div>
  )
}
