// A conta do mês de Pagamentos, tirada de dentro de PaymentList.tsx SEM MUDAR
// NADA (pedido do Gabriel, 11/12/2026: "Pode mover") para a tela e o relatório
// da semana usarem a mesma. Mexeu aqui, mexeu nas duas. Ver .ia/memoria/
// timein-regras-pagamento.md antes de alterar qualquer conta.
import { supabase, fetchAll } from './supabase'
import { parcelasDoVinculo, parcelaDoMes, proximaParcela } from './contrato'
import { formatDate, formatCurrency, hojeISO, tipoDoVinculo, pagaPorDiaria, ehTemporario, salarioConsultoria } from './utils'
import { vinculoAtivo } from './vinculo'
import { jornadaDoVinculo, desvioDoDia, TOLERANCIA_MIN } from './jornada'
import type { VinculoJornada } from './jornada'
import { format, startOfMonth, endOfMonth, getDaysInMonth, addDays, addMonths, parseISO } from 'date-fns'

export type WorkerGroup = 'consultoria' | 'fixo_plantao'

// Etapas do pagamento de um vínculo (ver Etapas em PaymentList.tsx)
export type Etapa = 'lancar' | 'conferir' | 'pagar' | 'pago'

/** Quem recebe no mês mas ainda depende do RH (aparece no dia, sem botão de pagar) */
export type AguardandoRH = { linkId: string; employee_id: string; nome: string; client_id: string | null; due_date: string; valor: number; motivo: string; paymentId?: string
  partes?: { salario: number; ajuda: number; reembolso: number; adiantamento: number }   // ainda não lançado: a conta aberta, para a planilha
}

// O sistema começou a ser operado em 01/10/2026 (pedido de 14/10/2026): dia
// ANTES disso nunca é falta nem "dia sem registro" — ninguém preenchia ponto.
// De outubro em diante desconta normalmente.
const INICIO_FOLHA_PONTO = '2026-10-01'
const desdeOPonto = (ds: string) => (ds < INICIO_FOLHA_PONTO ? INICIO_FOLHA_PONTO : ds)

// Freela acabou (migração 058): Consultoria ou Fixo (mensal ou por diária)
function workerGroup(l: { service_type?: string | null; coverage_type?: string | null }): WorkerGroup {
  return tipoDoVinculo(l) === 'Consultoria' ? 'consultoria' : 'fixo_plantao'
}

// Freela: dias previstos de trabalho no mês, dentro do período [start, end] do lançamento,
// respeitando a escala (12x36 pela data âncora; 5x2/6x1 pelos dias de folga)
function freelaExpectedDays(
  month: string,
  start: string | null,
  end: string | null,
  schedType: string | null,
  daysOff: number[] | null,
  anchor: string | null,
): number {
  const [yr, mo] = month.split('-').map(Number)
  const dim = getDaysInMonth(new Date(yr, mo - 1))
  const mStart = `${month}-01`
  const mEnd = `${month}-${String(dim).padStart(2, '0')}`
  const from = start && start > mStart ? start : mStart
  const to = end && end < mEnd ? end : mEnd
  if (from > to) return 0
  let count = 0
  const d = new Date(from + 'T12:00:00')
  const dEnd = new Date(to + 'T12:00:00')
  while (d <= dEnd) {
    let works = true
    if (schedType === '12x36' && anchor) {
      const diff = Math.round((d.getTime() - new Date(anchor + 'T12:00:00').getTime()) / 86400000)
      works = diff >= 0 && diff % 2 === 0
    } else if (daysOff && daysOff.length > 0) {
      works = !daysOff.includes(d.getDay())
    }
    if (works) count++
    d.setDate(d.getDate() + 1)
  }
  return count
}

/** Dia de folga pela escala (5x2/6x1 com as folgas marcadas; 12x36 a partir do 1º plantão) */
function folgaDaEscala(dia: string, schedType: string | null, daysOff: number[] | null, anchor: string | null): boolean {
  const d = new Date(dia + 'T12:00:00')
  if (schedType === '12x36' && anchor) {
    const diff = Math.round((d.getTime() - new Date(anchor + 'T12:00:00').getTime()) / 86400000)
    return ((diff % 2) + 2) % 2 === 1
  }
  return !!daysOff?.length && daysOff.includes(d.getDay())
}

// Dias de trabalho esperados no mês, pela escala do vínculo.
// ATENÇÃO: recebe work_schedule_TYPE (5x2/6x1/12x36/Plantão), que é o campo
// que o cadastro preenche. Antes recebia work_schedule (texto livre), que só
// existe em contratos e nunca é gravado no vínculo — vinha sempre nulo e todo
// mundo caía no fallback de 22 dias, inflando o valor-dia de quem faz 6x1.
function expectedDays(schedule: string | null, month: string): number {
  const [yr, mo] = month.split('-').map(Number)
  const totalDays = getDaysInMonth(new Date(yr, mo - 1))
  if (!schedule) return 22
  if (schedule.includes('6x1') || schedule === 'cliente') return Math.floor(totalDays * 6 / 7)
  if (schedule.includes('5x2')) return Math.floor(totalDays * 5 / 7)
  if (schedule.includes('12x36')) return Math.floor(totalDays * 1 / 3)
  if (schedule.toLowerCase().includes('plant')) return Math.floor(totalDays * 1 / 3)
  return 22
}

const limites = (filterMonth: string) => ({
  monthStart: format(startOfMonth(new Date(filterMonth + '-15')), 'yyyy-MM-dd'),
  monthEnd: format(endOfMonth(new Date(filterMonth + '-15')), 'yyyy-MM-dd'),
})

/** Lançamentos do mês: por mês de referência (ou vencimento, se não tem referência) */
export async function carregarPagamentosDoMes(filterMonth: string) {
  const { monthStart, monthEnd } = limites(filterMonth)
    let q = supabase.from('payments').select('*, employee:employees(id,full_name,status)').order('due_date')
    // Try reference_month first, include records where it matches OR where due_date is in range and reference_month is null
    q = q.or(`reference_month.eq.${filterMonth},and(reference_month.is.null,due_date.gte.${monthStart},due_date.lte.${monthEnd})`)
    const { data, error } = await q
    if (error) throw error
    return data || []
}

/** Gastos e adiantamentos do mês (reembolso que foi para a Ajuda de custo vem marcado naAjuda) */
export async function carregarGastosDoMes(filterMonth: string) {
    const { data, error } = await supabase
      .from('employee_expenses')
      .select('*, employee:employees(id,full_name)')
      .eq('reference_month', filterMonth)
      .order('created_at', { ascending: false })
    if (error) throw error
    // Reembolso aprovado depois da 090 vai para a Ajuda de custo e é pago lá:
    // marca para NÃO somar no salário (senão sairia em dobro)
    const ids = (data || []).map(e => e.id)
    const naAjuda = new Set<string>()
    if (ids.length) {
      const { data: aj, error: eAj } = await supabase.from('ajudas_custo').select('expense_id').in('expense_id', ids)
      if (!eAj) for (const a of aj || []) if (a.expense_id) naAjuda.add(a.expense_id as string)
    }
    return (data || []).map(e => ({ ...e, naAjuda: naAjuda.has(e.id) }))
}

