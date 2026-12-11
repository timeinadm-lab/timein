import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ChevronLeft, ChevronRight, Download, FileBarChart, RefreshCw, X, ExternalLink } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { hojeISO } from '../../lib/utils'
import { useAuth } from '../../contexts/AuthContext'
import { TIPOS_RELATORIO, segundaDaSemana, somaDias, periodoDaSemana } from '../../lib/relatorioSemana'
import type { TipoRelatorio } from '../../lib/relatorioSemana'
import type { ItemResumo, Publico } from '../../lib/relatorioHtml'
import { gerarRelatoriosDaSemana } from '../../lib/relatorioSemanaDados'
import { SkeletonCards, EmptyState } from '../../components/ui/Skeleton'
import { PageHeader, Segmentos } from '../../components/ui/kit'

/**
 * Relatórios da semana (migração 118, 10/12/2026). Toda segunda o sistema
 * gera — na primeira vez que alguém da chefia entra na semana — pagamentos,
 * ajuda de custo, folha de ponto, fins de contrato e auditoria GR em HTML.
 * A chefia vê com valores; os recrutadores, a versão da equipe (sem valores).
 * O relatório abre aqui num quadro isolado e pode ser baixado e impresso.
 */
type Registro = { id: string; tipo: TipoRelatorio; publico: Publico; titulo: string; gerado_em: string; resumo: { periodo?: string; itens?: ItemResumo[] } | null }

