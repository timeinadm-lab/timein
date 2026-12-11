import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ChevronLeft, ChevronRight, ClipboardCheck, Camera, MessageSquare, X, Plus, CheckCircle2, Trash2, FileText } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, hojeISO } from '../../lib/utils'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { PageHeader, Pill } from '../../components/ui/kit'
import { EmptyState, SkeletonRows } from '../../components/ui/Skeleton'
import { comprimirImagem, extensaoDoArquivo, comNovaTentativa } from '../../lib/imagem'
import { resumoAuditoria, corDaFaixa, classificar } from '../../lib/auditoria'
import type { Faixa, Resposta } from '../../lib/auditoria'
import { CampoHora, horaAgora } from './CampoHora'
import RelatoriosVisita from '../../components/relatorio/RelatoriosVisita'
import type { ApiRelatorios } from '../../components/relatorio/RelatoriosVisita'
import { normalizarRelatorio } from '../../lib/relatorioVisita'
import type { LinhaRelatorio } from '../../lib/relatorioVisita'

/**
 * Aba "Qualidade" do portal (migração 082). Por enquanto: checklists
 * (auditorias). Depois entram relatórios, rotulagem e ficha técnica.
 * Tudo passa pelas funções portal_auditoria_* (conferem o token e o vínculo);
 * a nota final é calculada no banco. O PDF é gerado pelo escritório, na aba
 * Auditorias do sistema (o portal só envia foto, não lê).
 */

type Rpc = <T>(fn: string, args: Record<string, unknown>) => Promise<T>
type Cliente = { id: string; name: string }
type Modelo = { id: string; nome: string; perguntas: number }
type Linha = {
  id: string; titulo: string; data: string; status: 'rascunho' | 'finalizada'; nota: number | null; faixas: Faixa[]
  unidade: string | null; cliente: string | null; total: number; respondidas: number
}
type Aud = {
  id: string; titulo: string; data: string; status: 'rascunho' | 'finalizada'; nota: number | null; faixas: Faixa[]
  cliente: string | null; unidade: string | null; concessionaria: string | null; auditor_nome: string | null
  inicio: string | null; fim: string | null; observacoes: string | null
}
type Item = {
  id: string; grupo: string; secao: string | null; texto: string; peso: number; ordem: number
  resposta: Resposta | null; observacao: string | null; fotos: string[]; foto_obrigatoria: boolean
}
const faltaFoto = (i: Item) => i.foto_obrigatoria && (i.resposta === 'C' || i.resposta === 'NC') && i.fotos.length === 0
const corCss = (c: [number, number, number]) => `rgb(${c.join(',')})`