/** Folha do mês: vínculos ativos + desligados com visitas pendentes, já com a conta de cada um */
export async function carregarFolhaDoMes(filterMonth: string) {
  const { monthStart, monthEnd } = limites(filterMonth)
    // 1) Vínculos ativos
    const { data: rawLinks, error } = await supabase
      .from('employee_client_links')
      .select(`
        *,
        employee:employees!inner(id, full_name, status),
        client:clients(id, name),
        payment_dates:employee_payment_dates(day_of_month, amount)
      `)
    if (error) throw error
    // Vínculo encerrado ANTES do mês que está sendo pago não entra na folha.
    // Encerrado no meio do mês continua (tem dias a pagar). O histórico do
    // vínculo é preservado — desligar encerra, não apaga.
    // Fixo/plantão paga por CICLO (dia 5, 8, 20…): quem encerra no meio do
    // ciclo tem dias que caem na folha do mês seguinte. Antes esse vínculo
    // saía da folha e os últimos dias nunca eram pagos. Agora fica até o
    // ciclo que contém o último dia (quem não tem dia no ciclo é tirado abaixo).
    const fimMin = format(addDays(new Date(monthStart + 'T12:00:00'), -31), 'yyyy-MM-dd')
    const ehFixo = (l: { service_type?: string; coverage_type?: string; pay_mode?: string }) => (tipoDoVinculo(l) === 'Fixo' && !pagaPorDiaria(l)) || salarioConsultoria(l)
    const activeLinks = (rawLinks || []).filter(l => {
      if ((l as { employee?: { status?: string } }).employee?.status !== 'Ativo') return false
      const fim = (l as { contract_end_date?: string }).contract_end_date
      const dataNoMes = ((l as { parcelas?: { data?: string }[] | null }).parcelas || []).some(p => p?.data?.slice(0, 7) === filterMonth)
      return !fim || fim >= monthStart || (ehFixo(l) && fim >= fimMin) || dataNoMes
    })

    // Registros de ponto do período do encerramento (o ciclo pode começar no
    // mês anterior): é com eles que se confere se a folha ponto está completa
    const encerrandoFixo = activeLinks.filter(l => {
      const fim = (l as { contract_end_date?: string }).contract_end_date
      const comDatas = !!((l as { parcelas?: unknown[] | null }).parcelas || []).length || !!(l as { paga_ao_concluir?: boolean }).paga_ao_concluir
      return ehFixo(l) && ((!!fim && fim >= fimMin) || comDatas)
    })
    const visitasRescisao = encerrandoFixo.length
      ? await fetchAll<{ employee_id: string; client_id: string; visit_date: string; check_out?: string; is_unavailable?: boolean; is_holiday?: boolean; atestado_url?: string }>(
          () => supabase.from('nutritionist_visits')
            .select('employee_id, client_id, visit_date, check_out, is_unavailable, is_holiday, atestado_url')
            .in('employee_id', [...new Set(encerrandoFixo.map(l => (l as { employee?: { id: string } }).employee?.id).filter(Boolean) as string[])])
            .gte('visit_date', encerrandoFixo.reduce((m, l) => {
              // Contrato com datas combinadas: as faltas contam desde o início dele
              const comDatas = !!((l as { parcelas?: unknown[] | null }).parcelas || []).length || !!(l as { paga_ao_concluir?: boolean }).paga_ao_concluir
              const ini = comDatas ? (l as { start_date?: string }).start_date : null
              return ini && ini < m ? ini : m
            }, fimMin))
            .lte('visit_date', monthEnd))
      : []

    // 2) Visitas do mês de colaboradores desligados (sem vínculo ativo)
    const activeEmpIds = new Set(activeLinks.map(l => (l as { employee?: { id: string } }).employee?.id).filter(Boolean))
    // Paginado: o Supabase corta em 1000 linhas SEM avisar. Um mês de visitas
    // passa disso conforme a operação cresce, e a folha calcularia pagamento
    // com parte das visitas faltando, sem erro nenhum na tela.
    const colsVisitas = 'id, employee_id, client_id, visit_date, check_in, check_out, break_start, break_end, visit_rate, is_unavailable, is_extra, extra_approval, extra_amount, observations, report_url, is_holiday, atestado_url, unavailability_reason, unit_name'
    type VisitaMes = {
      id: string; employee_id: string; client_id: string; visit_date: string
      check_in?: string; check_out?: string; break_start?: string; break_end?: string
      visit_rate?: number; is_unavailable?: boolean; is_extra?: boolean
      extra_approval?: string; extra_amount?: number; observations?: string
      report_url?: string; is_holiday?: boolean
      atestado_url?: string; unavailability_reason?: string; unit_name?: string
      excesso_min?: number | null; excesso_sugerido?: number | null; excesso_status?: string | null; excesso_valor?: number | null
    }
    // Colunas montadas em texto: o Supabase perde o tipo, então ele é dado aqui
    type PaginaVisitas = { range: (from: number, to: number) => PromiseLike<{ data: VisitaMes[] | null; error: { message: string } | null }> }
    const buscarVisitas = (cols: string) => fetchAll<VisitaMes>(() => supabase
      .from('nutritionist_visits')
      .select(cols)
      .gte('visit_date', monthStart)
      .lte('visit_date', monthEnd) as unknown as PaginaVisitas)
    // Horas acima do combinado (migração 062). Sem a migração, segue sem elas.
    const monthVisits = await buscarVisitas(colsVisitas + ', excesso_min, excesso_sugerido, excesso_status, excesso_valor')
      .catch(e => { if (/excesso/i.test((e as Error).message)) return buscarVisitas(colsVisitas); throw e })

    // Dias combinados na agenda. Para FREELA avulso é daqui que sai a previsão:
    // ele não tem escala, os dias são marcados um a um. Sem isso a estimativa
    // contava TODOS os dias do período como se ele trabalhasse todo dia.
    const monthAgenda = await fetchAll<{ employee_id: string; client_id: string; planned_date: string }>(
      () => supabase
        .from('nutritionist_agenda')
        .select('employee_id, client_id, planned_date')
        .gte('planned_date', monthStart)
        .lte('planned_date', monthEnd))

    // Só acesso (098): o vínculo entra na folha só se ela registrou algo no mês
    // neste cliente — sem registro não tem o que pagar (e não vira linha R$ 0)
    const comRegistro = new Set((monthVisits || []).map(v => `${v.employee_id}|${v.client_id}`))
    for (let i = activeLinks.length - 1; i >= 0; i--) {
      const l = activeLinks[i] as { so_acesso?: boolean | null; employee?: { id: string }; client?: { id: string } }
      if (l.so_acesso && !comRegistro.has(`${l.employee?.id}|${l.client?.id}`)) activeLinks.splice(i, 1)
    }

    // Desligados com visitas neste mês que ainda não foram pagos
    const dismissedVisits = (monthVisits || []).filter(v => !activeEmpIds.has(v.employee_id))
    const dismissedEmpIds = [...new Set(dismissedVisits.map(v => v.employee_id))]

    // Busca nomes dos desligados e checa se já tem pagamento no mês
    let dismissedRows: typeof activeLinks = []
    if (dismissedEmpIds.length) {
      const { data: dismissedEmps } = await supabase
        .from('employees')
        .select('id, full_name, status')
        .in('id', dismissedEmpIds)
      const { data: paidCheck } = await supabase
        .from('payments')
        .select('employee_id')
        .in('employee_id', dismissedEmpIds)
        .eq('status', 'Pago')
        .or(`reference_month.eq.${filterMonth},and(reference_month.is.null,due_date.gte.${monthStart},due_date.lte.${monthEnd})`)

      const paidIds = new Set((paidCheck || []).map(p => p.employee_id))
      const unpaidDismissed = (dismissedEmps || []).filter(e => !paidIds.has(e.id))

      // Agrupa visitas por employee+client
      const groups = new Map<string, { employee_id: string; client_id: string }>()
      for (const v of dismissedVisits) {
        const key = `${v.employee_id}|${v.client_id}`
        if (!groups.has(key) && unpaidDismissed.some(e => e.id === v.employee_id)) {
          groups.set(key, { employee_id: v.employee_id, client_id: v.client_id })
        }
      }

      // Busca nomes dos clientes
      const clientIds = [...new Set([...groups.values()].map(g => g.client_id))]
      const { data: clientNames } = clientIds.length
        ? await supabase.from('clients').select('id, name').in('id', clientIds)
        : { data: [] }

      for (const [, g] of groups) {
        const emp = unpaidDismissed.find(e => e.id === g.employee_id)
        const client = (clientNames || []).find(c => c.id === g.client_id)
        if (emp) {
          dismissedRows.push({
            id: `dismissed-${g.employee_id}-${g.client_id}`,
            service_type: 'Consultoria',
            monthly_amount: null,
            work_schedule: null,
            expected_days_month: null,
            cost_assistance: 0,
            employee: { id: emp.id, full_name: emp.full_name + ' (inativo)', status: emp.status },
            client: client ? { id: client.id, name: client.name } : null,
            payment_dates: [],
          } as never)
        }
      }
    }

    // Fixo de consultoria (consultoria com salário): UM salário por pessoa,
    // para todos os clientes dela. No cadastro cada cliente é um vínculo (o
    // portal precisa disso), mas na folha eles viram UMA linha: o vínculo com
    // o maior salário é o principal e os outros entram como clientes dele.
    // Antes eram N linhas, cada uma com o próprio salário — preencher em
    // todas pagaria N vezes. O salário da linha é a soma do que estiver
    // preenchido (num vínculo só ou dividido entre clientes, dá o mesmo).
    const clientesDaLinha = new Map<string, string[]>()
    const gruposSalario = new Map<string, typeof activeLinks>()
    for (const l of activeLinks) {
      if (!salarioConsultoria(l)) continue
      const eid = (l as { employee?: { id: string } }).employee?.id
      if (!eid) continue
      gruposSalario.set(eid, [...(gruposSalario.get(eid) || []), l])
    }
    const agrupados: typeof activeLinks = []
    for (const l of activeLinks) {
      const eid = (l as { employee?: { id: string } }).employee?.id
      const grupo = salarioConsultoria(l) && eid ? gruposSalario.get(eid) || [] : []
      if (grupo.length <= 1) { agrupados.push(l); continue }
      const principal = [...grupo].sort((a, b) =>
        (Number(b.monthly_amount) || 0) - (Number(a.monthly_amount) || 0)
        || String((a as { created_at?: string }).created_at || '').localeCompare(String((b as { created_at?: string }).created_at || '')))[0]
      if (l.id !== principal.id) continue
      const inicios = grupo.map(g => (g as { start_date?: string | null }).start_date || '')
      const fins = grupo.map(g => (g as { contract_end_date?: string | null }).contract_end_date || '')
      const cli = (principal as { client?: { id: string; name: string } }).client
      clientesDaLinha.set(principal.id, grupo.map(g => (g as { client?: { id: string } }).client?.id).filter(Boolean) as string[])
      agrupados.push({
        ...principal,
        monthly_amount: grupo.reduce((s, g) => s + (Number(g.monthly_amount) || 0), 0),
        // Dia de pagamento marcado em outro cliente do grupo vale para a linha
        // (antes, sem dia no principal, a folha caía no dia 5 — auditoria 17/10/2026)
        payment_dates: ((principal as { payment_dates?: unknown[] }).payment_dates || []).length
          ? (principal as { payment_dates?: unknown[] }).payment_dates
          : grupo.map(g => (g as { payment_dates?: unknown[] }).payment_dates || []).find(d => d.length) || [],
        start_date: inicios.some(d => !d) ? null : inicios.sort()[0],
        contract_end_date: fins.some(d => !d) ? null : fins.sort().pop(),
        client: cli ? { ...cli, name: `${cli.name} e mais ${grupo.length - 1} cliente${grupo.length > 2 ? 's' : ''}` } : cli,
      } as typeof principal)
    }

    const links = [...agrupados, ...dismissedRows]
    if (!links?.length) return []

    // Fetch actual visits for this month for all employees
    const empIds = [...new Set(links.map(l => (l as { employee?: { id: string } }).employee?.id).filter(Boolean))]
    const visits = monthVisits?.filter(v => empIds.includes(v.employee_id)) || []

    // Check which have real payments already — por mês de referência (o vencimento
    // pode cair no mês seguinte quando o dia de pagamento já passou)
    const { data: realPayments } = await supabase
      .from('payments')
      .select('*')
      .eq('type', 'Real')
      // Real cancelado não conta — senão não dá para gerar de novo
      .neq('status', 'Cancelado')
      .or(`reference_month.eq.${filterMonth},and(reference_month.is.null,due_date.gte.${monthStart},due_date.lte.${monthEnd})`)

    // Fallback: get vacancy financial data for employees with null monthly_amount
    const nullAmtEmpIds = links
      .filter(l => !l.monthly_amount)
      .map(l => (l as { employee?: { id: string } }).employee?.id)
      .filter(Boolean) as string[]

    // A chave inclui o CLIENTE. Antes era só por pessoa: quem tinha vaga no
    // cliente A e um vínculo sem salário no cliente B recebia, no B, o salário
    // da vaga do A. Era improvável enquanto vincular exigia vaga; virou
    // provável quando vincular direto ficou fácil.
    let vacancyFallback: Record<string, { salary_amount: number | null; vacancy_units: { visit_rate: string | number }[] | null }> = {}
    if (nullAmtEmpIds.length) {
      const { data: interests } = await supabase
        .from('vacancy_interests')
        .select('employee_id, vacancy:vacancies(client_id, salary_amount, vacancy_units, vacancy_type)')
        .in('employee_id', nullAmtEmpIds)
        .eq('status', 'Contratado')
      if (interests) {
        for (const i of interests) {
          const v = (i as { vacancy?: { client_id?: string; salary_amount?: number; vacancy_units?: { visit_rate: string | number }[]; vacancy_type?: string } }).vacancy
          if (v && i.employee_id && v.client_id) {
            // Só salário fixo de vaga antiga. O ramo de consultoria multiplicava
            // por `visits_per_month`, um campo que nunca foi gravado: dava
            // sempre 0 e fingia ser um cálculo. Consultoria se paga pelas
            // visitas registradas, não por estimativa de vaga.
            const amt: number | null = v.salary_amount || null
            vacancyFallback[`${i.employee_id}|${v.client_id}`] = { salary_amount: amt, vacancy_units: v.vacancy_units ?? null }
          }
        }
      }
    }

    const hojeFolha = hojeISO()
    const progConsultoria = new Map<string, { mes: number; ateHoje: number; realizadas: number }>()
    // Conta com TODOS os vínculos com salário dela (a folha mostra uma linha só)
    for (const l of activeLinks) {
      if (!salarioConsultoria(l)) continue
      const empId = (l as { employee?: { id: string } }).employee?.id
      if (!empId || progConsultoria.has(empId)) continue
      const clientesDela = new Set(activeLinks
        .filter(o => salarioConsultoria(o) && (o as { employee?: { id: string } }).employee?.id === empId)
        .map(o => (o as { client?: { id: string } }).client?.id))
      const doMes = (monthAgenda || []).filter(a => a.employee_id === empId && clientesDela.has(a.client_id))
      progConsultoria.set(empId, {
        mes: doMes.length,
        ateHoje: doMes.filter(a => a.planned_date <= hojeFolha).length,
        realizadas: (visits || []).filter(v => v.employee_id === empId && clientesDela.has(v.client_id)
          && v.check_out && !v.is_unavailable).length,
      })
    }

    return (links || []).map(l => {
      const emp = (l as { employee?: { id: string; full_name: string } }).employee
      const client = (l as { client?: { id: string; name: string } }).client
      // Consultoria com SALÁRIO FIXO é paga como fixo (salário do mês); o que
      // ela faz são consultorias, acompanhadas como programadas × realizadas
      const salarioConsult = salarioConsultoria(l)
      const isConsultoria = l.service_type === 'Consultoria' && !salarioConsult
      // "isFreela" = pago por DIÁRIA (dias trabalhados × diária): o Fixo por diária
      // de agora e o antigo freela de cobertura. freelaConsultoria = antigo freela
      // de auditoria ainda não convertido pela migração 058 (paga por visita).
      const freelaConsultoria = l.service_type === 'Volante' && (l as { coverage_type?: string }).coverage_type === 'Consultoria'
      const isFreela = pagaPorDiaria(l) || freelaConsultoria
      const dailyRate = Number((l as { daily_rate?: number }).daily_rate) || 0

      // A visita não guarda o vínculo que a originou — casa por colaborador +
      // cliente. Com DOIS vínculos no mesmo cliente (ex: consultoria fixa +
      // freela de cobertura), os dois enxergavam as MESMAS visitas e cada um
      // gerava pagamento: a pessoa recebia duas vezes pelo mesmo dia.
      // Regra de desempate: o freela é dono das visitas dentro do período dele
      // (start_date → contract_end_date); o vínculo fixo fica com o resto.
      const irmaos = (links || []).filter(o =>
        (o as { employee?: { id: string } }).employee?.id === emp?.id &&
        (o as { client?: { id: string } }).client?.id === client?.id)
      const janela = (o: typeof l) => ({
        id: o.id,
        de: (o as { start_date?: string }).start_date || '',
        ate: (o as { contract_end_date?: string }).contract_end_date || '9999-12-31',
      })
      const freelasIrmaos = irmaos.filter(o => ehTemporario(o)).map(janela)
      const dentroDaJanela = (d: string, j: { de: string; ate: string }) => (!j.de || d >= j.de) && d <= j.ate
      // Dono único de cada dia. Numa RENOVAÇÃO o fim de um freela e o início
      // do outro caem no mesmo dia (13/09 → 13/09): as duas janelas continham
      // aquela visita e os dois vínculos a pagavam. Agora o dia é do freela
      // mais recente que o contém.
      const donoFreela = (d: string) => freelasIrmaos
        .filter(j => dentroDaJanela(d, j))
        .sort((a, b) => b.de.localeCompare(a.de))[0]?.id

      // Fixo de consultoria agrupado: a linha tem as visitas de todos os clientes dela
      const clientesLinha = clientesDaLinha.get(l.id) || [client?.id]
      const empVisits = (visits?.filter(v => v.employee_id === emp?.id && clientesLinha.includes(v.client_id)) ?? [])
        .filter(v => {
          if (irmaos.length <= 1) return true
          const dono = donoFreela(v.visit_date)
          // Freela só fica com os dias em que ele é o dono
          if (ehTemporario(l)) return dono === l.id
          // Vínculo fixo abre mão do que pertence a algum freela
          return !dono
        })

      const visitHours = (v: { check_in?: string | null; check_out?: string | null; break_start?: string | null; break_end?: string | null }) => {
        if (!v.check_in || !v.check_out) return 0
        const [hi, mi] = v.check_in.slice(0,5).split(':').map(Number)
        const [ho, mo] = v.check_out.slice(0,5).split(':').map(Number)
        let min = ho * 60 + mo - hi * 60 - mi
        if (min < 0) min += 24 * 60
        if (v.break_start && v.break_end) {
          const [b1h, b1m] = v.break_start.slice(0,5).split(':').map(Number)
          const [b2h, b2m] = v.break_end.slice(0,5).split(':').map(Number)
          min -= Math.max(0, b2h * 60 + b2m - b1h * 60 - b1m)
        }
        return Math.max(0, min) / 60
      }

      // Dia EXTRA não conta como dia da escala: ele já é pago à parte (quando
      // aprovado). Contando aqui também, um extra "cobria" uma falta e ainda era
      // pago — e um extra NEGADO apagava uma falta de graça.
      const actualDays = !isConsultoria && !freelaConsultoria
        ? empVisits.filter(v => v.check_out
            && !(v as { is_unavailable?: boolean }).is_unavailable
            && !(v as { is_extra?: boolean }).is_extra).length
        : 0
      // Falta/folga de consultoria (sem horário) não é visita
      const actualVisits = (isConsultoria || freelaConsultoria)
        ? empVisits.filter(v => v.check_in && !(v as { is_unavailable?: boolean }).is_unavailable && !(v as { is_holiday?: boolean }).is_holiday).length : 0
      // Consultoria: visit_rate JÁ é o valor final da visita (o portal grava
      // proporcional às horas combinadas) — aqui só soma, sem recalcular.
      // Freela cobrindo consultoria segue a mesma regra.
      const actualAmount = (isConsultoria || freelaConsultoria)
        ? empVisits.reduce((s, v) => s + (Number(v.visit_rate) || 0), 0)
        : null
      // Consultoria por visita: horas acima do combinado (migração 062). A visita
      // já foi paga pelo valor inteiro; aqui entra só a hora extra que o RH
      // decidiu pagar. As pendentes aparecem na linha para decidir.
      const horasAcimaPagas = empVisits
        .filter(v => (v as { excesso_status?: string | null }).excesso_status === 'pago')
        .reduce((s, v) => s + (Number((v as { excesso_valor?: number | null }).excesso_valor) || 0), 0)
      const horasAcimaPendentes = empVisits.filter(v => (v as { excesso_status?: string | null }).excesso_status === 'pendente')
      // Fixo: dias extras aprovados pelo chefe entram no pagamento
      const extrasAprovados = horasAcimaPagas + (!isConsultoria
        ? empVisits
            .filter(v => (v as { is_extra?: boolean }).is_extra && (v as { extra_approval?: string }).extra_approval === 'aprovada')
            .reduce((s, v) => s + (Number((v as { extra_amount?: number }).extra_amount) || 0), 0)
        : 0)
      // Extra/visita aguardando a decisão do chefe. Não entra no valor, mas
      // precisa aparecer: antes sumia da folha e o pagamento saía sem ele.
      const extrasPendentes = empVisits.filter(v =>
        (v as { extra_approval?: string }).extra_approval === 'pendente')
      // Consultoria por visita registrada SEM VALOR (cliente/unidade sem preço na
      // hora do registro): pagaria R$ 0 calado. Extra pendente/negado e
      // falta/folga não entram — esses não têm valor de propósito (migração 072)
      const visitasSemValor = isConsultoria && !salarioConsult
        ? empVisits.filter(v => v.check_in && v.check_out
            && !(v as { is_unavailable?: boolean }).is_unavailable && !(v as { is_holiday?: boolean }).is_holiday
            && !(Number(v.visit_rate) > 0)
            && !['pendente', 'negada'].includes((v as { extra_approval?: string }).extra_approval || ''))
        : []

      // Relatório exigido: Consultoria sempre; Volante em qualquer cobertura. Fixo puro não.
      const reportRequired = l.service_type === 'Consultoria' || l.service_type === 'Volante' || pagaPorDiaria(l)
      const visitasTrabalhadas = empVisits.filter(v =>
        v.check_in && !(v as { is_unavailable?: boolean }).is_unavailable && !(v as { is_holiday?: boolean }).is_holiday)
      const semRelatorio = reportRequired
        ? visitasTrabalhadas.filter(v => !(v as { report_url?: string }).report_url).length
        : 0

      // Freela é AVULSO: os dias combinados são os que estão na agenda dele.
      // Só quando não há agenda nenhuma é que caímos na escala (freela de
      // cobertura, que substitui alguém numa escala existente).
      const freelaDe = (l as { start_date?: string }).start_date || ''
      const freelaAte = (l as { contract_end_date?: string }).contract_end_date || '9999-12-31'
      const diasNaAgenda = isFreela
        ? new Set((monthAgenda || [])
            .filter(a => a.employee_id === emp?.id && a.client_id === client?.id)
            .filter(a => (!freelaDe || a.planned_date >= freelaDe) && a.planned_date <= freelaAte)
            .map(a => a.planned_date)).size
        : 0

      const expDays = isFreela
        ? (freelaConsultoria ? 0
          : diasNaAgenda > 0 ? diasNaAgenda
          : freelaExpectedDays(
            filterMonth,
            (l as { start_date?: string }).start_date || null,
            (l as { contract_end_date?: string }).contract_end_date || null,
            (l as { work_schedule_type?: string }).work_schedule_type || null,
            (l as { days_off?: number[] }).days_off || null,
            (l as { schedule_anchor_date?: string }).schedule_anchor_date || null,
          ))
        : salarioConsult
          ? (monthAgenda || []).filter(a => a.employee_id === emp?.id && clientesLinha.includes(a.client_id)).length
        : !isConsultoria
          ? (l.expected_days_month
            || expectedDays((l as { work_schedule_type?: string }).work_schedule_type || l.work_schedule, filterMonth))
          : 0
      // Só cai no salário da vaga se a vaga for DO MESMO cliente deste vínculo
      const fallback = emp?.id && client?.id ? vacancyFallback[`${emp.id}|${client.id}`] : undefined
      // Freela: estimativa = dias previstos × diária (fixo) ou soma das visitas (consultoria).
      // Nunca usa salário mensal nem fallback de vaga.
      const monthlyAmt = isFreela
        ? (freelaConsultoria ? (actualAmount || 0) : Math.round(expDays * dailyRate * 100) / 100)
        : Number(l.monthly_amount) || Number(fallback?.salary_amount) || 0

      // Real gerado: casa por vínculo quando o lançamento tem link_id; senão por colaborador (legado)
      const hasRealPayment = realPayments?.some(rp => {
        const rpLink = (rp as { link_id?: string }).link_id
        return rpLink ? rpLink === l.id : rp.employee_id === emp?.id
      }) ?? false
      // Ajuda semanal (085) é paga toda segunda em Pagamentos → Ajuda de custo: fora da folha
      const costAssistanceCheia = (l as { cost_assistance_periodo?: string }).cost_assistance_periodo === 'semana'
        ? 0 : Number((l as { cost_assistance?: number }).cost_assistance) || 0
      // Encerrou neste mês: ajuda de custo só até o último dia (dias ÷ 30)
      const fimNoMes = (l as { contract_end_date?: string }).contract_end_date
      let costAssistance = fimNoMes && fimNoMes >= monthStart && fimNoMes <= monthEnd
        ? Math.round(costAssistanceCheia * Math.min(1, Number(fimNoMes.slice(8, 10)) / 30) * 100) / 100
        : costAssistanceCheia
      const multaEncerramento = Number((l as { end_fine_amount?: number }).end_fine_amount) || 0
      const group = workerGroup(l)
      const payDates = ((l as { payment_dates?: { day_of_month: number }[] }).payment_dates ?? [])
        .slice().sort((a, b) => a.day_of_month - b.day_of_month)
      // Fixo: um pagamento por mês (dia 8, 15 ou 20). Consultoria: sempre 8 e 20.
      // Freela: dia escolhido no lançamento (default 20 se não houver).
      const payDayBase = isConsultoria ? 20 : (payDates[0]?.day_of_month || (isFreela ? 20 : 5))
      const startDate = (l as { start_date?: string }).start_date || null
      const fimVinculo = (l as { contract_end_date?: string }).contract_end_date || null
      // Datas combinadas (089): o contrato paga em datas e valores definidos pelo RH,
      // fora do ciclo mensal — nada nos meses sem data
      const parcelas = !isConsultoria && !isFreela ? parcelasDoVinculo(l as Parameters<typeof parcelasDoVinculo>[0], payDayBase) : []
      const comParcelas = parcelas.length > 0
      const parcela = comParcelas ? parcelaDoMes(parcelas, filterMonth, startDate, fimVinculo) : null
      const proxima = comParcelas && !parcela ? proximaParcela(parcelas, monthStart) : null
      const payDay = parcela ? Number(parcela.data.slice(8, 10)) : payDayBase
      const payFullSalary = (l as { pay_full_salary?: boolean }).pay_full_salary ?? false

      // Ciclo de pagamento para Fixo: payDay do mês anterior até payDay-1 do mês atual
      // Se o colaborador começou mid-cycle, calcula proporcional (a não ser que pay_full_salary = true)
      let cycleStart: string | null = null
      let cycleEnd: string | null = null
      let foraDoCiclo = false
      let rescisao: {
        ini: string; fim: string; diasCorridos: number; esperados: number | null
        registrados: number; pendentes: number; faltas: number; semSaida: number
      } | null = null
      let isPartialCycle = false
      let startsAfterCycle = false
      let proportionalFactor = 1

      if (comParcelas) {
        // Ajuda de custo mensal já entra no valor de cada data (a sugestão soma)
        costAssistance = 0
        if (!parcela) {
          proportionalFactor = 0
          // Todas as datas já passaram e o contrato acabou: não tem mais o que pagar
          if (!proxima && (!fimVinculo || fimVinculo < monthStart)) foraDoCiclo = true
        } else {
          // Faltas do período que esta data paga (da anterior até a véspera dela)
          const regs = visitasRescisao.filter(v => v.employee_id === emp?.id && v.client_id === client?.id && v.visit_date >= parcela.de && v.visit_date <= parcela.ate)
          const escalaConhecida = ((l as { work_schedule_type?: string }).work_schedule_type === '12x36' && !!(l as { schedule_anchor_date?: string }).schedule_anchor_date)
            || (((l as { days_off?: number[] }).days_off || []).length > 0)
          const meses: string[] = []
          for (let m = parcela.de.slice(0, 7); m <= parcela.ate.slice(0, 7); m = format(addMonths(parseISO(m + '-01'), 1), 'yyyy-MM')) meses.push(m)
          const esperados = escalaConhecida && parcela.ate >= parcela.de
            ? meses.reduce((s, m) => s + freelaExpectedDays(m, desdeOPonto(parcela.de), parcela.ate,
                (l as { work_schedule_type?: string }).work_schedule_type || null,
                (l as { days_off?: number[] }).days_off || null,
                (l as { schedule_anchor_date?: string }).schedule_anchor_date || null), 0)
            : null
          const diasComRegistro = new Set(regs.map(v => v.visit_date)).size
          rescisao = {
            ini: parcela.de, fim: parcela.ate,
            diasCorridos: Math.max(0, Math.round((new Date(parcela.ate + 'T12:00:00').getTime() - new Date(parcela.de + 'T12:00:00').getTime()) / 86400000) + 1),
            esperados,
            registrados: diasComRegistro,
            pendentes: esperados === null ? 0 : Math.max(0, esperados - diasComRegistro),
            faltas: regs.filter(v => v.is_unavailable).length,
            semSaida: regs.filter(v => !v.check_out && !v.is_unavailable && !v.is_holiday).length,
          }
        }
      // Freela não tem ciclo mensal: o período é o próprio lançamento (start → end)
      } else if (!isConsultoria && !isFreela && payDay) {
        const [yr, mo] = filterMonth.split('-').map(Number)
        const cEnd = new Date(yr, mo - 1, payDay - 1)
        const cStart = new Date(yr, mo - 2, payDay)
        cycleStart = cStart.toISOString().slice(0, 10)
        cycleEnd = cEnd.toISOString().slice(0, 10)

        if (startDate && startDate > cycleStart && startDate <= cycleEnd) {
          isPartialCycle = true
          if (!payFullSalary) {
            // A diária é sempre salário ÷ 30, mesmo em ciclo de 28 ou 31 dias.
            // Entrou no meio: paga os dias corridos de presença × diária, teto no
            // salário cheio. (Antes dividia pelo tamanho do ciclo, então o mesmo
            // dia de entrada valia diferente conforme o mês tivesse 28 ou 31 dias.)
            const diasPresente = Math.round((cEnd.getTime() - new Date(startDate).getTime()) / 86400000) + 1
            proportionalFactor = Math.min(1, diasPresente / 30)
          }
        } else if (startDate && startDate > cycleEnd) {
          // Começou depois do ciclo fechar: nada a pagar neste mês (1º pagamento no próximo ciclo)
          startsAfterCycle = true
          if (!payFullSalary) proportionalFactor = 0
        }

        // Encerrou antes deste ciclo começar: nada a pagar aqui (já foi na folha anterior)
        if (fimVinculo && fimVinculo < cycleStart) foraDoCiclo = true
        // ENCERROU NO MEIO DO CICLO: acerto = dias corridos até o último dia × salário ÷ 30
        else if (fimVinculo && fimVinculo <= cycleEnd) {
          const ini = startDate && startDate > cycleStart ? startDate : cycleStart
          const diasCorridos = Math.max(0, Math.round((new Date(fimVinculo + 'T12:00:00').getTime() - new Date(ini + 'T12:00:00').getTime()) / 86400000) + 1)
          if (!payFullSalary) proportionalFactor = Math.min(1, diasCorridos / 30)
          isPartialCycle = true
          // Folha ponto do período: todo dia de escala precisa ter registro
          // (trabalhado, falta ou feriado) para o acerto poder fechar
          const escalaConhecida = ((l as { work_schedule_type?: string }).work_schedule_type === '12x36' && !!(l as { schedule_anchor_date?: string }).schedule_anchor_date)
            || (((l as { days_off?: number[] }).days_off || []).length > 0)
          const meses: string[] = []
          for (let m = ini.slice(0, 7); m <= fimVinculo.slice(0, 7); m = format(addMonths(parseISO(m + '-01'), 1), 'yyyy-MM')) meses.push(m)
          const esperados = escalaConhecida
            ? meses.reduce((s, m) => s + freelaExpectedDays(m, desdeOPonto(ini), fimVinculo,
                (l as { work_schedule_type?: string }).work_schedule_type || null,
                (l as { days_off?: number[] }).days_off || null,
                (l as { schedule_anchor_date?: string }).schedule_anchor_date || null), 0)
            : null
          const regs = visitasRescisao.filter(v => v.employee_id === emp?.id && v.client_id === client?.id && v.visit_date >= ini && v.visit_date <= fimVinculo)
          const diasComRegistro = new Set(regs.map(v => v.visit_date)).size
          rescisao = {
            ini, fim: fimVinculo, diasCorridos,
            esperados,
            registrados: diasComRegistro,
            pendentes: esperados === null ? 0 : Math.max(0, esperados - diasComRegistro),
            faltas: regs.filter(v => v.is_unavailable).length,
            semSaida: regs.filter(v => !v.check_out && !v.is_unavailable && !v.is_holiday).length,
          }
        }
      }

      // Dias sem registro: tolerância de 4 dias antes de alertar (dá tempo de corrigir a folha)
      const today = new Date()
      const isCurrentMonth = filterMonth === format(today, 'yyyy-MM')
      let expDaysToDate = expDays
      if (isFreela) {
        if (freelaConsultoria || filterMonth > format(today, 'yyyy-MM')) {
          expDaysToDate = 0
        } else if (isCurrentMonth) {
          // Só cobra dias previstos até 4 dias atrás, dentro do período do freela
          const grace = new Date(today.getTime() - 4 * 86400000)
          const graceIso = format(grace, 'yyyy-MM-dd')
          const end = (l as { contract_end_date?: string }).contract_end_date || null
          expDaysToDate = freelaExpectedDays(
            filterMonth,
            (l as { start_date?: string }).start_date || null,
            end && end < graceIso ? end : graceIso,
            (l as { work_schedule_type?: string }).work_schedule_type || null,
            (l as { days_off?: number[] }).days_off || null,
            (l as { schedule_anchor_date?: string }).schedule_anchor_date || null,
          )
        }
      } else if (!isConsultoria && isCurrentMonth) {
        const dim = getDaysInMonth(new Date(filterMonth + '-15'))
        const graceDay = Math.max(0, today.getDate() - 4)
        expDaysToDate = Math.floor(expDays * (graceDay / dim))
      } else if (!isConsultoria && filterMonth > format(today, 'yyyy-MM')) {
        expDaysToDate = 0 // mês futuro: nada a cobrar ainda
      }

      // Data combinada: o valor é o que o RH definiu para ela
      const adjustedAmount = parcela ? parcela.valor : Math.round(monthlyAmt * proportionalFactor * 100) / 100
      // Fixo por dias: valor-dia = salário INTEIRO ÷ dias esperados; quem começou no meio
      // do mês já registra menos dias, então o proporcional sai naturalmente da contagem
      // Freela: realizado = dias com check-out × diária (fixo) ou soma das visitas (consultoria)
      // Fixo: o salário é fixo no mês — cumpriu a escala, recebe inteiro, tenha o
      // mês 28 ou 31 dias. Cada falta desconta UMA diária (salário ÷ 30).
      // Antes era (dias feitos ÷ dias esperados) × salário, o que fazia a diária
      // variar com a escala: num 12x36 (10 dias previstos) cada dia valia
      // salário ÷ 10 — o triplo do correto.
      const valorDia = monthlyAmt > 0 ? monthlyAmt / 30 : 0
      // FALTA SÓ CONTA DIA QUE JÁ PASSOU. Antes comparava com os dias do MÊS
      // INTEIRO: no dia 8 de setembro, quem tem escala de 10 dias aparecia com
      // "10 faltas" e desconto cheio, mesmo trabalhando normal — e o botão
      // Real geraria o pagamento com esse desconto. Agora o teto é o que já
      // venceu (expDaysToDate já respeita mês futuro e a tolerância de 4 dias).
      // "Pagar inteiro" marcado significa exatamente isso: não desconta.
      const diasCobraveis = Math.min(expDays, expDaysToDate)
      // FOLGA (foi dispensada: feriado, cliente fechado, liberada pelo gestor)
      // conta como dia cumprido. Antes só o dia TRABALHADO contava, e cada folga
      // virava falta e descontava salário ÷ 30 no "Real".
      const diasFolga = !isConsultoria && !isFreela
        ? empVisits.filter(v => (v as { is_holiday?: boolean }).is_holiday && !(v as { is_unavailable?: boolean }).is_unavailable
            // folga marcada num dia que JÁ era folga pela escala não cobre falta de outro dia
            && !folgaDaEscala(v.visit_date, (l as { work_schedule_type?: string }).work_schedule_type || null,
              (l as { days_off?: number[] }).days_off || null, (l as { schedule_anchor_date?: string }).schedule_anchor_date || null)).length
        : 0
      const diasCumpridos = actualDays + diasFolga
      // Escala "horas por semana" (091): não tem dia certo — dia sem ponto não é
      // falta. A meta é semanal e aparece na Jornada; não desconta sozinho.
      const porHoras = (l as { work_schedule_type?: string }).work_schedule_type === 'horas'
      // Escala do cliente (15/10/2026): a escala muda conforme o cliente (6x1,
      // 5x2, 4x3…). Ela só preenche a folha de ponto e o salário sai SEMPRE
      // inteiro; dia a menos só aparece como aviso ("N dia(s) sem registro").
      const escalaDoCliente = (l as { work_schedule_type?: string }).work_schedule_type === 'cliente'
      const faltasDaFolha = !isConsultoria && !isFreela && !payFullSalary && !salarioConsult && !porHoras && !escalaDoCliente
        ? (rescisao ? rescisao.faltas : Math.max(0, diasCobraveis - diasCumpridos))
        : 0
      // Mês antes de o sistema começar (setembro/2026 para trás): salário inteiro
      const faltasPerdoadas = `${filterMonth}-01` < INICIO_FOLHA_PONTO ? faltasDaFolha : 0
      const faltas = faltasDaFolha - faltasPerdoadas

      // Ausências declaradas — separadas entre as que têm atestado anexado e as
      // que não têm. Estavam no banco mas nunca chegavam nesta tela: o RH não
      // conseguia ver, na folha, quem faltou justificando e quem simplesmente faltou.
      const ausencias = empVisits.filter(v => (v as { is_unavailable?: boolean }).is_unavailable)
      const ausenciasComAtestado = ausencias.filter(v => (v as { atestado_url?: string }).atestado_url)
      // Dias fora da jornada do vínculo (Fixo e consultoria com salário) — pedido de 30/09/2026
      const jornada = jornadaDoVinculo(l as VinculoJornada)
      const desvios = jornada
        ? empVisits
            .filter(v => !(v as { is_unavailable?: boolean }).is_unavailable && !(v as { is_extra?: boolean }).is_extra)
            .map(v => desvioDoDia(v as { check_in?: string; check_out?: string; break_start?: string; break_end?: string }, jornada))
            .filter((d): d is NonNullable<typeof d> => !!d)
        : []
      const foraJornada = {
        menos: desvios.filter(d => d.difMin < -TOLERANCIA_MIN || d.atrasoMin > TOLERANCIA_MIN || d.saidaCedoMin > TOLERANCIA_MIN).length,
        mais: desvios.filter(d => d.difMin > TOLERANCIA_MIN).length,
      }
      const presencaCompleta = !isConsultoria && !isFreela && expDays > 0 && diasCumpridos >= expDays
      const realAmt = isFreela
        ? (freelaConsultoria ? (actualAmount || 0) : Math.round(actualDays * dailyRate * 100) / 100)
        : isConsultoria
          ? (actualAmount || 0)
          : Math.max(0, Math.round((adjustedAmount - faltas * valorDia) * 100) / 100)

      return {
        linkId: l.id,
        employee: emp,
        client,
        service_type: l.service_type,
        isFreela,
        freelaConsultoria,
        salarioConsult,
        progConsultoria: salarioConsult && emp?.id ? (progConsultoria.get(emp.id) || null) : null,
        is_temporary: !!(l as { is_temporary?: boolean }).is_temporary,
        pay_mode: (l as { pay_mode?: string }).pay_mode || null,
        dailyRate,
        freelaStart: (l as { start_date?: string }).start_date || null,
        freelaEnd: (l as { contract_end_date?: string }).contract_end_date || null,
        work_schedule: l.work_schedule,
        monthly_amount: monthlyAmt,
        adjusted_amount: adjustedAmount,
        cost_assistance: costAssistance,
        actualDays,
        diasFolga,
        actualVisits,
        expDays,
        valorDia,
        faltas,
        faltasPerdoadas,
        porHoras,
        actualAmount,
        realAmt,
        hasRealPayment,
        visits: empVisits,
        foraJornada,
        group,
        payDay,
        payDaysAll: payDates.map(p => p.day_of_month),
        startDate,
        payFullSalary,
        cycleStart,
        cycleEnd,
        isPartialCycle,
        startsAfterCycle,
        proportionalFactor,
        comParcelas,
        parcela,
        proximaParcela: proxima,
        extrasAprovados,
        extrasPendentes,
        visitasSemValor,
        horasAcimaPendentes,
        horasAcimaPagas,
        expDaysToDate,
        diasCobraveis,
        reportRequired,
        semRelatorio,
        ausencias,
        ausenciasComAtestado,
        presencaCompleta,
        visitHours,
        rescisao,
        foraDoCiclo,
        multaEncerramento,
        multaDescricao: (l as { end_fine_description?: string }).end_fine_description || null,
        encerradoPor: (l as { end_initiated_by?: string }).end_initiated_by || null,
      }
    }).filter(r => !r.foraDoCiclo)
}