const COR: Record<string, string> = { late: 'text-red-700', attention: 'text-amber-700', today: 'text-primary-700', done: 'text-green-700', muted: 'text-ink-500' }
const ORDEM = TIPOS_RELATORIO.map(t => t.tipo as string)
const quando = (ts: string) => {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][d.getDay()]} ${p(d.getDate())}/${p(d.getMonth() + 1)} às ${p(d.getHours())}:${p(d.getMinutes())}`
}
const semMigracao = (e: unknown) => /relatorios_semana/.test((e as Error)?.message || '')

function baixar(html: string, nome: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = nome
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function RelatoriosSemanaPage() {
  const { user, role, isContabilidade } = useAuth()
  const qc = useQueryClient()
  const chefia = role === 'chefe'
  // Só o chefe gera: a contabilidade não lê pagamentos no banco e geraria vazio
  const podeGerar = chefia && !isContabilidade
  const atual = segundaDaSemana(hojeISO())
  const [seg, setSeg] = useState(atual)
  const [publico, setPublico] = useState<Publico>(chefia ? 'chefia' : 'equipe')
  const [aberto, setAberto] = useState<{ registro: Registro; html: string } | null>(null)
  const [gerando, setGerando] = useState(false)
  useEffect(() => { setPublico(chefia ? 'chefia' : 'equipe') }, [chefia])

  const { data: lista = [], isLoading, error } = useQuery({
    queryKey: ['relatorios-semana', seg, publico],
    queryFn: async () => {
      const { data, error } = await supabase.from('relatorios_semana')
        .select('id, tipo, publico, titulo, gerado_em, resumo').eq('semana', seg).eq('publico', publico)
      if (error) throw new Error(error.message)
      return ((data || []) as Registro[]).sort((a, b) => ORDEM.indexOf(a.tipo) - ORDEM.indexOf(b.tipo))
    },
  })

  const abrir = async (r: Registro) => {
    const { data, error } = await supabase.from('relatorios_semana').select('html').eq('id', r.id).single()
    if (error || !data) { toast.error('Não abriu: ' + (error?.message || 'sem conteúdo')); return }
    setAberto({ registro: r, html: data.html as string })
  }
  const nomeArquivo = (r: Registro) => `relatorio-${r.tipo}-${seg}${r.publico === 'equipe' ? '-equipe' : ''}.html`
  const baixarRegistro = async (r: Registro) => {
    const { data, error } = await supabase.from('relatorios_semana').select('html').eq('id', r.id).single()
    if (error || !data) { toast.error('Não baixou: ' + (error?.message || 'sem conteúdo')); return }
    baixar(data.html as string, nomeArquivo(r))
  }
  const gerar = async (tipos?: TipoRelatorio[]) => {
    if (!podeGerar || gerando) return
    setGerando(true)
    const t = toast.loading('Gerando os relatórios…')
    try {
      const r = await gerarRelatoriosDaSemana({ seg, userId: user?.id, tipos })
      if (r.semMigracao) toast.error('Falta rodar a migração 118 no Supabase', { id: t })
      else if (r.erros.length) toast.error(`${r.gerados} gerado(s). Não deu: ${r.erros.join(' · ')}`, { id: t, duration: 8000 })
      else toast.success(`${r.gerados} relatório(s) pronto(s)`, { id: t })
      qc.invalidateQueries({ queryKey: ['relatorios-semana'] })
    } finally { setGerando(false) }
  }

  // Esc fecha o relatório aberto
  useEffect(() => {
    if (!aberto) return
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberto(null) }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [aberto])

  const tipos = TIPOS_RELATORIO.filter(t => publico === 'chefia' || t.equipe)
  const faltando = tipos.filter(t => !lista.some(r => r.tipo === t.tipo))

  return (
    <div className="space-y-5">
      <PageHeader
        title="Relatórios da semana"
        subtitle="Saem toda segunda."
        actions={
          <div className="flex items-center gap-0.5 rounded-lg border border-line bg-white p-0.5">
            <button onClick={() => setSeg(s => somaDias(s, -7))} className="btn-icon" aria-label="Semana anterior"><ChevronLeft size={18} strokeWidth={1.75} /></button>
            <span className="min-w-[190px] px-1 text-center text-sm font-semibold text-ink-900">{periodoDaSemana(seg)}</span>
            <button onClick={() => setSeg(s => somaDias(s, 7))} disabled={seg >= atual} className="btn-icon" aria-label="Próxima semana"><ChevronRight size={18} strokeWidth={1.75} /></button>
          </div>
        }
      />

      {chefia && (
        <div className="toolbar">
          <Segmentos<Publico> rotulo="Versão" valor={publico} onChange={setPublico} opcoes={[
            { valor: 'chefia', rotulo: 'Com valores' },
            { valor: 'equipe', rotulo: 'Como a equipe vê' },
          ]} />
          {podeGerar && (
            <button onClick={() => gerar()} disabled={gerando} className="btn-secondary">
              <RefreshCw size={16} strokeWidth={1.75} className={gerando ? 'animate-spin' : ''} />{lista.length ? 'Gerar de novo com os dados de agora' : 'Gerar agora'}
            </button>
          )}
        </div>
      )}

      {error && semMigracao(error) ? (
        <div className="notice">
          <span>Falta rodar a migração 118 no Supabase (arquivo <code>supabase/migration_118_relatorios_da_semana.sql</code>). Depois disso os relatórios começam a sair.</span>
        </div>
      ) : error ? (
        <div className="notice notice-late" role="alert">Não carregou: {(error as Error).message}</div>
      ) : isLoading ? (
        <SkeletonCards />
      ) : !lista.length && !podeGerar ? (
        <EmptyState icon={FileBarChart} title="Os relatórios desta semana ainda não saíram"
          hint="Eles são gerados quando alguém da chefia entra no sistema na segunda. Volte mais tarde ou veja uma semana anterior." />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {lista.map(r => {
            const itens = (r.resumo?.itens || []).slice(0, 4)
            return (
              <article key={r.id} className="card flex flex-col">
                <div className="flex items-start justify-between gap-2 px-4 pt-4 md:px-5">
                  <h2 className="section-title">{r.titulo}</h2>
                  <button onClick={() => baixarRegistro(r)} className="btn-icon -mr-2 -mt-1.5 shrink-0" aria-label={`Baixar ${r.titulo}`} title="Baixar o arquivo"><Download size={16} strokeWidth={1.75} /></button>
                </div>
                {itens.length > 0 && (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 pt-3 md:px-5">
                    {itens.map(i => (
                      <div key={i.rotulo} className="min-w-0">
                        <dt className="lbl truncate">{i.rotulo}</dt>
                        <dd className={`truncate text-base font-semibold tnum ${i.tom ? COR[i.tom] : 'text-ink-900'}`}>{i.valor}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <div className="card-foot mt-4 md:mt-auto">
                  <span>Gerado {quando(r.gerado_em)}</span>
                  <button onClick={() => abrir(r)} className="btn-primary btn-sm"><ExternalLink size={14} strokeWidth={1.75} />Abrir</button>
                </div>
              </article>
            )
          })}
          {podeGerar && faltando.map(t => (
            <article key={t.tipo} className="card flex flex-col gap-3 border-dashed p-4 md:p-5">
              <h2 className="section-title text-ink-500">{t.titulo}</h2>
              <p className="text-sm text-ink-500">Ainda não gerado para esta semana.</p>
              <div className="mt-auto flex justify-end">
                <button onClick={() => gerar([t.tipo])} disabled={gerando} className="btn-secondary btn-sm">Gerar</button>
              </div>
            </article>
          ))}
        </div>
      )}

      {aberto && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white" role="dialog" aria-modal="true" aria-label={aberto.registro.titulo}>
          <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
            <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">{aberto.registro.titulo}<span className="font-normal text-ink-500"> · {periodoDaSemana(seg)}</span></p>
            <button onClick={() => baixar(aberto.html, nomeArquivo(aberto.registro))} className="btn-secondary btn-sm" aria-label="Baixar"><Download size={16} strokeWidth={1.75} /><span className="hidden sm:inline">Baixar</span></button>
            <button onClick={() => setAberto(null)} className="btn-icon" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
          </div>
          {/* Quadro isolado: o relatório roda o próprio script (busca/filtro) sem acesso ao sistema */}
          <iframe title={aberto.registro.titulo} srcDoc={aberto.html} sandbox="allow-scripts allow-modals" className="flex-1 w-full border-0" />
        </div>
      )}
    </div>
  )
}
