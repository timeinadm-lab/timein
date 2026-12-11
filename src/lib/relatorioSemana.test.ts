// Testes dos relatórios da semana (10/12/2026). Rodar: npm run testes
import {
  segundaDaSemana, periodoDaSemana, mesDaFolha, montarPagamentos, montarAjudaCusto,
  montarFolhaDePonto, montarFinsDeContrato, montarAuditoriaGR,
} from './relatorioSemana'
import type { LancamentoRel, VinculoFimRel } from './relatorioSemana'
import { paraPublico, renderizarRelatorio } from './relatorioHtml'
import type { RelatorioDoc } from './relatorioHtml'
import type { AjudaPlanilha } from './planilhaAjudaCusto'
import type { AuditoriaFornecedor } from './auditoriasFornecedores'
import { linhasDaFolha } from './folhaDePonto'
import type { LinhaFolha, VinculoFolha, RegistroFolha } from './folhaDePonto'

let falhas = 0
const ok = (cond: boolean, nome: string) => { if (!cond) { falhas++; console.error('FALHOU:', nome) } }
const n = (s: string) => s.replace(/ /g, ' ')
const kpi = (d: RelatorioDoc, rotulo: string) => d.resumo.find(r => r.rotulo === rotulo)
const sec = (d: RelatorioDoc, id: string) => d.secoes.find(s => s.id === id)
const base = { seg: '2026-12-07', hoje: '2026-12-10', geradoEm: 'quinta, 10/12/2026 às 08:00' }

// ── Datas ────────────────────────────────────────────────────────────────
ok(segundaDaSemana('2026-12-10') === '2026-12-07', 'quinta → segunda da semana')
ok(segundaDaSemana('2026-12-13') === '2026-12-07', 'domingo é o fim da semana, não o começo')
ok(segundaDaSemana('2026-12-07') === '2026-12-07', 'segunda → ela mesma')
ok(segundaDaSemana('2027-01-01') === '2026-12-28', 'semana que vira o ano')
ok(periodoDaSemana('2026-12-07') === '07 a 13 de dezembro de 2026', 'período no mesmo mês')
ok(periodoDaSemana('2026-11-30') === '30 de novembro a 06 de dezembro de 2026', 'período entre meses')
ok(periodoDaSemana('2026-12-28') === '28 de dezembro de 2026 a 03 de janeiro de 2027', 'período entre anos')
ok(JSON.stringify(mesDaFolha('2026-12-07')) === JSON.stringify({ mes: '2026-11', ate: null }), '1ª segunda do mês: folha do mês passado inteiro')
ok(JSON.stringify(mesDaFolha('2026-12-14')) === JSON.stringify({ mes: '2026-12', ate: '2026-12-13' }), 'outras segundas: mês atual até domingo')
ok(mesDaFolha('2027-01-04').mes === '2026-12', 'janeiro olha dezembro')

// ── Pagamentos ───────────────────────────────────────────────────────────
const lanc = (id: string, due_date: string, amount: number, status: string, extra: Partial<LancamentoRel> = {}): LancamentoRel =>
  ({ id, due_date, amount, status, pessoa: 'Pessoa ' + id, description: 'Salário', ...extra })
