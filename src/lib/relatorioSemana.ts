// ============================================================
// Relatórios da semana (10/12/2026, pedido do Gabriel: "toda segunda o sistema
// gera" — pagamentos dos dias 8/15/20, ajuda de custo, fins de contrato,
// auditoria GR, folha de ponto).
//
// Cada montador recebe os dados JÁ carregados (relatorioSemanaDados.ts) e usa
// as mesmas contas das telas: agruparPorDia (Pagamentos → Pagar), porPessoa
// (Ajuda de custo), linhasDaFolha (Planilhas → Folha de ponto),
// ultimoMovimento/avisoValidade (Auditoria GR). Valor é o do lançamento:
// nada é recalculado aqui. Sem banco e sem React: relatorioSemana.test.ts.
//
// Cores, uma coisa só cada: vermelho = atrasado/falta, âmbar = conferir,
// verde-claro = nesta semana, verde = pago/feito, cinza = encerrado.
// ============================================================
import type { RelatorioDoc, Secao, Linha, ItemResumo, Tom, Celula, Coluna } from './relatorioHtml'
import { agruparPorDia, totaisDoMes, mesCurto } from './pagamentosPorDia'
import type { Lancamento } from './pagamentosPorDia'
import { filtrarPeriodo, porPessoa, situacao } from './planilhaAjudaCusto'
import type { AjudaPlanilha } from './planilhaAjudaCusto'
import { diasAteFim } from './vinculo'
import { FASES, faseDe, ultimoMovimento, avisoValidade, totalOrcamento, ENCERRADOS } from './auditoriasFornecedores'
import type { AuditoriaFornecedor } from './auditoriasFornecedores'
import { contratoTexto } from './folhaDePonto'
import type { LinhaFolha } from './folhaDePonto'
import { textoDia, horasTexto } from './planilhas'

// ── Tipos de relatório ───────────────────────────────────────────────────────
// equipe = também sai a versão sem valores para os recrutadores
export const TIPOS_RELATORIO = [
  { tipo: 'pagamentos', titulo: 'Pagamentos do mês', equipe: false },
  { tipo: 'ajuda-custo', titulo: 'Ajuda de custo da semana', equipe: false },
  { tipo: 'folha-ponto', titulo: 'Folha de ponto', equipe: true },
  { tipo: 'fins-contrato', titulo: 'Fins de contrato', equipe: true },
  { tipo: 'auditoria-gr', titulo: 'Auditoria GR', equipe: true },
] as const
export type TipoRelatorio = typeof TIPOS_RELATORIO[number]['tipo']

// ── Datas (texto yyyy-MM-dd, sem fuso) ───────────────────────────────────────
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']