export default function PortalQualidade({ token, rpc, clientes }: { token: string; rpc: Rpc; clientes: Cliente[] }) {
  const [aberto, setAberto] = useState<string | null>(null)
  const [novo, setNovo] = useState(false)
  const qcTopo = useQueryClient()
  // Relatório de visita (migração 114, 20/11/2026): feito aqui, não mais no FoodChecker
  const [secao, setSecao] = useState<'checklists' | 'relatorios'>('checklists')
  // Ata aberta ocupa a tela toda: some o título e as abas (27/11/2026, "não está bem encaixado")
  const [ataAberta, setAtaAberta] = useState(false)
  const apiRelatorios = useMemo<ApiRelatorios>(() => ({
    carregar: async () => {
      const d = await rpc<{ relatorios: LinhaRelatorio[]; autor: { nome: string; email?: string; cargo?: string; cpf?: string } | null; logos: Record<string, string> }>('portal_relatorios', { p_token: token })
      return { relatorios: d?.relatorios || [], autor: d?.autor || { nome: '' }, logos: d?.logos || {} }
    },
    abrir: async id => normalizarRelatorio(await rpc<Record<string, unknown>>('portal_relatorio', { p_token: token, p_id: id })),
    salvar: async r => { await rpc('portal_relatorio_salvar', { p_token: token, p_dados: r }) },
    apagar: async id => { await rpc('portal_relatorio_apagar', { p_token: token, p_id: id }) },
    // Visita do ponto no mesmo cliente e dia (27/11/2026: só oferece mandar o PDF se ela existir)
    visitaDoDia: async r => {
      const m = await rpc<{ visits: { id: string; client_id: string; visit_date: string; report_url?: string | null; is_unavailable?: boolean }[] }>('portal_month', { p_token: token, p_month: r.data.slice(0, 7) })
      const v = (m?.visits || []).find(x => x.client_id === r.client_id && x.visit_date === r.data && !x.is_unavailable)
      return v ? { id: v.id, temRelatorio: !!v.report_url } : null
    },
    anexarNaVisita: async (visitaId, r) => {
      await rpc('portal_set_visit_file', { p_token: token, p_id: visitaId, p_field: 'report_url', p_url: r.pdf_url })
      qcTopo.invalidateQueries({ queryKey: ['portal-month'] })   // a folha já mostra o relatório
      qcTopo.invalidateQueries({ queryKey: ['portal-relatorios-ponto'] })
    },
  }), [token]) // eslint-disable-line react-hooks/exhaustive-deps
  const { data, isLoading, error } = useQuery({
    queryKey: ['portal-qualidade'],
    queryFn: () => rpc<{ modelos: Modelo[]; auditorias: Linha[] }>('portal_qualidade', { p_token: token }),
    retry: false,
  })
  useEffect(() => { window.scrollTo({ top: 0 }) }, [aberto])

  if (aberto) return <Preencher id={aberto} token={token} rpc={rpc} voltar={() => setAberto(null)} />

  const semMigracao = error && /portal_qualidade|function|schema cache/i.test((error as Error).message)
  const emAndamento = data?.auditorias.filter(a => a.status === 'rascunho') || []
  const feitas = data?.auditorias.filter(a => a.status === 'finalizada') || []

  return (
    <div className="space-y-5">
      {!(secao === 'relatorios' && ataAberta) && (
        <div className="space-y-3">
          <PageHeader title="Qualidade" />

          {/* As duas coisas que dá para fazer aqui */}
          <div className="tabbar" role="tablist">
            <button role="tab" aria-selected={secao === 'checklists'} className={`tab min-h-[44px] ${secao === 'checklists' ? 'tab-on' : ''}`} onClick={() => setSecao('checklists')}><ClipboardCheck size={16} strokeWidth={1.75} />Checklists</button>
            <button role="tab" aria-selected={secao === 'relatorios'} className={`tab min-h-[44px] ${secao === 'relatorios' ? 'tab-on' : ''}`} onClick={() => setSecao('relatorios')}><FileText size={16} strokeWidth={1.75} />Relatórios de visita</button>
          </div>
        </div>
      )}

      {secao === 'relatorios' ? <RelatoriosVisita api={apiRelatorios} clientes={clientes} chave="portal" aoAbrir={setAtaAberta} /> : semMigracao ? (
        <div className="notice">Os checklists ainda não foram liberados. Fale com o escritório.</div>
      ) : (
        <>
          <button className="btn-primary w-full h-12 text-[15px]" disabled={isLoading || !data} onClick={() => setNovo(true)}><Plus size={18} strokeWidth={2} />Novo checklist</button>

          {isLoading ? <SkeletonRows count={3} /> : (
            <>
              {emAndamento.length > 0 && <Lista titulo="Em andamento" linhas={emAndamento} abrir={setAberto} />}
              {feitas.length > 0 && <Lista titulo="Finalizados" linhas={feitas} abrir={setAberto} />}
              {!data?.auditorias.length && <EmptyState icon={ClipboardCheck} title="Você ainda não fez nenhum checklist." />}
            </>
          )}
        </>
      )}

      {novo && data && <NovoChecklist token={token} rpc={rpc} modelos={data.modelos} clientes={clientes}
        fechar={() => setNovo(false)} criado={id => { setNovo(false); setAberto(id) }} />}
    </div>
  )
}