const pg = montarPagamentos({
  ...base, mes: '2026-12',
  lancamentos: [
    lanc('A', '2026-12-08', 100, 'Pago'),
    lanc('B', '2026-12-08', 200, 'Pendente'),
    lanc('C', '2026-12-15', 300, 'Pendente'),
    lanc('D', '2026-12-11', 50, 'Pendente'),
    lanc('E', '2026-12-08', 70, 'Pendente', { aguardando: true }),
    lanc('F', '2026-12-20', 999, 'Cancelado'),
  ],
  atrasadosAntes: [lanc('G', '2026-11-20', 40, 'Pendente')],
})
ok(n(kpi(pg, 'Sai em dezembro')!.valor) === 'R$ 720,00', 'sai no mês = tudo menos o cancelado, com quem aguarda o RH (igual à tela Pagar)')
ok(n(kpi(pg, 'Já pago')!.valor) === 'R$ 100,00', 'já pago')
ok(n(kpi(pg, 'Atrasado no mês')!.valor) === 'R$ 200,00', 'atrasado não conta quem falta lançar')
ok(n(kpi(pg, 'Vence nesta semana')!.valor) === 'R$ 50,00', 'vence nesta semana (de hoje a domingo)')
ok(n(kpi(pg, 'Aguardando RH')!.valor) === 'R$ 70,00' && kpi(pg, 'Aguardando RH')!.dica === '1 pagamento', 'aguardando o RH: valor e quantos (igual ao aviso da tela)')
ok(n(kpi(pg, 'Atrasado de antes')!.valor) === 'R$ 40,00', 'atrasados de meses anteriores')
ok(pg.secoes.map(s => s.id).join(',') === 'antes,d8,d15,avulso', 'seções: atrasados de antes, dia 8, 15, avulsos (dia 20 só tinha cancelado)')
ok(n(sec(pg, 'd8')!.totais!.valor.texto) === 'R$ 370,00', 'total do dia 8')
const sitD8 = sec(pg, 'd8')!.linhas.map(l => l.celulas.situacao.texto)
ok(sitD8.includes('Atrasado desde 08/12') && sitD8.includes('Aguardando RH') && sitD8.includes('Pago'), 'situações do dia 8')
ok(sec(pg, 'avulso')!.linhas[0].tom === 'today', 'avulso desta semana fica "nesta semana"')
ok(!JSON.stringify(pg).includes('999'), 'cancelado não aparece')

// ── Ajuda de custo ───────────────────────────────────────────────────────
const aj = (id: string, emp: string, valor: number, status: string, extra: Partial<AjudaPlanilha> = {}): AjudaPlanilha =>
  ({ id, employee_id: emp, client_id: 'c1', periodo: 'semana', inicio: '2026-12-07', fim: '2026-12-13', tipo: 'Outro', descricao: null, valor, status, pago_em: null, ...extra })
const ajudas = [
  aj('1', 'e1', 150, 'Pendente', { link_id: 'l1' }),
  aj('2', 'e1', 40, 'Pago', { expense_id: 'x1', tipo: 'Reembolso', descricao: 'Uber' }),
  aj('3', 'e2', 150, 'Pago', { link_id: 'l2' }),
  aj('4', 'e3', 0, 'Pendente', { link_id: 'l3' }),
  aj('5', 'e1', 150, 'Pendente', { link_id: 'l1', inicio: '2026-11-30', fim: '2026-12-06' }),
]
const nomes: Record<string, string> = { e1: 'Ana', e2: 'Bruno', e3: 'Carla' }
const ajArgs = { ajudas, nome: (id: string | null) => nomes[id || ''] || '', cliente: () => 'Cliente Um', pix: (id: string | null) => (id === 'e1' ? 'ana@pix' : ''), reembolsos: [{ pessoa: 'Dani', cliente: 'Cliente Um', descricao: 'Estacionamento', valor: 25, mes: '2026-12', enviadoEm: '2026-12-09' }] }
const ac = montarAjudaCusto({ ...base, hoje: '2026-12-07', ...ajArgs })
const semana = sec(ac, 'semana')!
ok(semana.linhas.length === 2, 'só quem tem valor na semana (sem a semana anterior e sem valor zero)')
ok(n(kpi(ac, 'Total da semana')!.valor) === 'R$ 340,00', 'total da semana')
ok(n(kpi(ac, 'Falta pagar')!.valor) === 'R$ 150,00' && kpi(ac, 'Falta pagar')!.tom === 'today', 'na segunda: falta pagar hoje')
ok(n(semana.linhas[0].celulas.situacao.texto) === 'Parcial · falta R$ 150,00', 'Ana: parcial')
ok(semana.linhas[1].celulas.pix.texto === 'Sem PIX' && semana.linhas[1].celulas.pix.tom === 'attention', 'sem PIX fica para conferir')
ok(kpi(ac, 'Reembolsos para analisar')!.valor === '1', 'reembolsos para analisar')
const acQuinta = montarAjudaCusto({ ...base, ...ajArgs })
ok(kpi(acQuinta, 'Falta pagar')!.tom === 'late', 'depois da segunda, o que não foi pago fica atrasado')

