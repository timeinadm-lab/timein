import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { Paperclip, Upload, ArrowRight } from 'lucide-react'
import { endOfMonth, parseISO, format } from 'date-fns'
import { supabase } from '../../lib/supabase'
import { formatCurrency, formatDate } from '../../lib/utils'
import { getSignedUrl } from '../../lib/storage'
import { extensaoDoArquivo, comprimirImagem } from '../../lib/imagem'
import { Fatos, Fato, Pill, Stamp } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'

/**
 * Pagamentos da pessoa, separados (pedido de 05/10/2026: "dividir a área de
 * reembolsos, a mensalidade… sem ficar difícil de achar"). Estes dois blocos
 * entram como sub-abas em Colaborador → Pagamentos.
 */

// Situação de cada lançamento (repaginação 12/2026): pago = verde, pendente =
// âmbar, cancelado = apagado. Valores em carimbo.
const tomStatus: Record<string, Tom> = { Pago: 'done', Pendente: 'attention', Cancelado: 'muted' }

/** Ajuda de custo da pessoa no mês (Pagamentos → Ajuda de custo, migração 083) */
export function AjudaDaPessoa({ employeeId, mes }: { employeeId: string; mes: string }) {
  const navigate = useNavigate()
  const ini = `${mes}-01`, fim = format(endOfMonth(parseISO(ini)), 'yyyy-MM-dd')
  const { data, error, isLoading } = useQuery({
    queryKey: ['ajudas-pessoa', employeeId, mes],
    queryFn: async () => {
      const [a, c] = await Promise.all([
        supabase.from('ajudas_custo').select('*').eq('employee_id', employeeId).lte('inicio', fim).gte('fim', ini).order('inicio'),
        supabase.from('clients').select('id, name'),
      ])
      if (a.error) throw new Error(a.error.message)
      const cli = new Map((c.data || []).map(x => [x.id, x.name as string]))
      return (a.data || []).map(x => ({ ...x, valor: Number(x.valor), cliente: cli.get(x.client_id) || '—' }))
    },
  })
  if (error) return <div className="notice">{/ajudas_custo/.test((error as Error).message) ? 'Rode a migração 083 para usar a ajuda de custo.' : (error as Error).message}</div>
  if (isLoading || !data) return <p className="text-sm text-ink-500">Carregando…</p>
  const total = data.reduce((s, a) => s + a.valor, 0), pago = data.filter(a => a.status === 'Pago').reduce((s, a) => s + a.valor, 0)
  return (
    <div className="space-y-4">
      {/* Os números do mês numa faixa só; o que vale zero não aparece */}
      {total !== 0 && (
        <Fatos>
          <Fato rotulo="Total" valor={formatCurrency(total)} />
          {pago !== 0 && <Fato rotulo="Pago" valor={formatCurrency(pago)} tom="done" />}
          {total - pago !== 0 && <Fato rotulo="A pagar" valor={formatCurrency(total - pago)} tom="attention" />}
        </Fatos>
      )}
      {!data.length ? <p className="text-sm text-ink-500">Nenhuma ajuda de custo neste mês.</p> : (
        <div className="divide-y divide-line-soft rounded-lg border border-line overflow-hidden">
          {data.map(a => (
            <div key={a.id} className="px-3 md:px-4 py-2.5 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-ink-900 truncate">{a.tipo}{a.descricao ? ` · ${a.descricao}` : ''}</p>
                <p className="text-xs text-ink-500 truncate">{a.cliente} · {a.periodo === 'mes' ? 'mês inteiro' : `semana ${formatDate(a.inicio)} a ${formatDate(a.fim)}`}</p>
              </div>
              <div className="text-right shrink-0 flex flex-col items-end gap-0.5">
                <Stamp>{formatCurrency(a.valor)}</Stamp>
                <Pill tom={tomStatus[a.status]} className="text-xs">{a.status === 'Pago' ? 'Pago' : 'A pagar'}</Pill>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <button type="button" className="btn-ghost btn-sm max-md:h-10" onClick={() => navigate('/pagamentos?aba=ajuda')}>
          Lançar ou marcar pago em Pagamentos <ArrowRight size={14} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  )
}

type Lanc = { id: string; description: string; amount: number; due_date: string; status: string; reference_month: string | null; paid_at: string | null; comprovante_url?: string | null }

// Lista longa: mostra os primeiros e o que está pendente; o resto a um clique
const VISIVEIS = 15

/** Todos os lançamentos da pessoa (últimos), com o comprovante de cada um */
export function LancamentosDaPessoa({ employeeId }: { employeeId: string }) {
  const qc = useQueryClient()
  const [todos, setTodos] = useState(false)
  const { data, error, isLoading } = useQuery({
    queryKey: ['lancamentos-pessoa', employeeId],
    queryFn: async () => {
      const cols = 'id, description, amount, due_date, status, reference_month, paid_at'
      const buscar = async (c: string) => {
        const { data, error } = await supabase.from('payments').select(c).eq('employee_id', employeeId).order('due_date', { ascending: false }).limit(60)
        return { data: data as unknown as Lanc[] | null, error }
      }
      let r = await buscar(cols + ', comprovante_url')
      if (r.error && /comprovante_url/.test(r.error.message)) r = await buscar(cols)   // sem a migração 083
      if (r.error) throw new Error(r.error.message)
      return r.data || []
    },
  })
  if (error) return <div className="notice">{(error as Error).message}</div>
  if (isLoading || !data) return <p className="text-sm text-ink-500">Carregando…</p>
  if (!data.length) return <p className="text-sm text-ink-500">Nenhum lançamento ainda. Eles são criados na folha (Pagamentos → Folha do mês).</p>
  const temColuna = data.some(p => 'comprovante_url' in p)
  // Pendência nunca some: os pendentes aparecem mesmo com a lista recolhida
  const visiveis = todos ? data : data.filter((p, i) => i < VISIVEIS || p.status === 'Pendente')
  const escondidos = data.length - visiveis.length
  return (
    <div className="space-y-3">
      <p className="text-xs text-ink-500">Últimos {data.length} lançamentos · o que já saiu e o que falta pagar</p>
      <div className="divide-y divide-line-soft rounded-lg border border-line overflow-hidden">
        {visiveis.map(p => <LinhaLanc key={p.id} p={p} temColuna={temColuna} atualizou={() => qc.invalidateQueries({ queryKey: ['lancamentos-pessoa', employeeId] })} />)}
      </div>
      {(escondidos > 0 || todos) && data.length > VISIVEIS && (
        <div className="flex justify-center">
          <button type="button" className="btn-ghost btn-sm max-md:h-10" onClick={() => setTodos(t => !t)}>
            {todos ? 'Ver menos' : `Ver mais (${escondidos})`}
          </button>
        </div>
      )}
    </div>
  )
}

function LinhaLanc({ p, temColuna, atualizou }: { p: Lanc; temColuna: boolean; atualizou: () => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [enviando, setEnviando] = useState(false)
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
      toast.success('Comprovante anexado'); atualizou()
    } catch (e) { toast.error('Não anexou: ' + (e as Error).message) } finally { setEnviando(false); if (ref.current) ref.current.value = '' }
  }
  const ver = async () => { const u = await getSignedUrl(p.comprovante_url!, 'arquivos'); if (u) window.open(u, '_blank') }
  return (
    <div className="pl-3 md:pl-4 pr-2 py-2.5 flex items-center gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-ink-900 truncate">{p.description}</p>
        <p className="text-xs text-ink-500">{p.status === 'Pago' && p.paid_at ? <>Pago em <span className="font-mono">{formatDate(p.paid_at.slice(0, 10))}</span></> : <>Vence <span className="font-mono">{formatDate(p.due_date)}</span></>}</p>
      </div>
      <div className="text-right shrink-0 flex flex-col items-end gap-0.5">
        <Stamp>{formatCurrency(Number(p.amount) || 0)}</Stamp>
        <Pill tom={tomStatus[p.status]} className="text-xs">{p.status}</Pill>
      </div>
      {/* Coluna do comprovante sempre com a mesma largura: os valores ficam alinhados */}
      {temColuna && (
        <div className="w-10 shrink-0 flex justify-center">
          {p.status === 'Pago' && (
            p.comprovante_url
              ? <button type="button" className="btn-icon w-10 h-10 text-primary-700" onClick={ver} title="Ver comprovante" aria-label="Ver comprovante"><Paperclip size={16} strokeWidth={1.75} /></button>
              : <button type="button" className="btn-icon w-10 h-10" disabled={enviando} onClick={() => ref.current?.click()} title="Anexar comprovante" aria-label="Anexar comprovante">{enviando ? '…' : <Upload size={16} strokeWidth={1.75} />}</button>
          )}
        </div>
      )}
      <input ref={ref} type="file" accept="image/*,application/pdf" className="hidden" onChange={e => anexar(e.target.files?.[0])} />
    </div>
  )
}