export type PagamentosDoMes = Awaited<ReturnType<typeof carregarPagamentosDoMes>>
export type GastosDoMes = Awaited<ReturnType<typeof carregarGastosDoMes>>
export type FolhaDoMes = Awaited<ReturnType<typeof carregarFolhaDoMes>>
export type LinhaFolha = FolhaDoMes[number]

/**
 * Tudo calculado uma vez por linha: a conta, a etapa, o que falta pagar e quem
 * ainda depende do RH. A tela de Pagamentos e o relatório da semana usam isto.
 */
export function contasDoMes(filterMonth: string, folhaData: FolhaDoMes | undefined, payments: PagamentosDoMes | undefined, expenses: GastosDoMes | undefined) {
  const { monthEnd } = limites(filterMonth)

  // Só reembolso APROVADO entra no pagamento. Antes somava tudo, inclusive
  // pedido do portal sem nota e sem ninguém ter olhado.
  // ADIANTAMENTO é dinheiro que a pessoa já recebeu antes: entra na mesma lista
  // de gastos, mas DESCONTA do pagamento em vez de somar.
  const ehAdiantamento = (e: unknown) => (e as { category?: string }).category === 'Adiantamento'
  // Cada gasto pertence a UMA linha da folha. Quem tem dois vínculos aparece em
  // duas linhas e, antes, o mesmo gasto entrava nas duas — pago em dobro. Vai
  // para a linha do cliente em que foi lançado; sem cliente, para a 1ª linha.
  const donoDoGasto = (e: unknown): string | undefined => {
    const g = e as { employee_id?: string; client_id?: string | null }
    const linhas = (folhaData ?? []).filter(r => r.employee?.id === g.employee_id)
    return (linhas.find(r => g.client_id && r.client?.id === g.client_id) ?? linhas[0])?.linkId
  }
  const gastosDaLinha = (linkId: string) => (expenses ?? []).filter(e => donoDoGasto(e) === linkId)
  const aprovadosDe = (linkId: string) => gastosDaLinha(linkId)
    .filter(e => ((e as { status?: string }).status ?? 'aprovado') === 'aprovado' && !(e as { naAjuda?: boolean }).naAjuda)
  // Líquido: gastos somam, adiantamentos subtraem
  const empExpensesTotal = (linkId: string) =>
    aprovadosDe(linkId).reduce((s, e) => s + (ehAdiantamento(e) ? -1 : 1) * (Number(e.amount) || 0), 0)
  const empGastos = (linkId: string) =>
    aprovadosDe(linkId).filter(e => !ehAdiantamento(e)).reduce((s, e) => s + (Number(e.amount) || 0), 0)
  const empAdiantamento = (linkId: string) =>
    aprovadosDe(linkId).filter(ehAdiantamento).reduce((s, e) => s + (Number(e.amount) || 0), 0)

  // Consultoria e auditoria NÃO TÊM PREVISÃO: a data não é fixa, o trabalho
  // acontece quando o cliente libera. Somar uma "estimativa" deles inflava a
  // folha com dinheiro que talvez nem seja devido. Para esses vale o realizado;
  // previsão só existe para quem tem salário ou diária combinada.
  const porTrabalho = (r: { service_type: string; freelaConsultoria: boolean; salarioConsult?: boolean }) =>
    (r.service_type === 'Consultoria' && !r.salarioConsult) || r.freelaConsultoria

  // Lançamento do mês para um vínculo: casa por link_id quando existe (colaborador com
  // 2 clientes tem lançamentos separados); lançamentos antigos casam por colaborador
  const lancamentosDaLinha = (row: { linkId: string; employee?: { id: string } }) =>
    (payments ?? []).filter(p => {
      // Cancelado não conta: antes ele "ocupava" a linha e sumia o botão Gerar
      if (p.status === 'Cancelado') return false
      // Visita paga da equipe é lançamento à parte: não entra na conta da folha (migração 076)
      if ((p as { origem?: string | null }).origem === 'visita_equipe') return false
      const plink = (p as { link_id?: string }).link_id
      return plink ? plink === row.linkId : p.employee_id === row.employee?.id
    })
  // O Real, quando existe, é o que vale. Antes a linha mostrava a Estimativa
  // (com botão "Pago") mesmo depois de gerado o Real — risco de pagar os dois.
  const payForLink = (row: { linkId: string; employee?: { id: string } }) => {
    const ls = lancamentosDaLinha(row)
    return ls.find(p => p.type === 'Real') ?? ls.find(p => p.status === 'Pendente') ?? ls[0]
  }

  type LinhaFolha = NonNullable<typeof folhaData>[number]
  const r2 = (v: number) => Math.round(v * 100) / 100

  // A conta do "A pagar", item por item — a mesma que o fechamento usa.
  // Antes a tela mostrava o salário CHEIO do Fixo mesmo com faltas, enquanto
  // o botão Real descontava: dois números diferentes para a mesma pessoa.
  const contaDaLinha = (row: LinhaFolha) => {
    const isFreela = !!row.isFreela
    const itens: { rotulo: string; valor: number; nota?: string }[] = []
    let baseFechamento: number
    if (porTrabalho(row)) {
      const n = row.actualVisits
      itens.push({ rotulo: `${n} visita${n !== 1 ? 's' : ''} registrada${n !== 1 ? 's' : ''}`, valor: row.actualAmount || 0 })
      baseFechamento = row.actualAmount || 0
    } else if (isFreela) {
      itens.push({
        rotulo: `${row.expDays} dia${row.expDays !== 1 ? 's' : ''} na agenda × ${formatCurrency(row.dailyRate || 0)}`,
        valor: row.adjusted_amount,
        nota: `Até agora: ${row.actualDays} dia${row.actualDays !== 1 ? 's' : ''} trabalhado${row.actualDays !== 1 ? 's' : ''} = ${formatCurrency(row.realAmt)}. O fechamento paga os dias trabalhados.`,
      })
      baseFechamento = row.realAmt
    } else {
      itens.push({
        rotulo: row.parcela && row.rescisao
          ? `Data combinada ${row.parcela.numero} de ${row.parcela.total} — cobre ${formatDate(row.rescisao.ini)} a ${formatDate(row.rescisao.fim)}`
          : row.comParcelas
            ? (row.proximaParcela ? `Nada neste mês — próxima data: ${formatDate(row.proximaParcela.data)}` : 'Nada neste mês — datas do contrato já pagas')
          : row.rescisao && !row.payFullSalary
          ? `Salário até o encerramento: ${row.rescisao.diasCorridos} dias corridos × ${formatCurrency(row.valorDia)} (salário ÷ 30)`
          : row.isPartialCycle && !row.payFullSalary
            ? `Salário proporcional (${Math.round(row.proportionalFactor * 100)}% do ciclo)`
            : 'Salário do mês',
        valor: row.adjusted_amount,
      })
      if (row.faltas > 0) {
        itens.push({ rotulo: `${row.faltas} falta${row.faltas > 1 ? 's' : ''} × ${formatCurrency(row.valorDia)} (salário ÷ 30)`, valor: -r2(row.faltas * row.valorDia) })
      }
      if (row.faltasPerdoadas > 0) {
        itens.push({ rotulo: `${row.faltasPerdoadas} dia${row.faltasPerdoadas > 1 ? 's' : ''} sem ponto não descontado${row.faltasPerdoadas > 1 ? 's' : ''} (antes de 01/10/2026 não havia folha de ponto)`, valor: 0 })
      }
      baseFechamento = row.realAmt
    }
    const extras: { rotulo: string; valor: number }[] = []
    if ((row.extrasAprovados || 0) > 0) extras.push({ rotulo: 'Extras aprovados', valor: row.extrasAprovados })
    if (row.cost_assistance > 0) extras.push({ rotulo: 'Ajuda de custo', valor: row.cost_assistance })
    const gastos = empGastos(row.linkId)
    if (gastos > 0) extras.push({ rotulo: 'Gastos e reembolsos aprovados', valor: gastos })
    const adiant = empAdiantamento(row.linkId)
    if (adiant > 0) extras.push({ rotulo: 'Adiantamento (já recebeu)', valor: -adiant })
    if ((row.multaEncerramento || 0) > 0) {
      extras.push({ rotulo: `Multa/indenização do encerramento${row.multaDescricao ? ` — ${row.multaDescricao}` : ''}`, valor: row.multaEncerramento })
    }
    itens.push(...extras)
    const somaExtras = extras.reduce((s, i) => s + i.valor, 0)
    return {
      itens,
      total: Math.max(0, r2(itens.reduce((s, i) => s + i.valor, 0))),
      // O que o fechamento (botão Real) vai lançar hoje
      fechamento: Math.max(0, r2(baseFechamento + somaExtras)),
    }
  }

  const hojeStr = hojeISO()
  const em7dias = format(addDays(new Date(), 7), 'yyyy-MM-dd')

  const etapaDaLinha = (row: LinhaFolha) => {
    const ls = lancamentosDaLinha(row)
    const real = ls.find(p => p.type === 'Real')
    const pendentes = ls.filter(p => p.status === 'Pendente').sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''))
    const pagos = ls.filter(p => p.status === 'Pago')
    const somaPaga = r2(pagos.reduce((s, p) => s + (Number(p.amount) || 0), 0))
    const somaPendente = r2(pendentes.reduce((s, p) => s + (Number(p.amount) || 0), 0))
    const etapa: Etapa = !ls.length ? 'lancar'
      : !pendentes.length ? 'pago'
      : !porTrabalho(row) && !real ? 'conferir'
      : 'pagar'
    const proximo = pendentes[0]
    const ultimoPago = pagos.map(p => (p as { paid_at?: string }).paid_at || '').sort().pop()
    return {
      etapa, real, pendentes, pagos, somaPaga, somaPendente, proximo, ultimoPago,
      atrasado: !!proximo && proximo.due_date < hojeStr,
      venceSemana: !!proximo && proximo.due_date >= hojeStr && proximo.due_date <= em7dias,
    }
  }

  // Tudo calculado uma vez por linha: a tela, os totais e os filtros usam o mesmo número
  const linhas = (folhaData ?? []).map(row => {
    const conta = contaDaLinha(row)
    const et = etapaDaLinha(row)
    const aberto = et.etapa === 'pago' ? 0
      : et.etapa === 'pagar' ? et.somaPendente
      : et.etapa === 'conferir' ? Math.max(0, r2(conta.fechamento - et.somaPaga))
      : conta.total
    // Lançado ≠ o que daria hoje (visita registrada depois, falta, gasto novo…)
    const lancado = r2(et.somaPaga + et.somaPendente)
    // Consultoria: a 2ª quinzena (visitas do dia 16 em diante, paga dia 8 do mês
    // seguinte) pode não ter sido lançada — ex.: lançaram no dia 15 e a 1ª já foi
    // paga. Sem isto a linha ficava "paga" e não havia botão para lançar o resto.
    const [anoRef, mesRef] = filterMonth.split('-').map(Number)
    const mesSeguinte = mesRef === 12 ? `${anoRef + 1}-01` : `${anoRef}-${String(mesRef + 1).padStart(2, '0')}`
    const q2 = porTrabalho(row) && !row.salarioConsult
      ? r2(row.visits.filter(v => Number(v.visit_date.slice(8, 10)) > 15).reduce((s, v) => s + (Number(v.visit_rate) || 0), 0))
      : 0
    const q2Lancada = lancamentosDaLinha(row).some(p => (p.due_date || '').slice(0, 7) === mesSeguinte || /2ª quinzena/.test(p.description || ''))
    const faltaQ2 = et.etapa !== 'lancar' && q2 > 0 && !q2Lancada ? q2 : 0
    const divergente = !faltaQ2 && (et.etapa === 'pagar' || et.etapa === 'pago') && Math.abs(lancado - conta.fechamento) >= 1
    // Vínculo que terminou neste mês (ou antes). Freela tem fim por natureza,
    // então só marcamos como "encerrado" quem não é freela.
    const fim = row.freelaEnd
    const encerradoEm = !ehTemporario(row) && fim && fim <= monthEnd ? fim : null
    return { row, conta, et, aberto: aberto + faltaQ2, lancado, divergente, encerradoEm, faltaQ2, mesSeguinte }
  })
    // Vínculo que acabou e não deixou nada a pagar (nenhum registro, nenhum
    // lançamento, valor zero) sai da folha. Antes ficava ali com R$ 0,00 e um
    // botão "Lançar" que não levava a lugar nenhum. Se trabalhou até encerrar,
    // continua aparecendo para pagar esses dias.
    .filter(l => !(l.encerradoEm && l.row.visits.length === 0 && l.et.etapa === 'lancar' && l.conta.total <= 0))
    // Consultoria POR VISITA sem nenhuma visita no mês, sem lançamento e sem
    // gasto não tem nada a pagar: sai da folha. Quem tem vínculo com muitos
    // clientes (ex.: Diego, 14+ clientes) aparecia com uma linha de R$ 0,00 por
    // cliente, todo mês, e contava como "vínculo ativo" (pedido de 05/10/2026).
    // No mês em que visitar o cliente, a linha volta sozinha.
    .filter(l => !(porTrabalho(l.row) && !l.row.salarioConsult && l.row.visits.length === 0
      && l.et.etapa === 'lancar' && l.conta.total <= 0 && lancamentosDaLinha(l.row).length === 0))

  // Quem recebe neste mês mas o RH ainda não lançou (pedido de 07/10/2026: na aba
  // Pagar aparece TODO MUNDO do dia, como na planilha do contador; só fica pagável
  // depois que o RH confere). Só mostra — não cria nem muda pagamento nenhum.
  const aguardandoRH: AguardandoRH[] = linhas.flatMap((l): AguardandoRH[] => {
    const r = l.row
    if (!r.employee?.id) return []
    // Fixo com previsão lançada e mês ainda não conferido: a previsão espera o RH.
    // Quem recebe em 2 dias (adiantamento) continua pagável como antes.
    if (l.et.etapa === 'conferir' && (r.payDaysAll || []).length <= 1) {
      return l.et.pendentes.map(p => ({ linkId: r.linkId, employee_id: r.employee!.id, nome: r.employee!.full_name || '', client_id: r.client?.id || null,
        due_date: p.due_date, valor: Number(p.amount) || 0, motivo: 'Previsão · falta o RH conferir o mês', paymentId: p.id }))
    }
    if (l.et.etapa !== 'lancar' || l.conta.total <= 0) return []
    const ehConsultoria = porTrabalho(r) && !r.salarioConsult
    // Consultoria: aqui é só a 1ª quinzena (dia 20); a 2ª vence dia 8 do mês seguinte
    const valor = ehConsultoria
      ? r2(r.visits.filter(v => Number(v.visit_date.slice(8, 10)) <= 15).reduce((s, v) => s + (Number(v.visit_rate) || 0), 0))
      : l.conta.total
    const dia = ehConsultoria ? 20 : (r.payDay || 5)
    if (valor <= 0) return []
    // Abertura para a planilha de pagamento (pedido de 19/10/2026). Consultoria:
    // os extras vão na 2ª quinzena (dia 8), então a 1ª é só visita.
    const ajuda = ehConsultoria ? 0 : r2(r.cost_assistance || 0)
    const reembolso = ehConsultoria ? 0 : r2(empGastos(r.linkId))
    const adiantamento = ehConsultoria ? 0 : r2(empAdiantamento(r.linkId))
    return [{ linkId: r.linkId, employee_id: r.employee.id, nome: r.employee.full_name || '', client_id: r.client?.id || null,
      due_date: `${filterMonth}-${String(dia).padStart(2, '0')}`, valor, motivo: ehConsultoria ? 'Visitas de 1 a 15 · falta lançar' : 'Falta conferir o mês',
      partes: { salario: Math.max(0, r2(valor - ajuda - reembolso + adiantamento)), ajuda, reembolso, adiantamento } }]
  })

  return {
    ehAdiantamento, donoDoGasto, gastosDaLinha, aprovadosDe, empExpensesTotal, empGastos, empAdiantamento,
    porTrabalho, lancamentosDaLinha, payForLink, r2, contaDaLinha, hojeStr, em7dias, etapaDaLinha, linhas, aguardandoRH,
  }
}