function Lista({ titulo, linhas, abrir }: { titulo: string; linhas: Linha[]; abrir: (id: string) => void }) {
  return (
    <section className="card overflow-hidden">
      <div className="card-head">
        <h3 className="section-title">{titulo}</h3>
      </div>
      <div className="divide-y divide-line-soft">
        {linhas.map(a => {
          const c = classificar(a.nota, a.faixas)
          return (
            <button key={a.id} onClick={() => abrir(a.id)} className="w-full min-h-[60px] flex items-center gap-3 px-4 py-3 text-left hover:bg-ink-50 active:bg-ink-50 transition-colors">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-ink-900 line-clamp-2">{[a.cliente, a.unidade].filter(Boolean).join(' · ')}</p>
                <p className="text-[13px] text-ink-500">{a.titulo} · {formatDate(a.data)}</p>
                {a.status === 'rascunho' && (
                  <div className="mt-2 h-1.5 bg-ink-100 rounded-full overflow-hidden"><div className="h-full bg-primary-600 rounded-full" style={{ width: `${a.total ? (100 * a.respondidas) / a.total : 0}%` }} /></div>
                )}
              </div>
              {a.status === 'finalizada'
                ? <div className="text-right shrink-0"><p className="text-lg font-semibold tnum leading-6" style={{ color: corCss(corDaFaixa(c?.rotulo, a.faixas)) }}>{a.nota != null ? `${Math.round(a.nota)}%` : '–'}</p><p className="text-[11.5px] text-ink-500">{c?.rotulo}</p></div>
                : <span className="stamp stamp-plain text-ink-500 shrink-0">{a.respondidas}/{a.total}</span>}
              <ChevronRight size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
            </button>
          )
        })}
      </div>
    </section>
  )
}

