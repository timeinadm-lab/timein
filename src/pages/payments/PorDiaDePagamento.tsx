import { useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { FileSpreadsheet, FileDown, Copy, CheckCheck, Paperclip, Upload, Download, ChevronDown, HelpCircle } from 'lucide-react'
import { Fatos, Fato, Pill, Stamp } from '../../components/ui/kit'
import { supabase } from '../../lib/supabase'
import { formatCurrency, formatDate, hojeISO, corDoAvatar } from '../../lib/utils'
import { getSignedUrl } from '../../lib/storage'
import { extensaoDoArquivo, comprimirImagem } from '../../lib/imagem'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { agruparPorDia, totaisDoMes, limitesDoMes, mesCurto } from '../../lib/pagamentosPorDia'
import type { Lancamento, GrupoDia, ChaveDia } from '../../lib/pagamentosPorDia'
import type { FolhaRel, ReembolsoRel } from '../../lib/relatorioSaidas'
import type { AguardandoRH } from '../../lib/folhaDoMes'

// aguardando: ainda não pode pagar — o RH precisa lançar/conferir na Conferência
type Saida = Lancamento & { employee?: { full_name?: string } | null; comprovante_url?: string | null; aguardando?: { motivo: string; irPara: () => void }; partes?: AguardandoRH['partes'] }

/** Quem recebe no mês mas ainda depende do RH (montado em lib/folhaDoMes) */
export type { AguardandoRH }
type DadosBanco = { id: string; full_name?: string; cpf?: string | null; pix?: string | null; bank_name?: string | null; bank_agency?: string | null; bank_account?: string | null; bank_account_type?: string | null }

const DIA_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const textoBanco = (b?: DadosBanco | null) => b && (b.bank_name || b.bank_account)
  ? [b.bank_name, b.bank_agency ? `Ag ${b.bank_agency}` : null, b.bank_account ? `${b.bank_account_type === 'Poupança' ? 'CP' : 'CC'} ${b.bank_account}` : null].filter(Boolean).join(' · ')
  : ''

/**
 * Pagamentos por DIA: Dia 8, Dia 15, Dia 20 e Avulsos — pensado para quem
 * paga (o contador): cada dia com o total, quantos já foram pagos e a lista
 * com PIX e banco. Base: lançamentos com VENCIMENTO no mês.
 * Pedido do Gabriel (30/09 e 01/10/2026).
 */
export default function PorDiaDePagamento({ mes, nomeMes, aguardando, irParaConferir, irParaFolhaDe, reembolsos, folha }: {
  mes: string
  nomeMes: string
  aguardando: AguardandoRH[]      // quem ainda depende do RH (aparece no dia, sem botão de pagar)
  irParaConferir: (nome: string) => void
  irParaFolhaDe: (mes: string) => void   // abre a Folha de outro mês (o anterior, para a 2ª quinzena)
  reembolsos: ReembolsoRel[]
  folha: FolhaRel[]
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [escolhido, setEscolhido] = useState<ChaveDia | null>(null)
  const [gerando, setGerando] = useState<'' | 'excel' | 'pdf' | 'comprovantes'>('')
  // Só tela (11/12/2026): os 4 arquivos num botão "Baixar" e a explicação atrás do "?"
  const [menuBaixar, setMenuBaixar] = useState(false)
  const [verAjuda, setVerAjuda] = useState(false)
  const { inicio, fim } = limitesDoMes(mes)
  const hoje = hojeISO()

  // Chave começa com 'payments': qualquer "Marcar pago" da tela atualiza esta lista
  const { data: saidas = [], isLoading, error } = useQuery({
    queryKey: ['payments', 'vencimento', mes],
    queryFn: async () => {
      const { data, error } = await supabase.from('payments')
        .select('*, employee:employees(full_name)')
        .gte('due_date', inicio).lte('due_date', fim)
        .order('due_date')
      if (error) throw error
      return (data || []) as Saida[]
    },
  })
  // payments.client_id não tem chave estrangeira: nomes à parte
  const { data: clientes } = useQuery({
    queryKey: ['clientes-nomes'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, name')
      if (error) throw error // não guarda lista vazia por 5 minutos
      return new Map((data || []).map(c => [c.id as string, c.name as string]))
    },
    staleTime: 5 * 60_000,
  })
  // Dia 8 = 2ª quinzena da consultoria do mês ANTERIOR (visitas do dia 16 ao fim).
  // Só aparece aqui depois de lançada na folha daquele mês. Pergunta de 05/10/2026:
  // "por que só o Gabriel no dia 8?" — os outros ainda não tinham sido lançados.
  // Aqui: quem tem visita com valor de 16 ao fim do mês anterior e nenhum
  // lançamento vencendo no dia 8 deste mês.
  const [anoM, mesM] = mes.split('-').map(Number)
  const mesAnterior = mesM === 1 ? `${anoM - 1}-12` : `${anoM}-${String(mesM - 1).padStart(2, '0')}`
  const { data: semLancarDia8 = [] } = useQuery({
    queryKey: ['payments', 'dia8-faltando', mes],
    queryFn: async () => {
      const ini = `${mesAnterior}-16`, fimAnt = limitesDoMes(mesAnterior).fim
      const visitas: { employee_id: string; visit_rate: number | null }[] = []
      for (let de = 0; ; de += 1000) {
        const { data, error } = await supabase.from('nutritionist_visits').select('employee_id, visit_rate')
          .gte('visit_date', ini).lte('visit_date', fimAnt).gt('visit_rate', 0).not('check_in', 'is', null)
          .range(de, de + 999)
        if (error) throw error
        visitas.push(...(data || []))
        if (!data || data.length < 1000) break
      }
      const soma = new Map<string, number>()
      for (const v of visitas) soma.set(v.employee_id, (soma.get(v.employee_id) || 0) + (Number(v.visit_rate) || 0))
      if (!soma.size) return []
      const { data: lanc } = await supabase.from('payments').select('employee_id')
        .in('employee_id', [...soma.keys()]).eq('due_date', `${mes}-08`).neq('status', 'Cancelado')
      const lancados = new Set((lanc || []).map(x => x.employee_id))
      const faltam = [...soma.entries()].filter(([id]) => !lancados.has(id))
      if (!faltam.length) return []
      const { data: nomes } = await supabase.from('employees').select('id, full_name').in('id', faltam.map(([id]) => id))
      const nome = new Map((nomes || []).map(e => [e.id, e.full_name as string]))
      return faltam.map(([id, valor]) => ({ id, nome: nome.get(id) || '—', valor })).sort((a, b) => a.nome.localeCompare(b.nome))
    },
  })

  // Lista do dia = lançamentos + quem ainda depende do RH (igual à planilha do
  // contador: todo mundo do dia aparece). Quem depende do RH não tem "Pagar".
  const porPagamento = new Map(aguardando.filter(a => a.paymentId).map(a => [a.paymentId!, a]))
  const fimAnterior = formatDate(limitesDoMes(mesAnterior).fim).slice(0, 5)
  const saidasComRH: Saida[] = [
    ...saidas.map(p => {
      const a = porPagamento.get(p.id)
      return a && p.status === 'Pendente' ? { ...p, aguardando: { motivo: a.motivo, irPara: () => irParaConferir(a.nome) } } : p
    }),
    ...aguardando.filter(a => !a.paymentId && a.due_date.slice(0, 7) === mes).map(a => ({
      id: `rh-${a.linkId}`, description: a.motivo, amount: a.valor, due_date: a.due_date, status: 'Pendente', type: 'Aguardando',
      employee_id: a.employee_id, client_id: a.client_id, employee: { full_name: a.nome }, partes: a.partes,
      aguardando: { motivo: a.motivo, irPara: () => irParaConferir(a.nome) },
    })),
    ...semLancarDia8.map(x => ({
      id: `d8-${x.id}`, description: `Visitas de 16 a ${fimAnterior} · falta lançar`, amount: x.valor, due_date: `${mes}-08`, status: 'Pendente', type: 'Aguardando',
      employee_id: x.id, client_id: null, reference_month: mesAnterior, employee: { full_name: x.nome },
      partes: { salario: x.valor, ajuda: 0, reembolso: 0, adiantamento: 0 },
      aguardando: { motivo: `Visitas de 16 a ${fimAnterior} · falta lançar`, irPara: () => irParaFolhaDe(mesAnterior) },
    })),
  ]
  // CPF, PIX e banco de quem recebe no mês — o que o contador precisa para pagar
  const ids = Array.from(new Set(saidasComRH.map(s => s.employee_id).filter(Boolean) as string[])).sort()
  const { data: bancos } = useQuery({
    queryKey: ['dados-bancarios', ids.join(',')],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('employees')
        .select('id, full_name, cpf, pix, bank_name, bank_agency, bank_account, bank_account_type').in('id', ids)
      return new Map(((data || []) as DadosBanco[]).map(e => [e.id, e]))
    },
  })


  const pagarVarios = useMutation({
    mutationFn: async (idsPagar: string[]) => {
      // Só o que ainda está pendente: nunca muda a data de quem já estava pago
      const { error } = await supabase.from('payments')
        .update({ status: 'Pago', paid_at: new Date().toISOString() })
        .in('id', idsPagar).eq('status', 'Pendente')
      if (error) throw error
    },
    onSuccess: (_d, idsPagar) => {
      toast.success(idsPagar.length > 1 ? `${idsPagar.length} pagamentos marcados como pagos` : 'Marcado como pago!')
      qc.invalidateQueries({ queryKey: ['payments'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const grupos = agruparPorDia(saidasComRH, hoje) as GrupoDia<Saida>[]
  const esperandoRH = (g: GrupoDia<Saida>) => g.itens.filter(p => p.aguardando)
  const totalEsperando = grupos.reduce((t, g) => t + esperandoRH(g).reduce((s, p) => s + (Number(p.amount) || 0), 0), 0)
  const qtdEsperando = grupos.reduce((t, g) => t + esperandoRH(g).length, 0)
  const t = totaisDoMes(grupos)
  const pessoa = (p: Saida) => p.employee?.full_name || ''
  const cliente = (p: Lancamento) => (p.client_id && clientes?.get(p.client_id)) || ''
  const banco = (p: Lancamento) => (p.employee_id ? bancos?.get(p.employee_id) : undefined)

  // Dia aberto: o escolhido; senão o próximo dia de pagamento com algo a pagar;
  // senão o primeiro (8, 15, 20, avulsos) com algo pendente; senão o primeiro com lançamentos
  const proximo = grupos.find(g => g.chave !== 'avulso' && g.qtdPendentes > 0 && `${mes}-${g.chave.slice(1).padStart(2, '0')}` >= hoje)
    ?? grupos.find(g => g.qtdPendentes > 0) ?? grupos.find(g => g.itens.length > 0) ?? grupos[0]
  const aberto = grupos.find(g => g.chave === escolhido) ?? proximo
  const dataDoGrupo = (g: GrupoDia) => g.chave === 'avulso' ? null : `${mes}-${g.chave.slice(1).padStart(2, '0')}`

  const copiar = async (texto: string) => {
    try { await navigator.clipboard.writeText(texto); toast.success('Copiado') } catch { toast.error('Não consegui copiar') }
  }
  const pagar = async (p: Saida) => {
    if (await confirmar({
      titulo: `Confirmar pagamento de ${formatCurrency(Number(p.amount) || 0)}?`,
      texto: `${pessoa(p) || 'Sem colaborador'}${cliente(p) ? ` · ${cliente(p)}` : ''}\n${p.description || ''}`,
      confirmar: 'Sim, foi pago',
    })) pagarVarios.mutate([p.id])
  }
  const pagarTodos = async (g: GrupoDia<Saida>) => {
    const pend = g.itens.filter(p => p.status !== 'Pago' && !p.aguardando)
    if (!pend.length) return
    if (await confirmar({
      titulo: `Marcar ${pend.length} pagamento${pend.length > 1 ? 's' : ''} como pago${pend.length > 1 ? 's' : ''}?`,
      texto: `${g.titulo}${dataDoGrupo(g) ? ` (${formatDate(dataDoGrupo(g)!)})` : ''} — total ${formatCurrency(pend.reduce((s, p) => s + (Number(p.amount) || 0), 0))}.\nUse só depois que o banco confirmar todos.`,
      confirmar: 'Sim, todos foram pagos',
    })) pagarVarios.mutate(pend.map(p => p.id))
  }

  const baixarExcel = async () => {
    setGerando('excel')
    try {
      const { exportRelatorioSaidas } = await import('../../lib/relatorioSaidas')
      const { carregarAbertura } = await import('../../lib/planilhaPagamentosDados')
      // Abre cada lançamento em salário + ajuda + reembolso; e a ajuda das segundas
      const { abertura, ajudas } = await carregarAbertura(saidasComRH.filter(p => !p.aguardando), mes, fim)
      // Nome e PIX de quem só aparece na Ajuda de custo
      const faltam = [...new Set(ajudas.map(a => a.employee_id).filter(id => id && !bancos?.has(id)) as string[])]
      const extra = new Map<string, DadosBanco>()
      if (faltam.length) {
        const { data } = await supabase.from('employees').select('id, full_name, cpf, pix, bank_name, bank_agency, bank_account, bank_account_type').in('id', faltam)
        for (const e of (data || []) as DadosBanco[]) extra.set(e.id, e)
      }
      const dadosDe = (id: string | null) => (id ? bancos?.get(id) || extra.get(id) : undefined)
      await exportRelatorioSaidas({
        abertura, ajudas,
        nomePorId: id => dadosDe(id)?.full_name || '',
        pixPorId: id => dadosDe(id)?.pix || '',
        clientePorId: id => (id && clientes?.get(id)) || '',
        mes, nomeMes, grupos,
        nomePessoa: p => pessoa(p as Saida), nomeCliente: cliente,
        dadosBancarios: p => { const b = banco(p); return { cpf: b?.cpf || '', pix: b?.pix || '', banco: textoBanco(b) } },
        reembolsos, folha, mesFolha: nomeMes,
      })
      toast.success('Relatório baixado!')
    } catch (e) {
      toast.error('Não foi possível gerar o relatório: ' + (e as Error).message)
    } finally { setGerando('') }
  }
  // Planilha para pagar (19/10/2026): uma aba por dia, uma linha por pessoa
  // (salário, reembolso, ajuda, total em fórmula, observação) + aba com os
  // reembolsos. Entra quem ainda está "Aguardando RH" — não precisa lançar.
  // Só o .xlsx ("o zip não subia"); os comprovantes saem à parte num PDF único,
  // com o mesmo número de anexo da aba Comprovantes.
  const [progresso, setProgresso] = useState('')
  const dadosDaPlanilha = async () => {
    const { carregarAbertura } = await import('../../lib/planilhaPagamentosDados')
    const { juntarPorPessoa, ordenarComprovantes, comDetalheDosReembolsos, DIAS_PLANILHA } = await import('../../lib/planilhaParaPagar')
    type Item = import('../../lib/planilhaParaPagar').ItemPagar
    type Comp = import('../../lib/planilhaParaPagar').ComprovanteReembolso
    const lancados = grupos.flatMap(g => g.itens).filter(p => !p.id.startsWith('rh-') && !p.id.startsWith('d8-'))
    const { abertura } = await carregarAbertura(lancados, mes, fim)
    const itens: Item[] = grupos.flatMap(g => g.itens.map((p): Item => {
      const a = p.partes ?? abertura.get(p.id) ?? { salario: Number(p.amount) || 0, ajuda: 0, reembolso: 0, adiantamento: 0 }
      const pago = p.status === 'Pago'
      return {
        dia: g.chave, employee_id: p.employee_id || null, nome: pessoa(p) || p.description || 'Sem colaborador',
        salario: a.salario, ajuda: a.ajuda, reembolso: a.reembolso, adiantamento: a.adiantamento,
        mesTrabalhado: p.reference_month || (p.aguardando ? mes : null), pago,
        obs: [cliente(p),
          g.chave === 'avulso' ? `vence ${formatDate(p.due_date)}` : '',
          p.reference_month && p.reference_month !== mes ? `trabalho de ${mesCurto(p.reference_month)}` : '',
          pago ? `já pago${p.paid_at ? ` em ${formatDate(String(p.paid_at).slice(0, 10))}` : ''}` : p.aguardando ? `não lançado: ${p.aguardando.motivo}` : (p.description || ''),
        ].filter(Boolean),
      }
    }))
    const porDia = juntarPorPessoa(itens)

    // Comprovantes: os reembolsos aprovados de quem tem reembolso na planilha,
    // dos meses trabalhados daquele pagamento (menos os pagos na segunda)
    const pares: { emp: string; mes: string; dia: string; nome: string }[] = []
    for (const { chave, titulo } of DIAS_PLANILHA) for (const l of porDia.get(chave) || []) {
      if (l.reembolso > 0 && l.employee_id) for (const m of (l.meses.length ? l.meses : [mes])) pares.push({ emp: l.employee_id, mes: m, dia: titulo, nome: l.nome })
    }
    const comprovantes: Comp[] = []
    if (pares.length) {
      const { data: gastos, error: eG } = await supabase.from('employee_expenses')
        .select('*')   // inclui notes (o que a pessoa escreveu) e obs_rh
        .in('employee_id', [...new Set(pares.map(p => p.emp))]).in('reference_month', [...new Set(pares.map(p => p.mes))])
      if (eG) throw eG
      const validos = (gastos || []).filter(x => (x.status ?? 'aprovado') === 'aprovado' && !['Adiantamento', 'Ajuda de Custo'].includes(x.category as string))
      const naSegunda = new Set<string>()
      if (validos.length) {
        const { data: aj } = await supabase.from('ajudas_custo').select('expense_id').in('expense_id', validos.map(x => x.id))
        for (const x of aj || []) if (x.expense_id) naSegunda.add(x.expense_id as string)
      }
      for (const x of validos) {
        if (naSegunda.has(x.id)) continue
        const par = pares.find(p => p.emp === x.employee_id && p.mes === x.reference_month)
        if (!par) continue
        comprovantes.push({ employee_id: x.employee_id, nome: par.nome, dia: par.dia, descricao: x.description || x.category || 'Reembolso',
          data: String(x.created_at || '').slice(0, 10), valor: Number(x.amount) || 0, caminho: (x.receipt_url as string | null) || null,
          mes: x.reference_month as string, obs: (x.notes as string | null) || null, obsRh: (x.obs_rh as string | null) || null })
      }
    }
    // De que é cada reembolso (item, valor e o que a pessoa escreveu) vai na Observação
    const ordenados = ordenarComprovantes(comprovantes)
    return { porDia: comDetalheDosReembolsos(porDia, ordenados), comprovantes: ordenados }
  }

  const baixarPlanilhaPagar = async () => {
    setGerando('excel')
    try {
      const { porDia, comprovantes } = await dadosDaPlanilha()
      const { abasDaPlanilha } = await import('../../lib/planilhaParaPagar')
      const { numerarAnexos } = await import('../../lib/comprovantesPdf')
      const { baixarExcelBonito } = await import('../../lib/excelBonito')
      const pixDe = (id: string | null) => {
        const b = id ? bancos?.get(id) : undefined
        return b?.pix ? b.pix : textoBanco(b) ? `SEM PIX · ${textoBanco(b)}` : 'SEM PIX NO CADASTRO'
      }
      await baixarExcelBonito(`pagamentos_${mes}`, abasDaPlanilha(nomeMes, porDia, pixDe, comprovantes, numerarAnexos(comprovantes)))
      toast.success('Planilha baixada')
    } catch (e) {
      toast.error('Não foi possível gerar a planilha: ' + (e as Error).message)
    } finally { setGerando('') }
  }

  // Os comprovantes dos reembolsos da planilha, num PDF só (um por página, em ordem de nome)
  const baixarComprovantesPdf = async () => {
    setGerando('comprovantes')
    try {
      const { comprovantes } = await dadosDaPlanilha()
      if (!comprovantes.length) { toast('Nenhum reembolso nos pagamentos deste mês.'); return }
      const { gerarPdfComprovantes, baixarBlob } = await import('../../lib/comprovantesPdf')
      const blob = await gerarPdfComprovantes({
        titulo: 'Comprovantes dos reembolsos', periodo: nomeMes,
        itens: comprovantes.map(c => ({ pessoa: c.nome, descricao: c.descricao, valor: c.valor, data: c.data, caminho: c.caminho, extra: `Recebe no ${c.dia}`,
          obs: [c.obs?.trim(), c.obsRh?.trim() ? `RH: ${c.obsRh.trim()}` : ''].filter(Boolean).join(' · ') })),
        aoProgredir: setProgresso,
      })
      baixarBlob(blob, `comprovantes_${mes}.pdf`)
      toast.success(`PDF com ${comprovantes.filter(c => c.caminho).length} comprovante(s) baixado`)
    } catch (e) {
      toast.error('Não foi possível gerar os comprovantes: ' + (e as Error).message)
    } finally { setGerando(''); setProgresso('') }
  }

  const baixarLista = async (g: GrupoDia<Saida> | null) => {
    setGerando('pdf')
    try {
      const { gerarListaContador } = await import('../../lib/listaContadorPdf')
      const itens = g ? g.itens : grupos.flatMap(x => x.itens)
      const titulo = g ? `Pagamentos · ${g.titulo}${dataDoGrupo(g) ? ` · ${formatDate(dataDoGrupo(g)!)}` : ''}` : `Pagamentos · ${nomeMes}`
      const blob = await gerarListaContador(titulo, `Vencimento em ${nomeMes} · ${itens.length} lançamento(s)`, itens.map(p => {
        const b = banco(p)
        return {
          nome: pessoa(p) || p.description || 'Sem colaborador', cpf: b?.cpf, pix: b?.pix, banco: textoBanco(b),
          cliente: cliente(p), descricao: p.description, vencimento: p.due_date, valor: Number(p.amount) || 0, pago: p.status === 'Pago',
        }
      }))
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url
      a.download = `pagamentos_${mes}${g ? `_${g.chave === 'avulso' ? 'avulsos' : 'dia' + g.chave.slice(1)}` : ''}.pdf`
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) {
      toast.error('Não foi possível gerar a lista: ' + (e as Error).message)
    } finally { setGerando('') }
  }

  if (error) return <div className="notice notice-late">Não carregou: {(error as Error).message}</div>
  if (isLoading) return <p className="text-sm text-ink-500">Carregando…</p>

  const pctMes = t.total > 0 ? Math.round((t.pago / t.total) * 100) : 0

  return (
    <div className="space-y-5">
      {/* Total do mês numa faixa. "Atrasado" só aparece quando tem valor (aprovado pelo Gabriel, 11/12/2026) */}
      <Fatos>
        <Fato rotulo={`Sai em ${nomeMes}`} valor={formatCurrency(t.total)}
          dica={`${t.qtd} pagamento${t.qtd !== 1 ? 's' : ''} · ${pctMes}% já pago`} />
        <Fato rotulo="Já pago" valor={formatCurrency(t.pago)} tom="done" />
        <Fato rotulo="Falta pagar" valor={formatCurrency(t.pendente)} />
        {t.atrasado > 0 && <Fato rotulo="Atrasado" valor={formatCurrency(t.atrasado)} tom="late" />}
      </Fatos>

      {/* Quem depende do RH já está nos dias, sem botão de pagar. Os 4 arquivos num botão "Baixar" (mesmas funções) */}
      <div className="toolbar">
        <div className="min-w-0">
          {qtdEsperando > 0 && (
            <Pill tom="attention" className="whitespace-normal">{qtdEsperando} aguardando o RH conferir ({formatCurrency(totalEsperando)})</Pill>
          )}
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <button type="button" className="btn-icon" aria-label="Como funciona o vencimento" title="Como funciona o vencimento"
            aria-expanded={verAjuda} onClick={() => setVerAjuda(v => !v)}>
            <HelpCircle size={18} strokeWidth={1.75} />
          </button>
          <div className="relative">
            <button type="button" className="btn-secondary" aria-haspopup="menu" aria-expanded={menuBaixar}
              disabled={!!gerando} onClick={() => setMenuBaixar(v => !v)}>
              <Download size={16} strokeWidth={1.75} />{progresso ? `Baixando ${progresso}…` : gerando ? 'Gerando…' : 'Baixar'}
              <ChevronDown size={14} strokeWidth={1.75} className="text-ink-400" />
            </button>
            {menuBaixar && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMenuBaixar(false)} aria-hidden="true" />
                <div role="menu" className="absolute right-0 top-full mt-1 z-40 w-64 max-w-[calc(100vw-2rem)] card shadow-lift p-1">
                  <button type="button" role="menuitem" onClick={() => { setMenuBaixar(false); baixarPlanilhaPagar() }} disabled={!!gerando || !t.qtd}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm font-medium text-ink-800 hover:bg-ink-50 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Só a planilha (.xlsx): uma aba por dia com nome, PIX, salário, reembolso, ajuda de custo, total e observação. Entra também quem ainda não foi lançado.">
                    <FileSpreadsheet size={16} strokeWidth={1.75} className="text-ink-500 shrink-0" />{gerando === 'excel' ? 'Gerando…' : 'Planilha para pagar'}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMenuBaixar(false); baixarComprovantesPdf() }} disabled={!!gerando || !t.qtd}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm font-medium text-ink-800 hover:bg-ink-50 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Os comprovantes dos reembolsos num PDF só, um por página, em ordem de nome. O número do anexo é o mesmo da aba Comprovantes da planilha.">
                    <Paperclip size={16} strokeWidth={1.75} className="text-ink-500 shrink-0" />{progresso ? `Baixando ${progresso}…` : gerando === 'comprovantes' ? 'Gerando…' : 'Comprovantes (PDF)'}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMenuBaixar(false); baixarLista(null) }} disabled={!!gerando || !t.qtd}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm font-medium text-ink-800 hover:bg-ink-50 disabled:opacity-50 disabled:cursor-not-allowed">
                    <FileDown size={16} strokeWidth={1.75} className="text-ink-500 shrink-0" />{gerando === 'pdf' ? 'Gerando…' : 'Lista do contador'}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMenuBaixar(false); baixarExcel() }} disabled={!!gerando}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm font-medium text-ink-800 hover:bg-ink-50 disabled:opacity-50 disabled:cursor-not-allowed">
                    <FileSpreadsheet size={16} strokeWidth={1.75} className="text-ink-500 shrink-0" />{gerando === 'excel' ? 'Gerando…' : 'Planilha do mês'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* A explicação (antes ficava sempre aberta embaixo da lista) */}
      {verAjuda && (
        <div className="rounded-lg border border-line bg-white px-4 py-3 text-[13px] leading-5 text-ink-600 space-y-1">
          <p>Pelo vencimento: a 2ª quinzena da consultoria vence no dia 8 do mês seguinte ao trabalhado e aparece aqui com "trabalho de" o mês dela. Cancelados não entram.</p>
          <p>Aguardando o RH: eles já aparecem nos dias, mas só ficam liberados para pagar depois da conferência.</p>
        </div>
      )}

      {/* Os 4 dias lado a lado, todos com a mesma altura */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {grupos.map(g => {
          const ativo = aberto?.chave === g.chave
          const pagos = g.itens.length - g.qtdPendentes
          const pct = g.total > 0 ? Math.round((g.pago / g.total) * 100) : 0
          const tudoPago = g.itens.length > 0 && g.qtdPendentes === 0
          const data = dataDoGrupo(g)
          return (
            <button key={g.chave} type="button" onClick={() => setEscolhido(g.chave)} aria-pressed={ativo}
              className={`card p-3.5 md:p-4 text-left flex flex-col h-full ${ativo ? 'border-primary-700 bg-primary-50' : 'card-interactive'} ${g.itens.length === 0 ? 'opacity-60' : ''}`}>
              <span className="flex items-start justify-between gap-2 min-h-[22px]">
                <span className="text-[15px] leading-[22px] font-semibold text-ink-900">{g.titulo}</span>
                {tudoPago ? <Pill tom="done" className="text-xs">pago</Pill>
                  : g.atrasado > 0 ? <Pill tom="late" className="mt-0.5">atrasado</Pill>
                  : data && data === hoje ? <Pill tom="today" className="text-xs">hoje</Pill> : null}
              </span>
              <span className="text-xs text-ink-500">{data ? `${DIA_SEMANA[new Date(data + 'T12:00:00').getDay()]}, ${formatDate(data)}` : 'outros dias'}</span>
              <span className="mt-3 text-lg font-semibold text-ink-900 tnum leading-none">{formatCurrency(g.total)}</span>
              <span className="block h-1 rounded-full bg-ink-100 overflow-hidden mt-2.5">
                <span className="block h-1 rounded-full bg-primary-700" style={{ width: `${pct}%` }} />
              </span>
              <span className="text-xs text-ink-500 mt-1.5">{g.itens.length === 0 ? 'nada neste dia' : `${pagos} de ${g.itens.length} pago${g.itens.length > 1 ? 's' : ''}`}</span>
              {esperandoRH(g).length > 0 && <Pill tom="attention" className="text-xs mt-1">{esperandoRH(g).length} aguardando RH</Pill>}
            </button>
          )
        })}
      </div>

      {/* Lista do dia escolhido */}
      {aberto && (
        <section className="card overflow-hidden">
          <div className="card-head">
            <div className="min-w-0">
              <h2 className="text-[15px] leading-[22px] font-semibold text-ink-900">
                {aberto.titulo}
                {dataDoGrupo(aberto) && <span className="text-sm font-normal text-ink-500"> · {DIA_SEMANA[new Date(dataDoGrupo(aberto)! + 'T12:00:00').getDay()]}, {formatDate(dataDoGrupo(aberto)!)}</span>}
              </h2>
              <p className="text-xs text-ink-500 mt-0.5">
                {aberto.itens.length} pagamento{aberto.itens.length !== 1 ? 's' : ''}
                {aberto.pendente > 0 && <> · falta pagar <strong className="text-ink-800 tnum">{formatCurrency(aberto.pendente)}</strong></>}
                {aberto.pago > 0 && <> · pago <span className="text-primary-700 tnum">{formatCurrency(aberto.pago)}</span></>}
              </p>
            </div>
            {aberto.itens.length > 0 && (
              <div className="flex gap-2 flex-wrap">
                <button className="btn-secondary btn-sm" disabled={!!gerando} onClick={() => baixarLista(aberto)}><FileDown size={14} strokeWidth={1.75} />Lista deste dia</button>
                {aberto.itens.filter(p => p.status !== 'Pago' && !p.aguardando).length > 1 && (
                  <button className="btn-secondary btn-sm" disabled={pagarVarios.isPending} onClick={() => pagarTodos(aberto)}><CheckCheck size={14} strokeWidth={1.75} />Pagar todos</button>
                )}
              </div>
            )}
          </div>
          {aberto.itens.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-ink-500">Nada com vencimento {aberto.chave === 'avulso' ? 'em outros dias' : 'neste dia'}.</p>
          ) : (
            <div className="md:overflow-x-auto">
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Colaborador</th>
                    <th>PIX / conta</th>
                    <th className="num">Valor</th>
                    <th className="actions">Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {aberto.itens.map(p => {
                    const pago = p.status === 'Pago'
                    const atrasado = !pago && !p.aguardando && p.due_date < hoje
                    const nome = pessoa(p)
                    const b = banco(p)
                    const contaBanco = textoBanco(b)
                    return (
                      <tr key={p.id} className={pago ? 'row-done' : atrasado ? 'row-late' : ''}>
                        <td data-label="">
                          <div className="min-w-0">
                            {nome && p.employee_id ? (
                              <button className="font-semibold text-ink-900 hover:underline text-left" title="Abrir a jornada"
                                onClick={() => navigate(`/jornada?pessoa=${p.employee_id}&mes=${p.reference_month || mes}`)}>{nome}</button>
                            ) : <p className="font-semibold text-ink-900">{p.description}</p>}
                            <p className="text-xs font-normal text-ink-500">
                              {[cliente(p), aberto.chave === 'avulso' ? `vence ${formatDate(p.due_date)}` : null,
                                p.reference_month && p.reference_month !== mes ? `trabalho de ${mesCurto(p.reference_month)}` : null,
                                nome ? p.description : p.category].filter(Boolean).join(' · ')}
                            </p>
                          </div>
                        </td>
                        {/* O que o contador precisa para pagar */}
                        <td data-label="PIX / conta">
                          <div className="min-w-0">
                            {(b?.pix || contaBanco) ? (
                              <div className="flex flex-wrap items-center justify-end md:justify-start gap-x-3 gap-y-1">
                                {b?.pix && (
                                  <button onClick={() => copiar(b.pix!)} className="inline-flex items-center gap-1 text-xs font-medium text-primary-800 bg-primary-50 rounded px-1.5 py-0.5 hover:bg-primary-100 break-all text-left" title="Copiar a chave PIX">
                                    PIX {b.pix} <Copy size={11} className="shrink-0" />
                                  </button>
                                )}
                                {contaBanco && <span className="text-xs text-ink-500">{contaBanco}</span>}
                              </div>
                            ) : nome ? <span className="text-xs text-amber-700">Sem PIX e sem conta no cadastro</span> : null}
                          </div>
                        </td>
                        <td data-label="Valor" className="num">
                          {p.aguardando
                            ? <span className="stamp stamp-plain text-ink-400">{formatCurrency(Number(p.amount) || 0)}</span>
                            : <Stamp>{formatCurrency(Number(p.amount) || 0)}</Stamp>}
                        </td>
                        <td data-label="Situação" className="actions">
                          <div className="inline-flex flex-col items-end gap-1">
                            {pago
                              ? <><Pill tom="done" className="text-xs">pago{p.paid_at ? ` ${formatDate(String(p.paid_at).slice(0, 10))}` : ''}</Pill>
                                  <Comprovante p={p} /></>
                              : p.aguardando
                              ? <button className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-amber-50" onClick={p.aguardando.irPara}
                                  title={p.aguardando.motivo}><Pill tom="attention" className="text-xs">Aguardando RH →</Pill></button>
                              : <button className={`btn-sm ${atrasado ? 'btn-danger' : 'btn-primary'}`} disabled={pagarVarios.isPending} onClick={() => pagar(p)}>{atrasado ? 'Pagar (atrasado)' : 'Pagar'}</button>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

/** Comprovante do pagamento, na própria linha (antes era uma aba separada) */
function Comprovante({ p }: { p: Saida }) {
  const qc = useQueryClient()
  const ref = useRef<HTMLInputElement>(null)
  const [enviando, setEnviando] = useState(false)
  if (!('comprovante_url' in p)) return null   // sem a migração 083
  const anexar = async (arq: File | undefined) => {
    if (!arq) return
    setEnviando(true)
    try {
      const file = arq.type.startsWith('image/') ? await comprimirImagem(arq) : arq
      const caminho = `comprovantes/pagamentos/${p.id}_${Date.now()}.${extensaoDoArquivo(file)}`
      const { error } = await supabase.storage.from('arquivos').upload(caminho, file, { upsert: false, contentType: file.type || undefined })
      if (error) throw error
      const { error: e2 } = await supabase.from('payments').update({ comprovante_url: caminho }).eq('id', p.id)
      if (e2) throw e2
      toast.success('Comprovante anexado'); qc.invalidateQueries({ queryKey: ['payments'] })
    } catch (e) { toast.error('Não anexou: ' + (e as Error).message) } finally { setEnviando(false); if (ref.current) ref.current.value = '' }
  }
  const ver = async () => { const u = await getSignedUrl(p.comprovante_url!, 'arquivos'); if (u) window.open(u, '_blank') }
  return (
    <>
      {p.comprovante_url
        ? <button className="text-xs font-medium text-primary-700 inline-flex items-center gap-1 hover:underline" onClick={ver}><Paperclip size={12} strokeWidth={1.75} />comprovante</button>
        : <button className="text-xs text-ink-500 inline-flex items-center gap-1 hover:text-primary-700" disabled={enviando} onClick={() => ref.current?.click()}>
            <Upload size={12} strokeWidth={1.75} />{enviando ? 'enviando…' : 'anexar comprovante'}</button>}
      <input ref={ref} type="file" accept="image/*,application/pdf" className="hidden" onChange={e => anexar(e.target.files?.[0])} />
    </>
  )
}
