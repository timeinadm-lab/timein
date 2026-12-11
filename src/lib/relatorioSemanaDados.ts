// ============================================================
// Relatórios da semana: busca os dados no banco e grava o HTML (10/12/2026).
//
// As consultas são as MESMAS das telas (citadas em cada função). Só lê — a
// única escrita fora a tabela relatorios_semana é sincronizarSemanasDoContrato,
// a mesma que a aba Ajuda de custo faz ao abrir (cria a linha da semana do
// contrato que ainda não existe; não mexe nas existentes).
//
// Quem gera: a chefia (chefe). A versão da equipe sai junto, sem valores, para
// os recrutadores lerem — eles não leem pagamentos no banco (RLS).
// ============================================================
import { supabase, fetchAll } from './supabase'
import { hojeISO } from './utils'
import { limitesDoMes } from './pagamentosPorDia'
import type { AjudaPlanilha } from './planilhaAjudaCusto'
import type { AuditoriaFornecedor } from './auditoriasFornecedores'
import { linhasDaFolha } from './folhaDePonto'
import type { VinculoFolha, RegistroFolha } from './folhaDePonto'
import type { AgendaPerfil, AvisoPerfil } from './jornadaPessoa'
import { sincronizarSemanasDoContrato } from './ajudaSemanasContrato'
import { carregarFolhaDoMes, carregarPagamentosDoMes, carregarGastosDoMes, contasDoMes } from './folhaDoMes'
import { paraPublico, renderizarRelatorio } from './relatorioHtml'
import type { RelatorioDoc } from './relatorioHtml'
import {
  TIPOS_RELATORIO, somaDias, mesAnterior, mesDaFolha, textoGeradoEm, JANELA_FIM_DIAS,
  montarPagamentos, montarAjudaCusto, montarFolhaDePonto, montarFinsDeContrato, montarAuditoriaGR,
} from './relatorioSemana'
import type { TipoRelatorio, LancamentoRel, ReembolsoPendente, VinculoFimRel, ClienteFimRel } from './relatorioSemana'