// ── Folha de ponto ───────────────────────────────────────────────────────
const resumo0 = { diasTrabalhados: 0, faltas: 0, folgas: 0, extras: 0, minutos: 0, semSaida: 0, semRelatorio: 0, primeiro: null, ultimo: null }
const v = (id: string, nome: string): VinculoFolha => ({ id, employee_id: id, client_id: 'c1', service_type: 'Consultoria', employee: { full_name: nome }, client: { name: 'Cliente Um' } })
const linhasF: LinhaFolha[] = [
  { l: v('a', 'Ana'), rs: [], resumo: { ...resumo0, diasTrabalhados: 5, minutos: 600, ultimo: '2026-11-28' }, datas: ['2026-11-20'], feriadosSemRegistro: [], pessoa: 'Ana', cliente: 'Cliente Um', preencheu: true },
  { l: v('b', 'Bia'), rs: [], resumo: { ...resumo0, diasTrabalhados: 3, semSaida: 1, ultimo: '2026-11-27' }, datas: ['2026-12-08'], feriadosSemRegistro: [], pessoa: 'Bia', cliente: 'Cliente Um', preencheu: true },
  { l: v('c', 'Caio'), rs: [], resumo: resumo0, datas: [], feriadosSemRegistro: [], pessoa: 'Caio', cliente: 'Cliente Um', preencheu: false },
]
const fp = montarFolhaDePonto({ ...base, mes: '2026-11', ate: null, linhas: linhasF })
ok(kpi(fp, 'Preencheram')!.valor === '2 de 3', 'preencheram 2 de 3')
ok(kpi(fp, 'Preencheram')!.tom === undefined, 'com gente sem preencher, o "preencheram" não fica verde')
ok(kpi(fp, 'Não preencheram')!.valor === '1' && sec(fp, 'nao')!.linhas[0].tom === 'late', 'não preencheu em vermelho')
ok(kpi(fp, 'Para conferir')!.valor === '1', 'dia sem saída fica para conferir')
ok(kpi(fp, 'Dias trabalhados')!.valor === '8', 'dias trabalhados somados')
ok(sec(fp, 'sim')!.linhas[0].celulas.horas.texto === '10h', 'horas no formato da planilha')
// A conta da folha (a mesma da tela): consultoria com registro preenche; sem registro, não
const regs: RegistroFolha[] = [{ employee_id: 'a', client_id: 'c1', visit_date: '2026-11-05', check_in: '08:00', check_out: '12:00' }]
const lf = linhasDaFolha({ vinculos: [v('a', 'Ana'), v('b', 'Bia')], regs, agenda: [], avisos: [], mes: '2026-11', ini: '2026-11-01', fim: '2026-11-30', hoje: '2026-12-07' })
ok(lf.length === 2 && lf[0].pessoa === 'Ana' && lf[0].preencheu && !lf[1].preencheu, 'linhasDaFolha: quem preencheu vem primeiro')
ok(lf[0].resumo.diasTrabalhados === 1, 'linhasDaFolha: um dia trabalhado')

// ── Fins de contrato ─────────────────────────────────────────────────────
const vf = (pessoa: string, fim: string, extra: Partial<VinculoFimRel> = {}): VinculoFimRel => ({ pessoa, cliente: 'Cliente Um', fim, temporario: false, registrado: false, ...extra })
const fc = montarFinsDeContrato({
  ...base,
  vinculos: [
    vf('A', '2026-12-12'), vf('B', '2026-12-18', { temporario: true }), vf('C', '2027-01-10'), vf('D', '2027-02-01'),
    vf('E', '2026-12-03'), vf('F', '2026-11-20'), vf('G', '2026-12-11', { registrado: true }),
  ],
  clientes: [{ nome: 'Cliente X', fim: '2026-12-31' }, { nome: 'Cliente Y', fim: '2027-06-01' }],
})
const prox = sec(fc, 'proximos')!.linhas
ok(prox.map(l => l.celulas.pessoa.texto).join(',') === 'G,A,B,C', 'próximos 40 dias, por data (sem o de fevereiro)')
ok(prox[1].tom === 'today' && prox[2].tom === 'attention' && prox[3].tom === undefined, 'nesta semana / até 10 dias / acompanhar')
ok(prox[0].tom === 'muted' && prox[0].celulas.situacao.texto === 'Encerramento já registrado', 'encerramento já registrado fica cinza')
ok(prox[1].celulas.quando.texto === 'em 2 dias' && prox[2].celulas.quando.texto === 'em 8 dias', 'quanto falta')
ok(sec(fc, 'passados')!.linhas.map(l => l.celulas.pessoa.texto).join(',') === 'E', 'já acabou (desde a segunda anterior)')
ok(kpi(fc, 'Acabam nesta semana')!.valor === '1', 'acabam nesta semana sem contar o já registrado')
ok(sec(fc, 'clientes')!.linhas.length === 1, 'contrato de cliente dentro da janela')