export function somaDias(ds: string, n: number): string {
  const [a, m, d] = ds.split('-').map(Number)
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10)
}
/** Segunda-feira da semana (segunda a domingo) do dia */
export function segundaDaSemana(ds: string): string {
  const [a, m, d] = ds.split('-').map(Number)
  const dow = new Date(Date.UTC(a, m - 1, d)).getUTCDay()
  return somaDias(ds, dow === 0 ? -6 : 1 - dow)
}
export const mesAnterior = (mes: string) => {
  const [a, m] = mes.split('-').map(Number)
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`
}
export const nomeDoMes = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`
export const dataBR = (ds?: string | null) => (ds ? `${ds.slice(8, 10)}/${ds.slice(5, 7)}/${ds.slice(0, 4)}` : '—')
const curto = (ds: string) => `${ds.slice(8, 10)}/${ds.slice(5, 7)}`

/** "07 a 13 de dezembro de 2026" · "28 de dezembro de 2026 a 03 de janeiro de 2027" */
export function periodoDaSemana(seg: string): string {
  const dom = somaDias(seg, 6)
  const [d1, d2] = [seg.slice(8, 10), dom.slice(8, 10)]
  if (seg.slice(0, 7) === dom.slice(0, 7)) return `${d1} a ${d2} de ${nomeDoMes(seg)}`
  if (seg.slice(0, 4) === dom.slice(0, 4)) return `${d1} de ${MESES[Number(seg.slice(5, 7)) - 1]} a ${d2} de ${nomeDoMes(dom)}`
  return `${d1} de ${nomeDoMes(seg)} a ${d2} de ${nomeDoMes(dom)}`
}

/**
 * Mês da folha de ponto no relatório da semana: na 1ª segunda do mês (dia 1 a 7)
 * é o mês passado inteiro — o fechamento, antes do pagamento do dia 8. Nas
 * outras, o mês atual até o domingo anterior.
 */
export function mesDaFolha(seg: string): { mes: string; ate: string | null } {
  if (Number(seg.slice(8, 10)) <= 7) return { mes: mesAnterior(seg.slice(0, 7)), ate: null }
  return { mes: seg.slice(0, 7), ate: somaDias(seg, -1) }
}

/** "segunda, 07/12/2026 às 06:02" — a hora de agora, de quem gerou */
export function textoGeradoEm(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${DIAS[d.getDay()]}, ${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} às ${p(d.getHours())}:${p(d.getMinutes())}`
}

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const r2 = (n: number) => Math.round(n * 100) / 100
const txt = (texto: string, extra?: Partial<Celula>): Celula => ({ texto: texto || '—', ...extra })
const dinheiro = (n: number): Celula => ({ texto: brl(n), ordem: r2(n), registro: true })
const data = (ds?: string | null): Celula => (ds ? { texto: dataBR(ds), ordem: ds, registro: true } : { texto: '—', ordem: '' })
const num = (n: number): Celula => ({ texto: String(n), ordem: n })
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

type Base = { seg: string; hoje: string; geradoEm: string }
const doc = (b: Base, tipo: TipoRelatorio, titulo: string, resumo: ItemResumo[], secoes: Secao[], periodo?: string): RelatorioDoc =>
  ({ tipo, publico: 'chefia', titulo, periodo: periodo ?? periodoDaSemana(b.seg), geradoEm: b.geradoEm, resumo: resumo.filter(Boolean), secoes })

// ── 1. Pagamentos do mês (dias 8, 15, 20 e avulsos) ─────────────────────────

export type LancamentoRel = Lancamento & {
  pessoa: string
  cliente?: string | null
  /** ainda depende do RH (lançar ou conferir): aparece no dia, mas não é atraso de quem paga (igual à tela Pagar) */
  aguardando?: boolean
}

function situacaoPagamento(l: LancamentoRel, b: Base): { texto: string; tom?: Tom } {
  const dom = somaDias(b.seg, 6)
  if (l.status === 'Pago') return { texto: 'Pago', tom: 'done' }
  if (l.aguardando) return { texto: 'Aguardando RH', tom: 'attention' }
  if (l.due_date < b.hoje) return { texto: `Atrasado desde ${curto(l.due_date)}`, tom: 'late' }
  if (l.due_date <= dom && l.due_date >= b.seg) return { texto: 'Vence nesta semana', tom: 'today' }
  return { texto: 'A pagar' }
}

const COLS_PAGAMENTO: Coluna[] = [
  { chave: 'pessoa', rotulo: 'Colaborador' },
  { chave: 'descricao', rotulo: 'Lançamento' },
  { chave: 'cliente', rotulo: 'Cliente' },
  { chave: 'vencimento', rotulo: 'Vencimento', direita: true },
  { chave: 'valor', rotulo: 'Valor', direita: true, dinheiro: true },
  { chave: 'situacao', rotulo: 'Situação' },
]

function linhaPagamento(l: LancamentoRel, b: Base): Linha {
  const s = situacaoPagamento(l, b)
  const ref = mesCurto(l.reference_month)
  return {
    tom: s.tom,
    celulas: {
      pessoa: txt(l.pessoa),
      descricao: txt(`${l.description || 'Pagamento'}${ref ? ` · ref. ${ref}` : ''}`),
      cliente: txt(l.cliente || ''),
      vencimento: data(l.due_date),
      valor: dinheiro(Number(l.amount) || 0),
      situacao: txt(s.texto, { tom: s.tom }),
    },
  }
}

export function montarPagamentos(b: Base & { mes: string; lancamentos: LancamentoRel[]; atrasadosAntes: LancamentoRel[] }): RelatorioDoc {
  const dom = somaDias(b.seg, 6)
  const grupos = agruparPorDia(b.lancamentos, b.hoje)
  const tot = totaisDoMes(grupos)
  const validos = b.lancamentos.filter(l => l.status !== 'Cancelado')
  const naSemana = validos.filter(l => l.status !== 'Pago' && !l.aguardando && l.due_date >= b.hoje && l.due_date >= b.seg && l.due_date <= dom)
  const aguardandoRH = validos.filter(l => l.aguardando && l.status !== 'Pago')
  const antes = b.atrasadosAntes.filter(l => l.status === 'Pendente')
  const somaAntes = r2(antes.reduce((s, l) => s + (Number(l.amount) || 0), 0))

  const geral = `Tudo o que vence em ${nomeDoMes(b.mes)}, igual a Pagamentos → Pagar. "Aguardando RH" ainda depende do RH lançar ou conferir: só fica liberado para pagar depois.`
  const secoes: Secao[] = grupos.filter(g => g.itens.length).map((g, i) => {
    const pagos = g.itens.filter(l => l.status === 'Pago').length
    return {
      id: g.chave,
      titulo: g.titulo,
      nota: [i === 0 && geral, g.chave === 'avulso' && 'Vencimento fora dos dias 8, 15 e 20.'].filter(Boolean).join(' ') || undefined,
      colunas: COLS_PAGAMENTO,
      linhas: g.itens.map(l => linhaPagamento(l, b)),
      totais: { valor: dinheiro(g.total), situacao: txt(`${pagos} de ${g.itens.length} pago${g.itens.length === 1 ? '' : 's'}`) },
      vazio: 'Nada vence neste dia.',
    }
  })
  if (antes.length) secoes.unshift({
    id: 'antes',
    titulo: 'Atrasados de meses anteriores',
    colunas: COLS_PAGAMENTO,
    linhas: antes.map(l => linhaPagamento(l, b)),
    totais: { valor: dinheiro(somaAntes) },
    vazio: 'Nenhum.',
  })
  if (!secoes.length) secoes.push({ id: 'vazio', titulo: 'Lançamentos do mês', colunas: COLS_PAGAMENTO, linhas: [], vazio: `Nenhum lançamento vence em ${nomeDoMes(b.mes)}.` })

  const resumo: ItemResumo[] = [
    { rotulo: `Sai em ${MESES[Number(b.mes.slice(5, 7)) - 1]}`, valor: brl(tot.total), dica: plural(validos.length, 'pagamento', 'pagamentos'), dinheiro: true },
    { rotulo: 'Já pago', valor: brl(tot.pago), tom: 'done', dinheiro: true },
  ]
  if (tot.atrasado > 0) resumo.push({ rotulo: 'Atrasado no mês', valor: brl(tot.atrasado), tom: 'late', dinheiro: true })
  if (somaAntes > 0) resumo.push({ rotulo: 'Atrasado de antes', valor: brl(somaAntes), tom: 'late', dica: plural(antes.length, 'lançamento', 'lançamentos'), dinheiro: true })
  if (naSemana.length) resumo.push({ rotulo: 'Vence nesta semana', valor: brl(r2(naSemana.reduce((s, l) => s + (Number(l.amount) || 0), 0))), tom: 'today', dica: plural(naSemana.length, 'lançamento', 'lançamentos'), dinheiro: true })
  if (aguardandoRH.length) resumo.push({ rotulo: 'Aguardando RH', valor: brl(r2(aguardandoRH.reduce((s, l) => s + (Number(l.amount) || 0), 0))), tom: 'attention', dica: plural(aguardandoRH.length, 'pagamento', 'pagamentos'), dinheiro: true })

  return doc(b, 'pagamentos', `Pagamentos · ${nomeDoMes(b.mes)}`, resumo, secoes)
}

// ── 2. Ajuda de custo da semana (paga na segunda) + reembolsos para analisar ─

export type ReembolsoPendente = {
  pessoa: string; cliente: string; descricao: string; valor: number
  mes: string | null; enviadoEm: string | null
}

export function montarAjudaCusto(b: Base & {
  ajudas: AjudaPlanilha[]
  nome: (id: string | null) => string
  cliente: (id: string | null) => string
  pix: (id: string | null) => string
  reembolsos: ReembolsoPendente[]
}): RelatorioDoc {
  const dom = somaDias(b.seg, 6)
  const pessoas = porPessoa(filtrarPeriodo(b.ajudas, { tipo: 'semana', de: b.seg, ate: dom }), b.nome, b.cliente)
  const soma = (k: 'contrato' | 'reembolso' | 'outros' | 'total' | 'pago') => r2(pessoas.reduce((s, p) => s + p[k], 0))
  const pagos = pessoas.filter(p => situacao(p.total, p.pago) === 'Pago').length

  const linhas: Linha[] = pessoas.map(p => {
    const sit = situacao(p.total, p.pago)
    const s: { texto: string; tom?: Tom } = sit === 'Pago' ? { texto: 'Pago', tom: 'done' }
      : sit === 'Parcial' ? { texto: `Parcial · falta ${brl(r2(p.total - p.pago))}`, tom: 'attention' }
      : b.hoje > b.seg ? { texto: 'Atrasado (era segunda)', tom: 'late' } : { texto: 'Pagar hoje', tom: 'today' }
    return {
      tom: s.tom,
      celulas: {
        pessoa: txt(p.nome),
        clientes: txt(p.clientes.join(', ')),
        pix: txt(b.pix(p.employee_id) || 'Sem PIX', { tom: b.pix(p.employee_id) ? undefined : 'attention' }),
        contrato: dinheiro(p.contrato),
        reembolso: dinheiro(p.reembolso),
        outros: dinheiro(p.outros),
        total: dinheiro(p.total),
        situacao: txt(s.texto, { tom: s.tom }),
        obs: txt(p.obs.join(' · ')),
      },
    }
  })

  const reemb: Linha[] = b.reembolsos.map(r => ({
    tom: 'attention',
    celulas: {
      pessoa: txt(r.pessoa),
      cliente: txt(r.cliente),
      descricao: txt(r.descricao),
      mes: txt(mesCurto(r.mes)),
      enviado: data(r.enviadoEm),
      valor: dinheiro(r.valor),
      situacao: txt('Para analisar', { tom: 'attention' }),
    },
  }))

  const secoes: Secao[] = [
    {
      id: 'semana',
      titulo: 'Para pagar nesta segunda',
      nota: 'Ajuda do contrato, reembolsos que caíram na segunda e outros custos da semana — os mesmos de Pagamentos → Ajuda de custo.',
      colunas: [
        { chave: 'pessoa', rotulo: 'Colaborador' },
        { chave: 'clientes', rotulo: 'Cliente' },
        { chave: 'pix', rotulo: 'PIX' },
        { chave: 'contrato', rotulo: 'Ajuda do contrato', direita: true, dinheiro: true },
        { chave: 'reembolso', rotulo: 'Reembolsos', direita: true, dinheiro: true },
        { chave: 'outros', rotulo: 'Outros', direita: true, dinheiro: true },
        { chave: 'total', rotulo: 'Total', direita: true, dinheiro: true },
        { chave: 'situacao', rotulo: 'Situação' },
        { chave: 'obs', rotulo: 'Observação' },
      ],
      linhas,
      totais: pessoas.length ? {
        contrato: dinheiro(soma('contrato')), reembolso: dinheiro(soma('reembolso')), outros: dinheiro(soma('outros')),
        total: dinheiro(soma('total')), situacao: txt(`${pagos} de ${pessoas.length} pago${pessoas.length === 1 ? '' : 's'}`),
      } : undefined,
      vazio: 'Nenhuma ajuda de custo nesta semana.',
    },
    {
      id: 'reembolsos',
      titulo: 'Reembolsos para analisar',
      nota: 'Pedidos esperando aprovar ou negar, de qualquer mês.',
      colunas: [
        { chave: 'pessoa', rotulo: 'Colaborador' },
        { chave: 'cliente', rotulo: 'Cliente' },
        { chave: 'descricao', rotulo: 'Pedido' },
        { chave: 'mes', rotulo: 'Mês' },
        { chave: 'enviado', rotulo: 'Enviado em', direita: true },
        { chave: 'valor', rotulo: 'Valor', direita: true, dinheiro: true },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: reemb,
      totais: reemb.length ? { valor: dinheiro(r2(b.reembolsos.reduce((s, r) => s + r.valor, 0))) } : undefined,
      vazio: 'Nenhum reembolso esperando análise.',
    },
  ]

  const falta = r2(soma('total') - soma('pago'))
  const resumo: ItemResumo[] = [
    { rotulo: 'Total da semana', valor: brl(soma('total')), dica: plural(pessoas.length, 'pessoa', 'pessoas'), dinheiro: true },
    { rotulo: 'Já pago', valor: brl(soma('pago')), tom: 'done', dinheiro: true },
  ]
  if (falta > 0) resumo.push({ rotulo: 'Falta pagar', valor: brl(falta), tom: b.hoje > b.seg ? 'late' : 'today', dinheiro: true })
  if (reemb.length) resumo.push({ rotulo: 'Reembolsos para analisar', valor: String(reemb.length), tom: 'attention' })
  return doc(b, 'ajuda-custo', 'Ajuda de custo da semana', resumo, secoes)
}

// ── 3. Folha de ponto ────────────────────────────────────────────────────────

export function montarFolhaDePonto(b: Base & { mes: string; ate: string | null; linhas: LinhaFolha[] }): RelatorioDoc {
  const nao = b.linhas.filter(x => !x.preencheu)
  const sim = b.linhas.filter(x => x.preencheu)
  const conferir = sim.filter(x => x.resumo.semSaida || x.resumo.semRelatorio)
  const dias = sim.reduce((t, x) => t + x.resumo.diasTrabalhados, 0)
  const quando = b.ate ? `${nomeDoMes(b.mes)}, do dia 1 até ${dataBR(b.ate)}` : `${nomeDoMes(b.mes)} inteiro (fechamento antes do pagamento do dia 8)`

  const secoes: Secao[] = [
    {
      id: 'nao',
      titulo: 'Não preencheram',
      nota: `Vínculos valendo no mês sem nenhum registro. ${quando[0].toUpperCase()}${quando.slice(1)}.`,
      colunas: [
        { chave: 'pessoa', rotulo: 'Colaborador' },
        { chave: 'cliente', rotulo: 'Cliente' },
        { chave: 'contrato', rotulo: 'Contrato' },
        { chave: 'recebe', rotulo: 'Recebe' },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: nao.map(x => ({
        tom: 'late' as Tom,
        celulas: { pessoa: txt(x.pessoa), cliente: txt(x.cliente), contrato: txt(contratoTexto(x.l)), recebe: txt(textoDia(x.datas)), situacao: txt('Não preencheu', { tom: 'late' }) },
      })),
      vazio: 'Todo mundo preencheu.',
    },
    {
      id: 'sim',
      titulo: 'Preencheram',
      nota: 'Mesma conta de Planilhas → Folha de ponto. Sem saída = registro sem horário de saída. Feriado sem registro é só informação, não é falta.',
      colunas: [
        { chave: 'pessoa', rotulo: 'Colaborador' },
        { chave: 'cliente', rotulo: 'Cliente' },
        { chave: 'contrato', rotulo: 'Contrato' },
        { chave: 'dias', rotulo: 'Dias', direita: true },
        { chave: 'faltas', rotulo: 'Faltas', direita: true },
        { chave: 'folgas', rotulo: 'Folgas', direita: true },
        { chave: 'extras', rotulo: 'Extras', direita: true },
        { chave: 'horas', rotulo: 'Horas', direita: true },
        { chave: 'ultimo', rotulo: 'Último registro', direita: true },
        { chave: 'recebe', rotulo: 'Recebe' },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: sim.map(x => {
        const pend = [x.resumo.semSaida && plural(x.resumo.semSaida, 'dia sem saída', 'dias sem saída'), x.resumo.semRelatorio && plural(x.resumo.semRelatorio, 'sem relatório', 'sem relatório')].filter(Boolean).join(' · ')
        const feriado = x.feriadosSemRegistro.length ? `Feriado ${x.feriadosSemRegistro.map(curto).join(', ')} sem registro` : ''
        const tom: Tom = pend ? 'attention' : 'done'
        return {
          tom,
          celulas: {
            pessoa: txt(x.pessoa), cliente: txt(x.cliente), contrato: txt(contratoTexto(x.l)),
            dias: num(x.resumo.diasTrabalhados), faltas: num(x.resumo.faltas), folgas: num(x.resumo.folgas), extras: num(x.resumo.extras),
            horas: x.resumo.minutos ? { texto: horasTexto(x.resumo.minutos), ordem: x.resumo.minutos, registro: true } : { texto: '—', ordem: 0 },
            ultimo: data(x.resumo.ultimo), recebe: txt(textoDia(x.datas)),
            situacao: txt([pend ? `Conferir: ${pend}` : 'Em dia', feriado].filter(Boolean).join(' · '), { tom }),
          },
        }
      }),
      totais: sim.length ? {
        dias: num(dias), faltas: num(sim.reduce((t, x) => t + x.resumo.faltas, 0)),
        folgas: num(sim.reduce((t, x) => t + x.resumo.folgas, 0)), extras: num(sim.reduce((t, x) => t + x.resumo.extras, 0)),
      } : undefined,
      vazio: 'Ninguém registrou nada ainda.',
    },
  ]
  const resumo: ItemResumo[] = [
    // Verde só quando todo mundo preencheu: "0 de 7" em verde parecia boa notícia
    { rotulo: 'Preencheram', valor: `${sim.length} de ${b.linhas.length}`, tom: b.linhas.length && !nao.length ? 'done' : undefined, dica: quando },
  ]
  if (nao.length) resumo.push({ rotulo: 'Não preencheram', valor: String(nao.length), tom: 'late' })
  if (conferir.length) resumo.push({ rotulo: 'Para conferir', valor: String(conferir.length), tom: 'attention', dica: 'Dia sem saída ou sem relatório' })
  resumo.push({ rotulo: 'Dias trabalhados', valor: String(dias) })
  return doc(b, 'folha-ponto', `Folha de ponto · ${nomeDoMes(b.mes)}`, resumo, secoes)
}

// ── 4. Fins de contrato ──────────────────────────────────────────────────────

export type VinculoFimRel = {
  pessoa: string; cliente: string; fim: string
  temporario: boolean
  /** o RH já registrou o encerramento (ended_at) */
  registrado: boolean
}
export type ClienteFimRel = { nome: string; fim: string }

const quandoTexto = (dias: number) =>
  dias < 0 ? `acabou há ${plural(-dias, 'dia', 'dias')}` : dias === 0 ? 'hoje é o último dia' : dias === 1 ? 'amanhã' : `em ${dias} dias`

export const JANELA_FIM_DIAS = 40

export function montarFinsDeContrato(b: Base & { vinculos: VinculoFimRel[]; clientes: ClienteFimRel[] }): RelatorioDoc {
  const dom = somaDias(b.seg, 6)
  const limite = somaDias(b.hoje, JANELA_FIM_DIAS)
  const desde = somaDias(b.seg, -7)
  const tomDoFim = (fim: string, dias: number): { texto: string; tom?: Tom } =>
    fim <= dom ? { texto: 'Acaba nesta semana', tom: 'today' } : dias <= 10 ? { texto: 'Acaba em até 10 dias', tom: 'attention' } : { texto: 'Acompanhar' }

  const proximos = b.vinculos.filter(v => v.fim >= b.hoje && v.fim <= limite).sort((x, y) => x.fim.localeCompare(y.fim) || x.pessoa.localeCompare(y.pessoa, 'pt-BR'))
  const passados = b.vinculos.filter(v => v.fim < b.hoje && v.fim >= desde).sort((x, y) => y.fim.localeCompare(x.fim))
  const clientes = b.clientes.filter(c => c.fim >= desde && c.fim <= limite).sort((x, y) => x.fim.localeCompare(y.fim))

  const colsVinculo: Coluna[] = [
    { chave: 'pessoa', rotulo: 'Colaborador' },
    { chave: 'cliente', rotulo: 'Cliente' },
    { chave: 'tipo', rotulo: 'Tipo' },
    { chave: 'fim', rotulo: 'Último dia', direita: true },
    { chave: 'quando', rotulo: 'Quando' },
    { chave: 'situacao', rotulo: 'Situação' },
  ]
  const linhaVinculo = (v: VinculoFimRel, passado: boolean): Linha => {
    const dias = diasAteFim(v.fim, b.hoje) ?? 0
    const s = passado ? { texto: 'Encerrado', tom: 'muted' as Tom } : v.registrado ? { texto: 'Encerramento já registrado', tom: 'muted' as Tom } : tomDoFim(v.fim, dias)
    return {
      tom: s.tom,
      celulas: {
        pessoa: txt(v.pessoa), cliente: txt(v.cliente), tipo: txt(v.temporario ? 'Temporário' : 'Contrato'),
        fim: data(v.fim), quando: { texto: quandoTexto(dias), ordem: dias }, situacao: txt(s.texto, { tom: s.tom }),
      },
    }
  }

  const secoes: Secao[] = [
    {
      id: 'proximos',
      titulo: `Acabam nos próximos ${JANELA_FIM_DIAS} dias`,
      nota: 'Último dia de trabalho do vínculo (o dia ainda conta). Só colaboradores ativos.',
      colunas: colsVinculo,
      linhas: proximos.map(v => linhaVinculo(v, false)),
      vazio: `Nenhum contrato acaba nos próximos ${JANELA_FIM_DIAS} dias.`,
    },
    {
      id: 'passados',
      titulo: 'Já acabaram',
      nota: `Último dia entre ${dataBR(desde)} e ontem.`,
      colunas: colsVinculo,
      linhas: passados.map(v => linhaVinculo(v, true)),
      vazio: `Nenhum contrato acabou desde ${dataBR(desde)}.`,
    },
    {
      id: 'clientes',
      titulo: 'Contratos de clientes',
      colunas: [
        { chave: 'cliente', rotulo: 'Cliente' },
        { chave: 'fim', rotulo: 'Fim do contrato', direita: true },
        { chave: 'quando', rotulo: 'Quando' },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: clientes.map(c => {
        const dias = diasAteFim(c.fim, b.hoje) ?? 0
        const s = c.fim < b.hoje ? { texto: 'Venceu', tom: 'late' as Tom } : tomDoFim(c.fim, dias)
        return { tom: s.tom, celulas: { cliente: txt(c.nome), fim: data(c.fim), quando: { texto: quandoTexto(dias), ordem: dias }, situacao: txt(s.texto, { tom: s.tom }) } }
      }),
      vazio: 'Nenhum contrato de cliente vencendo.',
    },
  ]
  const semana = proximos.filter(v => v.fim <= dom && !v.registrado).length
  const resumo: ItemResumo[] = []
  if (semana) resumo.push({ rotulo: 'Acabam nesta semana', valor: String(semana), tom: 'today' })
  resumo.push({ rotulo: `Próximos ${JANELA_FIM_DIAS} dias`, valor: String(proximos.length), dica: plural(proximos.filter(v => v.temporario).length, 'temporário', 'temporários') })
  if (passados.length) resumo.push({ rotulo: 'Já acabaram', valor: String(passados.length), dica: `desde ${dataBR(desde)}`, tom: 'muted' })
  if (clientes.length) resumo.push({ rotulo: 'Contratos de clientes', valor: String(clientes.length), tom: 'attention' })
  return doc(b, 'fins-contrato', 'Fins de contrato', resumo, secoes)
}

// ── 5. Auditoria GR (auditorias de fornecedores) ─────────────────────────────

const encerrada = (a: AuditoriaFornecedor) => ENCERRADOS.includes(a.status)
const nomeFase = (a: AuditoriaFornecedor) => FASES.find(f => f.chave === faseDe(a))?.nome ?? a.status
const local = (a: AuditoriaFornecedor) => [a.planta || a.unidade_grsa, [a.cidade, a.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ')

/** Parada há mais de 20 dias = vermelho; mais de 7 = conferir (mesma régua do PDF da GR) */
export const PARADA_ATENCAO = 7
export const PARADA_ATRASO = 20

export function montarAuditoriaGR(b: Base & { lista: AuditoriaFornecedor[] }): RelatorioDoc {
  const dom = somaDias(b.seg, 6)
  const abertas = b.lista.filter(a => !encerrada(a))
  const semana = abertas.filter(a => a.agendada_para && a.agendada_para >= b.seg && a.agendada_para <= dom)
    .sort((x, y) => (x.agendada_para! + (x.horario || '')).localeCompare(y.agendada_para! + (y.horario || '')))
  const naSemana = new Set(semana)
  const andamento = abertas.filter(a => a.status !== 'Concluída' && !naSemana.has(a))
    .map(a => ({ a, mv: ultimoMovimento(a, b.hoje) }))
    .sort((x, y) => (y.mv.dias ?? -1) - (x.mv.dias ?? -1) || x.a.fornecedor.localeCompare(y.a.fornecedor, 'pt-BR'))
  const validade = b.lista.filter(a => a.status === 'Concluída')
    .map(a => ({ a, av: avisoValidade(a.validade, b.hoje) }))
    .filter((x): x is { a: AuditoriaFornecedor; av: NonNullable<ReturnType<typeof avisoValidade>> } => !!x.av)
    .sort((x, y) => x.av.dias - y.av.dias)
  const receber = abertas.filter(a => (a.pagamento === 'Não pago' || a.pagamento === 'Aguardando comprovante') && totalOrcamento(a) > 0)
  const auditor = abertas.filter(a => a.auditor_pagamento !== 'Pago' && Number(a.valor_auditor) > 0)
  const parada = (dias: number | null): Tom | undefined => dias === null ? undefined : dias > PARADA_ATRASO ? 'late' : dias > PARADA_ATENCAO ? 'attention' : undefined

  const secoes: Secao[] = [
    {
      id: 'semana',
      titulo: 'Nesta semana',
      nota: 'Auditorias com data marcada de segunda a domingo.',
      colunas: [
        { chave: 'quando', rotulo: 'Data', direita: true },
        { chave: 'codigo', rotulo: 'Código' },
        { chave: 'fornecedor', rotulo: 'Fornecedor' },
        { chave: 'local', rotulo: 'Local' },
        { chave: 'auditor', rotulo: 'Auditor' },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: semana.map(a => {
        const tom: Tom = a.realizada_em ? 'done' : 'today'
        return {
          tom,
          celulas: {
            quando: { texto: `${dataBR(a.agendada_para)}${a.horario ? ' ' + a.horario.slice(0, 5) : ''}`, ordem: a.agendada_para! + (a.horario || ''), registro: true },
            codigo: txt(a.codigo), fornecedor: txt(a.fornecedor), local: txt(local(a)), auditor: txt(a.auditor || 'Sem auditor', { tom: a.auditor ? undefined : 'attention' }),
            situacao: txt(a.realizada_em ? 'Realizada' : a.status, { tom }),
          },
        }
      }),
      vazio: 'Nenhuma auditoria marcada para esta semana.',
    },
    {
      id: 'andamento',
      titulo: 'Em andamento',
      nota: `As mais paradas primeiro. Parada conta da última data informada na ficha. Mais de ${PARADA_ATENCAO} dias = conferir; mais de ${PARADA_ATRASO} = atrasada.`,
      colunas: [
        { chave: 'codigo', rotulo: 'Código' },
        { chave: 'fornecedor', rotulo: 'Fornecedor' },
        { chave: 'local', rotulo: 'Local' },
        { chave: 'fase', rotulo: 'Fase' },
        { chave: 'status', rotulo: 'Status' },
        { chave: 'parada', rotulo: 'Parada há', direita: true },
        { chave: 'proxima', rotulo: 'Próxima ação' },
      ],
      linhas: andamento.map(({ a, mv }) => {
        const tom = parada(mv.dias)
        return {
          tom,
          celulas: {
            codigo: txt(a.codigo), fornecedor: txt(a.fornecedor), local: txt(local(a)), fase: txt(nomeFase(a)), status: txt(a.status),
            parada: mv.dias === null ? { texto: '—', ordem: -1 } : { texto: plural(mv.dias, 'dia', 'dias'), ordem: mv.dias, tom },
            proxima: txt(mv.proxima ? `Marcada para ${dataBR(mv.proxima)}` : a.proxima_acao || ''),
          },
        }
      }),
      vazio: 'Nenhuma auditoria em andamento.',
    },
    {
      id: 'validade',
      titulo: 'Validade vencendo',
      nota: 'Concluídas cuja próxima auditoria vence em até 60 dias ou já venceu: hora de oferecer a renovação.',
      colunas: [
        { chave: 'codigo', rotulo: 'Código' },
        { chave: 'fornecedor', rotulo: 'Fornecedor' },
        { chave: 'local', rotulo: 'Local' },
        { chave: 'validade', rotulo: 'Validade', direita: true },
        { chave: 'situacao', rotulo: 'Situação' },
      ],
      linhas: validade.map(({ a, av }) => {
        const tom: Tom = av.tipo === 'vencida' ? 'late' : 'attention'
        const texto = av.tipo === 'vencida' ? `Vencida há ${plural(-av.dias, 'dia', 'dias')}` : av.dias === 0 ? 'Vence hoje' : `Vence em ${plural(av.dias, 'dia', 'dias')}`
        return { tom, celulas: { codigo: txt(a.codigo), fornecedor: txt(a.fornecedor), local: txt(local(a)), validade: data(a.validade), situacao: txt(texto, { tom }) } }
      }),
      vazio: 'Nenhuma validade vencendo nos próximos 60 dias.',
    },
    {
      id: 'receber',
      titulo: 'A receber',
      soChefia: true,
      colunas: [
        { chave: 'codigo', rotulo: 'Código' },
        { chave: 'fornecedor', rotulo: 'Fornecedor' },
        { chave: 'pagamento', rotulo: 'Pagamento' },
        { chave: 'valor', rotulo: 'Auditoria + deslocamento', direita: true, dinheiro: true },
      ],
      linhas: receber.map(a => ({ tom: 'attention' as Tom, celulas: { codigo: txt(a.codigo), fornecedor: txt(a.fornecedor), pagamento: txt(a.pagamento, { tom: 'attention' }), valor: dinheiro(totalOrcamento(a)) } })),
      totais: receber.length ? { valor: dinheiro(r2(receber.reduce((s, a) => s + totalOrcamento(a), 0))) } : undefined,
      vazio: 'Nada a receber.',
    },
    {
      id: 'auditor',
      titulo: 'Auditor a pagar',
      soChefia: true,
      colunas: [
        { chave: 'codigo', rotulo: 'Código' },
        { chave: 'fornecedor', rotulo: 'Fornecedor' },
        { chave: 'auditor', rotulo: 'Auditor' },
        { chave: 'realizada', rotulo: 'Realizada em', direita: true },
        { chave: 'valor', rotulo: 'Valor do auditor', direita: true, dinheiro: true },
      ],
      linhas: auditor.map(a => ({
        tom: a.realizada_em ? 'attention' as Tom : undefined,
        celulas: { codigo: txt(a.codigo), fornecedor: txt(a.fornecedor), auditor: txt(a.auditor || ''), realizada: data(a.realizada_em), valor: dinheiro(Number(a.valor_auditor) || 0) },
      })),
      totais: auditor.length ? { valor: dinheiro(r2(auditor.reduce((s, a) => s + (Number(a.valor_auditor) || 0), 0))) } : undefined,
      vazio: 'Nenhum auditor a pagar.',
    },
  ]
  const atrasadas = andamento.filter(x => (x.mv.dias ?? 0) > PARADA_ATRASO).length
  const resumo: ItemResumo[] = []
  if (semana.length) resumo.push({ rotulo: 'Nesta semana', valor: String(semana.length), tom: 'today' })
  resumo.push({ rotulo: 'Em andamento', valor: String(andamento.length) })
  if (atrasadas) resumo.push({ rotulo: `Paradas há mais de ${PARADA_ATRASO} dias`, valor: String(atrasadas), tom: 'late' })
  if (validade.length) resumo.push({ rotulo: 'Validade vencendo', valor: String(validade.length), tom: 'attention' })
  if (receber.length) resumo.push({ rotulo: 'A receber', valor: brl(r2(receber.reduce((s, a) => s + totalOrcamento(a), 0))), dinheiro: true })
  if (auditor.length) resumo.push({ rotulo: 'Auditor a pagar', valor: brl(r2(auditor.reduce((s, a) => s + (Number(a.valor_auditor) || 0), 0))), dinheiro: true })
  return doc(b, 'auditoria-gr', 'Auditoria GR', resumo, secoes)
}