type Base = { seg: string; hoje: string; geradoEm: string }
const um = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? x[0] ?? null : x ?? null)
/** Dia (yyyy-MM-dd) de um timestamp, no fuso de quem gera */
const diaLocal = (ts?: string | null) => {
  if (!ts) return null
  const d = new Date(ts)
  if (isNaN(d.getTime())) return String(ts).slice(0, 10)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function falhou(error: { message: string } | null | undefined) {
  if (error) throw new Error(error.message)
}

// ── Pagamentos: mesma base de Pagamentos → Pagar (PorDiaDePagamento.tsx) ──
type PagamentoBanco = LancamentoRel & { employee?: { full_name?: string } | { full_name?: string }[] | null }

async function relPagamentos(b: Base): Promise<RelatorioDoc> {
  const mes = b.seg.slice(0, 7)
  const { inicio, fim } = limitesDoMes(mes)
  const [doMes, antes, cli, folha, pagRef, gastos] = await Promise.all([
    fetchAll<PagamentoBanco>(() => supabase.from('payments').select('*, employee:employees(full_name)')
      .gte('due_date', inicio).lte('due_date', fim).order('due_date').order('id') as never),
    fetchAll<PagamentoBanco>(() => supabase.from('payments').select('*, employee:employees(full_name)')
      .eq('status', 'Pendente').lt('due_date', inicio).order('due_date').order('id') as never),
    supabase.from('clients').select('id, name'),
    // A MESMA conta da tela Pagamentos (lib/folhaDoMes): quem ainda depende do RH
    carregarFolhaDoMes(mes), carregarPagamentosDoMes(mes), carregarGastosDoMes(mes),
  ])
  falhou(cli.error)
  const nomeCliente = new Map((cli.data || []).map(c => [c.id as string, c.name as string]))
  const comNomes = (p: PagamentoBanco): LancamentoRel => ({ ...p, pessoa: um(p.employee)?.full_name || '—', cliente: p.client_id ? nomeCliente.get(p.client_id) || '' : '' })

  // Igual a PorDiaDePagamento.tsx: lançamento pendente de quem o RH ainda vai
  // conferir fica "Aguardando RH"; quem nem tem lançamento entra com a conta aberta
  const { aguardandoRH } = contasDoMes(mes, folha, pagRef, gastos)
  const porPagamento = new Map(aguardandoRH.filter(a => a.paymentId).map(a => [a.paymentId!, a]))
  const lancados = doMes.map(p => {
    const l = comNomes(p)
    return porPagamento.has(p.id) && p.status === 'Pendente' ? { ...l, aguardando: true } : l
  })
  const semLancamento: LancamentoRel[] = aguardandoRH.filter(a => !a.paymentId && a.due_date.slice(0, 7) === mes).map(a => ({
    id: `rh-${a.linkId}`, description: a.motivo, amount: a.valor, due_date: a.due_date, status: 'Pendente', type: 'Aguardando',
    employee_id: a.employee_id, client_id: a.client_id, pessoa: a.nome, cliente: a.client_id ? nomeCliente.get(a.client_id) || '' : '', aguardando: true,
  }))

  // Dia 8 = 2ª quinzena da consultoria do mês ANTERIOR ainda sem lançamento
  // (cópia fiel de "semLancarDia8" em PorDiaDePagamento.tsx: visita com valor e
  // check-in do dia 16 ao fim do mês passado, sem lançamento no dia 8 deste mês)
  const ant = mesAnterior(mes)
  const visitas = await fetchAll<{ employee_id: string; visit_rate: number | null }>(() => supabase.from('nutritionist_visits').select('employee_id, visit_rate')
    .gte('visit_date', `${ant}-16`).lte('visit_date', limitesDoMes(ant).fim).gt('visit_rate', 0).not('check_in', 'is', null).order('id') as never)
  const soma = new Map<string, number>()
  for (const v of visitas) soma.set(v.employee_id, (soma.get(v.employee_id) || 0) + (Number(v.visit_rate) || 0))
  let faltando: LancamentoRel[] = []
  if (soma.size) {
    const { data: lanc, error } = await supabase.from('payments').select('employee_id')
      .in('employee_id', [...soma.keys()]).eq('due_date', `${mes}-08`).neq('status', 'Cancelado')
    falhou(error)
    const lancados = new Set((lanc || []).map(x => x.employee_id))
    const ids = [...soma.keys()].filter(id => !lancados.has(id))
    if (ids.length) {
      const { data: nomes } = await supabase.from('employees').select('id, full_name').in('id', ids)
      const nome = new Map((nomes || []).map(e => [e.id as string, e.full_name as string]))
      const fimAnt = limitesDoMes(ant).fim
      faltando = ids.map(id => ({
        id: `d8-${id}`, employee_id: id, pessoa: nome.get(id) || '—', amount: Math.round((soma.get(id) || 0) * 100) / 100,
        due_date: `${mes}-08`, status: 'Pendente', reference_month: ant, aguardando: true,
        description: `Visitas de 16 a ${fimAnt.slice(8, 10)}/${fimAnt.slice(5, 7)} · falta lançar`,
      }))
    }
  }
  return montarPagamentos({ ...b, mes, lancamentos: [...lancados, ...semLancamento, ...faltando], atrasadosAntes: antes.map(comNomes) })
}

// ── Ajuda de custo: mesma base de Pagamentos → Ajuda de custo (AjudaDeCusto.tsx) ──
async function relAjudaCusto(b: Base): Promise<RelatorioDoc> {
  const mes = b.seg.slice(0, 7)
  await sincronizarSemanasDoContrato(`${mes}-01`, limitesDoMes(mes).fim)
  const dom = somaDias(b.seg, 6)
  const reemb = async (comCliente: boolean) => supabase.from('employee_expenses')
    .select(`id, description, amount, reference_month, created_at, employee:employees(full_name)${comCliente ? ', client:clients(name)' : ''}`)
    .eq('status', 'pendente').order('created_at')
  const [a, cli] = await Promise.all([
    supabase.from('ajudas_custo').select('*').eq('periodo', 'semana').gte('inicio', b.seg).lte('inicio', dom).order('inicio'),
    supabase.from('clients').select('id, name'),
  ])
  if (a.error) throw new Error(/ajudas_custo/.test(a.error.message) ? 'falta a migração da ajuda de custo (083)' : a.error.message)
  let r = await reemb(true)
  if (r.error && /client/.test(r.error.message)) r = await reemb(false)
  falhou(r.error)

  const ajudas = (a.data || []).map(x => ({ ...x, valor: Number(x.valor) })) as AjudaPlanilha[]
  // O que a pessoa escreveu no pedido de reembolso (igual à planilha da aba)
  const pedidos = [...new Set(ajudas.map(x => x.expense_id).filter(Boolean) as string[])]
  if (pedidos.length) {
    const { data: notas } = await supabase.from('employee_expenses').select('id, notes').in('id', pedidos)
    const nota = new Map((notas || []).map(x => [x.id as string, (x as { notes?: string | null }).notes || null]))
    for (const x of ajudas) if (x.expense_id) x.obsPessoa = nota.get(x.expense_id) || null
  }
  const pessoas = [...new Set(ajudas.map(x => x.employee_id).filter(Boolean) as string[])]
  const { data: emps, error } = pessoas.length
    ? await supabase.from('employees').select('id, full_name, pix').in('id', pessoas)
    : { data: [] as { id: string; full_name: string; pix: string | null }[], error: null }
  falhou(error)
  const nome = new Map((emps || []).map(e => [e.id as string, e.full_name as string]))
  const pix = new Map((emps || []).map(e => [e.id as string, ((e as { pix?: string | null }).pix || '') as string]))
  const nomeCliente = new Map((cli.data || []).map(c => [c.id as string, c.name as string]))

  type Pedido = { description?: string | null; amount: number | string; reference_month?: string | null; created_at?: string | null
    employee?: { full_name?: string } | { full_name?: string }[] | null; client?: { name?: string } | { name?: string }[] | null }
  const reembolsos: ReembolsoPendente[] = ((r.data || []) as unknown as Pedido[]).map(x => ({
    pessoa: um(x.employee)?.full_name || '—', cliente: um(x.client)?.name || '', descricao: x.description || 'Reembolso',
    valor: Number(x.amount) || 0, mes: x.reference_month || null, enviadoEm: diaLocal(x.created_at),
  }))
  return montarAjudaCusto({
    ...b, ajudas, reembolsos,
    nome: id => nome.get(id || '') || '', cliente: id => nomeCliente.get(id || '') || '', pix: id => pix.get(id || '') || '',
  })
}

// ── Folha de ponto: mesma base de Planilhas → Folha de ponto (PlanilhasPage.tsx) ──
const COLS_VISITA = 'id, employee_id, client_id, visit_date, check_in, check_out, break_start, break_end, is_unavailable, is_holiday, is_extra, extra_approval, extra_amount, proposed_amount, visit_rate, report_url, unit_name, is_swap, swapped_from'

async function relFolha(b: Base): Promise<RelatorioDoc> {
  const { mes, ate } = mesDaFolha(b.seg)
  const { inicio: ini, fim } = limitesDoMes(mes)
  const [regs, vinculos, agenda, avisosR] = await Promise.all([
    fetchAll<RegistroFolha>(() => supabase.from('nutritionist_visits').select(COLS_VISITA).gte('visit_date', ini).lte('visit_date', fim).order('visit_date').order('id') as never),
    fetchAll<VinculoFolha>(() => supabase.from('employee_client_links')
      .select('*, payment_dates:employee_payment_dates(day_of_month), employee:employees(full_name, status, dismissal_date), client:clients(name)').order('id') as never),
    fetchAll<AgendaPerfil & { employee_id: string }>(() => supabase.from('nutritionist_agenda').select('*').gte('planned_date', ini).lte('planned_date', fim).order('id') as never),
    supabase.from('schedule_notices').select('*').or(`and(notice_date.gte.${ini},notice_date.lte.${fim}),and(swap_work_date.gte.${ini},swap_work_date.lte.${fim})`),
  ])
  const avisos = (avisosR.error ? [] : avisosR.data || []) as (AvisoPerfil & { employee_id: string })[]
  const linhas = linhasDaFolha({ vinculos, regs, agenda, avisos, mes, ini, fim, hoje: b.hoje })
  return montarFolhaDePonto({ ...b, mes, ate, linhas })
}

// ── Fins de contrato: vínculos e clientes (mesma régua de 40 dias do Início) ──
async function relFins(b: Base): Promise<RelatorioDoc> {
  const desde = somaDias(b.seg, -7)
  const ate = somaDias(b.hoje, JANELA_FIM_DIAS)
  type Vinc = { contract_end_date: string; ended_at?: string | null; service_type?: string | null; is_temporary?: boolean | null
    employee?: { full_name?: string; status?: string | null } | { full_name?: string; status?: string | null }[] | null
    client?: { name?: string } | { name?: string }[] | null }
  const [l, c] = await Promise.all([
    supabase.from('employee_client_links').select('contract_end_date, ended_at, service_type, is_temporary, employee:employees(full_name, status), client:clients(name)')
      .not('contract_end_date', 'is', null).gte('contract_end_date', desde).lte('contract_end_date', ate).order('contract_end_date').limit(1000),
    supabase.from('clients').select('name, contract_end').not('contract_end', 'is', null).gte('contract_end', desde).lte('contract_end', ate),
  ])
  falhou(l.error)
  const vinculos: VinculoFimRel[] = ((l.data || []) as unknown as Vinc[])
    // Quem já está inativo não tem fim de contrato a decidir (só aparece no "acabou na semana passada")
    .filter(v => v.contract_end_date < b.hoje || um(v.employee)?.status !== 'Inativo')
    .map(v => ({
      pessoa: um(v.employee)?.full_name || '—', cliente: um(v.client)?.name || '', fim: String(v.contract_end_date).slice(0, 10),
      temporario: v.service_type === 'Volante' || !!v.is_temporary, registrado: !!v.ended_at,
    }))
  const clientes: ClienteFimRel[] = c.error ? [] : (c.data || []).map(x => ({ nome: x.name as string, fim: String(x.contract_end).slice(0, 10) }))
  return montarFinsDeContrato({ ...b, vinculos, clientes })
}

// ── Auditoria GR: mesma base de Planilhas → Auditoria GR (AuditoriaGR.tsx) ──
async function relAuditoria(b: Base): Promise<RelatorioDoc> {
  const lista = await fetchAll<AuditoriaFornecedor>(() => supabase.from('auditorias_fornecedores').select('*').order('codigo').order('id') as never)
  return montarAuditoriaGR({ ...b, lista })
}

const MONTADORES: Record<TipoRelatorio, (b: Base) => Promise<RelatorioDoc>> = {
  'pagamentos': relPagamentos,
  'ajuda-custo': relAjudaCusto,
  'folha-ponto': relFolha,
  'fins-contrato': relFins,
  'auditoria-gr': relAuditoria,
}

export type ResultadoGeracao = { gerados: number; erros: string[]; semMigracao: boolean }

/**
 * Gera (ou refaz) os relatórios da semana `seg` e grava na tabela
 * relatorios_semana (migração 118): versão da chefia e, quando o relatório
 * pode ir para a equipe, a versão sem valores.
 */
export async function gerarRelatoriosDaSemana(p: { seg: string; userId?: string | null; tipos?: TipoRelatorio[] }): Promise<ResultadoGeracao> {
  const b: Base = { seg: p.seg, hoje: hojeISO(), geradoEm: textoGeradoEm(new Date()) }
  const escolhidos = TIPOS_RELATORIO.filter(t => !p.tipos || p.tipos.includes(t.tipo))
  const r: ResultadoGeracao = { gerados: 0, erros: [], semMigracao: false }
  for (const t of escolhidos) {
    try {
      const doc = await MONTADORES[t.tipo](b)
      const linha = (d: RelatorioDoc) => ({
        semana: p.seg, tipo: t.tipo, publico: d.publico, titulo: d.titulo, html: renderizarRelatorio(d),
        resumo: { periodo: d.periodo, itens: d.resumo }, gerado_em: new Date().toISOString(), gerado_por: p.userId ?? null,
      })
      const linhas = [linha(doc), ...(t.equipe ? [linha(paraPublico(doc, 'equipe'))] : [])]
      const { error } = await supabase.from('relatorios_semana').upsert(linhas, { onConflict: 'semana,tipo,publico' })
      if (error) {
        if (/relatorios_semana/.test(error.message) && /exist|schema cache|find/i.test(error.message)) { r.semMigracao = true; return r }
        throw new Error(error.message)
      }
      r.gerados++
    } catch (e) {
      r.erros.push(`${t.titulo}: ${(e as Error).message}`)
    }
  }
  return r
}