// ── Começar um checklist ────────────────────────────────────────────────────
function NovoChecklist({ token, rpc, modelos, clientes, fechar, criado }: {
  token: string; rpc: Rpc; modelos: Modelo[]; clientes: Cliente[]; fechar: () => void; criado: (id: string) => void
}) {
  const [modelo, setModelo] = useState(modelos[0]?.id || '')
  const [cliente, setCliente] = useState(clientes.length === 1 ? clientes[0].id : '')
  const [unidade, setUnidade] = useState('')
  const [concessionaria, setConcessionaria] = useState('')
  const [data, setData] = useState(hojeISO())
  const [inicio, setInicio] = useState(horaAgora())
  const [fim, setFim] = useState('')
  const [salvando, setSalvando] = useState(false)
  const falta = !modelo ? 'Escolha o checklist.' : !cliente ? 'Escolha o cliente.' : !data ? 'Informe a data.' : !inicio ? 'Informe o horário de início.' : fim && fim <= inicio ? 'O horário final tem que ser depois do início.' : ''
  const criar = async () => {
    if (falta) { toast.error(falta); return }
    setSalvando(true)
    try {
      const id = await rpc<string>('portal_auditoria_criar', { p_token: token, p_payload: { modelo_id: modelo, client_id: cliente, unidade, concessionaria, data, inicio, fim } })
      criado(id)
    } catch { /* o rpc já avisou */ } finally { setSalvando(false) }
  }
  return (
    <div className="fixed inset-0 z-50 bg-ink-900/40 flex items-end sm:items-center justify-center animate-fade-in" onClick={fechar}>
      <div className="bg-white w-full max-w-lg rounded-t-xl sm:rounded-xl shadow-lift p-5 space-y-4 max-h-[92vh] overflow-y-auto" style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="section-title">Novo checklist</h3>
          <button onClick={fechar} className="btn-icon w-11 h-11 -mr-2.5" aria-label="Fechar"><X size={20} strokeWidth={1.75} /></button>
        </div>
        <div><label className="label">Checklist</label>
          <select className="input" value={modelo} onChange={e => setModelo(e.target.value)}>
            {modelos.map(m => <option key={m.id} value={m.id}>{m.nome} ({m.perguntas} perguntas)</option>)}
          </select></div>
        <div><label className="label">Cliente</label>
          <select className="input" value={cliente} onChange={e => setCliente(e.target.value)}>
            <option value="">Escolha…</option>
            {clientes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {!clientes.length && <p className="hint !text-amber-700">Você não tem cliente vinculado. Fale com o escritório.</p>}</div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label">Unidade / CD</label><input className="input" value={unidade} onChange={e => setUnidade(e.target.value)} placeholder="Ex.: MG01" /></div>
          <div><label className="label">Concessionária</label><input className="input" value={concessionaria} onChange={e => setConcessionaria(e.target.value)} placeholder="Ex.: Sodexo" /></div>
        </div>
        <div><label className="label">Data</label><input className="input" type="date" value={data} max={hojeISO()} onChange={e => setData(e.target.value)} /></div>
        <div className="flex gap-3">
          <CampoHora rotulo="Das" valor={inicio} onChange={setInicio} />
          <CampoHora rotulo="Às (opcional)" valor={fim} onChange={setFim} />
        </div>
        <p className="text-[13px] text-ink-500">Seu nome e e-mail entram sozinhos no relatório. Se deixar "Às" em branco, entra a hora em que você finalizar.</p>
        <div className="space-y-2">
          <button className="btn-primary w-full h-12 text-[15px]" disabled={salvando || !!falta} onClick={criar}>{salvando ? 'Criando…' : 'Começar'}</button>
          {falta && <p className="text-[13px] text-amber-700 text-center">{falta}</p>}
        </div>
      </div>
    </div>
  )
}

// ── Responder o checklist ───────────────────────────────────────────────────
function Preencher({ id, token, rpc, voltar }: { id: string; token: string; rpc: Rpc; voltar: () => void }) {
  const qc = useQueryClient()
  const { data, isLoading } = useQuery({
    queryKey: ['portal-auditoria', id],
    queryFn: () => rpc<{ auditoria: Aud; itens: Item[] }>('portal_auditoria_abrir', { p_token: token, p_id: id }),
  })
  const [aud, setAud] = useState<Aud | null>(null)
  const [itens, setItens] = useState<Item[]>([])
  useEffect(() => {
    if (data) { setAud(data.auditoria); setItens(data.itens.map(i => ({ ...i, peso: Number(i.peso), fotos: i.fotos || [] }))) }
  }, [data])
  const [filtro, setFiltro] = useState<'todas' | 'pendentes' | 'nc'>('todas')
  const [finalizando, setFinalizando] = useState(false)
  // Prévia das fotos tiradas agora (o portal envia, mas não consegue ler depois)
  const previas = useRef(new Map<string, string>())

  const resumo = useMemo(() => resumoAuditoria(itens, aud?.faixas), [itens, aud?.faixas])
  const semFoto = itens.filter(faltaFoto).length
  const fechada = aud?.status === 'finalizada'

  const salvarItem = async (itemId: string, mudar: Partial<Item>) => {
    setItens(l => l.map(i => i.id === itemId ? { ...i, ...mudar } : i))
    try { await rpc('portal_auditoria_responder', { p_token: token, p_item: itemId, p_payload: mudar }) } catch { qc.invalidateQueries({ queryKey: ['portal-auditoria', id] }) }
  }
  const salvarAud = async (mudar: Partial<Aud>) => {
    setAud(a => a ? { ...a, ...mudar } : a)
    try { await rpc('portal_auditoria_salvar', { p_token: token, p_id: id, p_payload: mudar }) } catch { /* rpc avisou */ }
  }
  const sair = () => { qc.invalidateQueries({ queryKey: ['portal-qualidade'] }); voltar() }

  const finalizar = async () => {
    if (semFoto > 0) { toast.error(`Falta foto em ${semFoto} pergunta(s).`); setFiltro('pendentes'); window.scrollTo({ top: 0 }); return }
    if (!(await confirmar({ titulo: 'Finalizar o checklist?', texto: `${resumo.pendentes ? `${resumo.pendentes} pergunta(s) sem resposta vão contar como não conformes. ` : ''}Nota ${resumo.nota}% · ${resumo.classificacao?.rotulo}. Depois de finalizar não dá para mudar.`, confirmar: 'Finalizar' }))) return
    setFinalizando(true)
    try {
      const nota = await rpc<number | null>('portal_auditoria_finalizar', { p_token: token, p_id: id })
      toast.success('Checklist finalizado!')
      setAud(a => a ? { ...a, status: 'finalizada', nota } : a)
      qc.invalidateQueries({ queryKey: ['portal-qualidade'] }); qc.invalidateQueries({ queryKey: ['portal-auditoria', id] })
      window.scrollTo({ top: 0 })
    } catch { /* rpc avisou */ } finally { setFinalizando(false) }
  }
  const excluir = async () => {
    if (!(await confirmar({ titulo: 'Excluir este checklist?', texto: 'Apaga as respostas. Não tem como desfazer.', confirmar: 'Excluir', perigo: true }))) return
    try { await rpc('portal_auditoria_excluir', { p_token: token, p_id: id }); toast.success('Checklist excluído'); sair() } catch { /* rpc avisou */ }
  }

  if (isLoading || !aud) return <SkeletonRows count={4} />

  const visiveis = itens.filter(i => filtro === 'todas' || (filtro === 'pendentes' ? !i.resposta || faltaFoto(i) : i.resposta === 'NC'))
  const blocos: { secao: string; lista: Item[] }[] = []
  for (const it of visiveis) {
    const nome = it.secao || it.grupo
    if (blocos.at(-1)?.secao !== nome) blocos.push({ secao: nome, lista: [] })
    blocos.at(-1)!.lista.push(it)
  }
  const respondidas = resumo.total - resumo.pendentes
  const notaFinal = fechada ? (aud.nota != null ? Math.round(aud.nota) : null) : resumo.nota
  const classe = classificar(notaFinal, aud.faixas)
  const cor = corCss(corDaFaixa(classe?.rotulo, aud.faixas))

  return (
    <div className="space-y-5">
      {/* Barra fixa no topo: dá para sair do checklist de qualquer ponto da lista
          (27/11/2026: "não tenho opção X para sair, tenho que atualizar a página").
          As respostas já ficam salvas a cada toque. */}
      <div className="sticky top-0 z-20 -mx-4 -mt-5 px-2 py-1.5 bg-white/95 backdrop-blur border-b border-line flex items-center gap-1">
        <button onClick={sair} className="h-11 pl-1 pr-3 rounded-lg flex items-center gap-1 text-sm font-semibold text-ink-700 hover:bg-ink-50 active:bg-ink-50"><ChevronLeft size={20} strokeWidth={1.75} />Checklists</button>
        <p className="flex-1 min-w-0 text-[13px] text-ink-500 truncate text-right">{aud.cliente || aud.titulo}</p>
        <button onClick={sair} aria-label="Sair do checklist" title="Sair (o que respondeu fica salvo)" className="btn-icon w-11 h-11"><X size={20} strokeWidth={1.75} /></button>
      </div>

      <section className="card p-4 space-y-4">
        <div>
          <h2 className="text-[17px] font-semibold text-ink-900 leading-snug">{[aud.cliente, aud.unidade].filter(Boolean).join(' · ')}</h2>
          <p className="text-[13px] text-ink-500 mt-0.5">{aud.titulo} · {formatDate(aud.data)}{aud.concessionaria ? ` · ${aud.concessionaria}` : ''}</p>
        </div>
        <div className="flex items-end justify-between gap-3 border-t border-line-soft pt-3">
          <div>
            <p className="lbl">{fechada ? 'Nota final' : 'Nota até agora'}</p>
            <p className="text-[30px] leading-9 font-semibold tnum" style={{ color: notaFinal == null ? undefined : cor }}>{notaFinal == null ? '–' : `${notaFinal}%`}</p>
          </div>
          <p className="text-sm font-semibold pb-1.5" style={{ color: cor }}>{classe?.rotulo || ''}</p>
        </div>
        {!fechada && (
          <div>
            <div className="flex justify-between gap-3 text-[12.5px] text-ink-500 mb-1.5 tnum"><span>{respondidas} de {resumo.total} respondidas</span><span>{resumo.conformes} C · {resumo.naoConformes} NC · {resumo.na} N/A</span></div>
            <div className="h-2 bg-ink-100 rounded-full overflow-hidden"><div className="h-2 bg-primary-600 rounded-full" style={{ width: `${resumo.total ? (100 * respondidas) / resumo.total : 0}%` }} /></div>
          </div>
        )}
        {fechada ? (
          <p className="flex items-start gap-2 rounded-lg bg-[#EAF2ED] px-3 py-2.5 text-[13px] leading-5 text-primary-800">
            <CheckCircle2 size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" />Finalizado. O escritório confere e gera o relatório em PDF para o cliente.
          </p>
        ) : (
          <>
            <div className="flex gap-3">
              <CampoHora rotulo="Das" valor={(aud.inicio || '').slice(0, 5)} onChange={v => salvarAud({ inicio: v || null })} />
              <CampoHora rotulo="Às" valor={(aud.fim || '').slice(0, 5)} onChange={v => salvarAud({ fim: v || null })} />
            </div>
            <textarea className="input" rows={2} placeholder="Observações gerais (saem no relatório)" aria-label="Observações gerais" defaultValue={aud.observacoes || ''}
              onBlur={e => e.target.value.trim() !== (aud.observacoes || '') && salvarAud({ observacoes: e.target.value.trim() || null })} />
          </>
        )}
      </section>

      {/* Filtro das perguntas (com a contagem de cada um) */}
      <div className="segmented grid grid-cols-3 w-full" role="group" aria-label="Filtrar perguntas">
        {([['todas', 'Todas', resumo.total], ['pendentes', 'Pendentes', resumo.pendentes + semFoto], ['nc', 'NC', resumo.naoConformes]] as const).map(([k, t, n]) => (
          <button key={k} aria-pressed={filtro === k} onClick={() => setFiltro(k)} className="!h-10 justify-center !text-[13.5px]">
            {t}<span className="seg-count">{n}</span>
          </button>
        ))}
      </div>

      {blocos.length === 0 ? <div className="card empty-state"><p className="empty-title">{filtro === 'pendentes' ? 'Nada pendente.' : 'Nada aqui.'}</p></div> : blocos.map(({ secao, lista }, k) => (
        <section key={secao + k} className="card overflow-hidden">
          {/* Cabeçalho da seção como o da tabela: rótulo verde em caixa-alta sobre régua dupla */}
          <h3 className="th !h-auto !whitespace-normal py-2.5 !px-4">{secao}</h3>
          <div className="divide-y divide-line-soft">
            {lista.map(it => <PerguntaPortal key={it.id} it={it} audId={id} bloqueada={fechada} previas={previas.current} salvar={m => salvarItem(it.id, m)} />)}
          </div>
        </section>
      ))}

      {!fechada && (
        <div className="space-y-1 pt-1">
          <button className="btn-primary w-full h-12 text-[15px]" disabled={finalizando} onClick={finalizar}><CheckCircle2 size={18} strokeWidth={1.75} />{finalizando ? 'Finalizando…' : 'Finalizar checklist'}</button>
          <button className="btn-ghost w-full h-11 !text-red-600 hover:!bg-red-50" onClick={excluir}><Trash2 size={16} strokeWidth={1.75} />Excluir checklist</button>
        </div>
      )}
    </div>
  )
}

function PerguntaPortal({ it, audId, bloqueada, previas, salvar }: {
  it: Item; audId: string; bloqueada: boolean; previas: Map<string, string>; salvar: (m: Partial<Item>) => Promise<void>
}) {
  const [obsAberta, setObsAberta] = useState(!!it.observacao)
  const [enviando, setEnviando] = useState(false)
  const arquivoRef = useRef<HTMLInputElement>(null)
  const nc = it.resposta === 'NC'
  const falta = faltaFoto(it)

  const addFotos = async (arquivos: FileList | null) => {
    if (!arquivos?.length) return
    setEnviando(true)
    const novas: string[] = []
    for (const original of Array.from(arquivos)) {
      try {
        const f = await comprimirImagem(original)
        const caminho = `auditorias/${audId}/${it.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${extensaoDoArquivo(f)}`
        const { error } = await comNovaTentativa(() => supabase.storage.from('arquivos').upload(caminho, f, { upsert: false, contentType: f.type || undefined }))
        if (error) throw error
        previas.set(caminho, URL.createObjectURL(f))
        novas.push(caminho)
      } catch (e) { toast.error('Uma foto não subiu: ' + (e as Error).message + '. Tente de novo.') }
    }
    if (novas.length) { await salvar({ fotos: [...it.fotos, ...novas] }); toast.success(novas.length === 1 ? 'Foto enviada' : `${novas.length} fotos enviadas`) }
    setEnviando(false)
    if (arquivoRef.current) arquivoRef.current.value = ''
  }
  const tirarFoto = async (caminho: string) => {
    if (!(await confirmar({ titulo: 'Tirar esta foto?', confirmar: 'Tirar' }))) return
    await salvar({ fotos: it.fotos.filter(f => f !== caminho) })
  }

  return (
    <div className={`px-4 py-3.5 space-y-3 ${nc ? 'bg-red-50/60' : ''}`}>
      <p className="text-[15px] text-ink-900 leading-[22px]">{it.texto} <span className="text-[12px] font-medium text-ink-500 whitespace-nowrap">(peso {String(it.peso).replace('.', ',')})</span></p>
      {it.foto_obrigatoria && (
        it.fotos.length ? <Pill tom="done">Foto obrigatória · ok</Pill>
          : falta ? <Pill tom="late">Foto obrigatória: anexe a foto</Pill>
          : <Pill tom="attention">Foto obrigatória</Pill>
      )}
      <div className="flex items-center gap-2">
        {(['C', 'NC', 'NA'] as const).map(r => {
          const ativo = it.resposta === r
          const cores = r === 'C' ? 'border-green-700 bg-green-700' : r === 'NC' ? 'border-red-600 bg-red-600' : 'border-ink-600 bg-ink-600'
          return (
            <button key={r} type="button" disabled={bloqueada} aria-pressed={ativo}
              onClick={() => { salvar({ resposta: ativo ? null : r }); if (r === 'NC' && !ativo) setObsAberta(true) }}
              className={`h-11 flex-1 rounded-lg border text-sm font-semibold transition-colors disabled:opacity-70 ${ativo ? `${cores} text-white` : 'border-line bg-white text-ink-700 hover:border-line-strong'}`}>
              {r === 'NA' ? 'N/A' : r}
            </button>
          )
        })}
        {!bloqueada && (
          <>
            <button type="button" aria-label="Observação" aria-pressed={obsAberta} className={`h-11 w-11 shrink-0 rounded-lg border flex items-center justify-center transition-colors ${obsAberta ? 'border-primary-700 text-primary-700 bg-primary-50' : 'border-line bg-white text-ink-500 hover:border-line-strong'}`} onClick={() => setObsAberta(v => !v)}>
              <MessageSquare size={18} strokeWidth={1.75} />
            </button>
            <button type="button" aria-label="Foto" disabled={enviando} className={`h-11 min-w-[2.75rem] px-2 shrink-0 rounded-lg border flex items-center justify-center gap-1 text-sm font-semibold transition-colors ${falta ? 'border-red-300 text-red-700 bg-red-50' : 'border-line bg-white text-ink-500 hover:border-line-strong'}`} onClick={() => arquivoRef.current?.click()}>
              {enviando ? <span className="w-4 h-4 border-2 border-ink-300 border-t-ink-600 rounded-full animate-spin" /> : <><Camera size={18} strokeWidth={1.75} />{it.fotos.length > 0 && <span className="tnum">{it.fotos.length}</span>}</>}
            </button>
            <input ref={arquivoRef} type="file" accept="image/*" multiple className="hidden" onChange={e => addFotos(e.target.files)} />
          </>
        )}
      </div>
      {(obsAberta || it.observacao) && (
        <textarea className="input" rows={2} disabled={bloqueada} placeholder="Observação (sai no relatório)" aria-label="Observação" defaultValue={it.observacao || ''}
          onBlur={e => e.target.value.trim() !== (it.observacao || '') && salvar({ observacao: e.target.value.trim() || null })} />
      )}
      {it.fotos.length > 0 && (
        <div className="flex gap-2 flex-wrap">
          {it.fotos.map((f, k) => (
            <div key={f} className="relative w-16 h-16 rounded-lg overflow-hidden bg-ink-50 border border-line flex items-center justify-center">
              {previas.get(f) ? <img src={previas.get(f)} alt="" className="w-full h-full object-cover" /> : <span className="flex flex-col items-center gap-0.5 text-[10.5px] text-ink-500"><Camera size={16} strokeWidth={1.75} />Foto {k + 1}</span>}
              {/* Alvo de toque maior que o X desenhado */}
              {!bloqueada && <button type="button" onClick={() => tirarFoto(f)} className="absolute top-0 right-0 w-8 h-8 flex items-start justify-end p-1" aria-label="Tirar foto"><span className="w-5 h-5 rounded-full bg-ink-900/70 text-white flex items-center justify-center"><X size={12} strokeWidth={2} /></span></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