// ── Auditoria GR ─────────────────────────────────────────────────────────
const af = (x: Partial<AuditoriaFornecedor>): AuditoriaFornecedor => ({
  codigo: 'X', fornecedor: 'F', planta: null, status: 'Em elaboração de orçamento', proxima_acao: null, cnpj: null, categoria: null, produtos: null, tipo: null,
  cidade: null, uf: null, endereco: null, contato: null, email: null, telefone: null, comprador: null, unidade_grsa: null, cr: null, responsavel_pagamento: null,
  valor_auditoria: null, deslocamento: null, cidade_polo: null, orcamento_enviado_em: null, aprovado_em: null, pagamento: 'Não se aplica', pago_em: null,
  comprovante_enviado: false, comprovante_recebido_em: null, agendada_para: null, horario: null, realizada_em: null, auditor: null, nota: null, resultado: null, validade: null,
  ...x,
})
const gr = montarAuditoriaGR({
  ...base,
  lista: [
    af({ codigo: 'A1', fornecedor: 'Laticínio Sul', status: 'Agendada', agendada_para: '2026-12-09', horario: '09:30:00', auditor: 'Rui', valor_auditor: 300, cidade: 'Lages', uf: 'SC' }),
    af({ codigo: 'A2', fornecedor: 'Frigorífico Norte', status: 'Aguardando aprovação', orcamento_enviado_em: '2026-11-01', pagamento: 'Não pago', valor_auditoria: 1000, deslocamento: 200 }),
    af({ codigo: 'A3', fornecedor: 'Padaria Leste', status: 'Concluída', validade: '2027-01-15', realizada_em: '2025-01-15' }),
    af({ codigo: 'A4', fornecedor: 'Cancelado SA', status: 'Cancelada', pagamento: 'Não pago', valor_auditoria: 500 }),
  ],
})
ok(sec(gr, 'semana')!.linhas[0].celulas.quando.texto === '09/12/2026 09:30', 'agendada nesta semana com horário de parede')
ok(sec(gr, 'andamento')!.linhas[0].tom === 'late' && sec(gr, 'andamento')!.linhas[0].celulas.parada.texto === '39 dias', 'parada há 39 dias = atrasada')
ok(sec(gr, 'validade')!.linhas[0].celulas.situacao.texto === 'Vence em 36 dias', 'validade vencendo')
ok(n(kpi(gr, 'A receber')!.valor) === 'R$ 1.200,00', 'a receber = auditoria + deslocamento, sem a cancelada')
ok(n(kpi(gr, 'Auditor a pagar')!.valor) === 'R$ 300,00', 'auditor a pagar')
const grEq = paraPublico(gr, 'equipe')
const htmlEq = renderizarRelatorio(grEq)
ok(!sec(grEq, 'receber') && !sec(grEq, 'auditor'), 'versão da equipe sem as seções de dinheiro')
ok(!/R\$/.test(htmlEq) && !htmlEq.includes('1.200') && !htmlEq.includes('300,00'), 'versão da equipe sem nenhum valor')
ok(htmlEq.includes('Laticínio Sul') && htmlEq.includes('Versão da equipe'), 'versão da equipe mostra a auditoria')

// ── Todos renderizam sem "undefined"/"NaN" ───────────────────────────────
for (const d of [pg, ac, fp, fc, gr, paraPublico(fp, 'equipe'), paraPublico(fc, 'equipe')]) {
  const html = renderizarRelatorio(d).replace(/<script>[\s\S]*<\/script>/, "")
  ok(!/undefined|NaN|\[object/.test(html), `${d.tipo}/${d.publico}: sem undefined/NaN no HTML`)
}

if (falhas) throw new Error(`${falhas} teste(s) falharam`)
console.log('relatorioSemana: ok')
