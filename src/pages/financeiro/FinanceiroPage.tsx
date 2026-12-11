import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2, TrendingUp, TrendingDown, Wallet, X, Check } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { formatCurrency, formatDate } from '../../lib/utils'
import { format, startOfMonth, endOfMonth } from 'date-fns'
import toast from 'react-hot-toast'
import { PageHeader, Fatos, Fato, Cartao } from '../../components/ui/kit'

type Kind = 'entrada' | 'saida'
type Entry = {
  id: string; kind: Kind; description: string; amount: number; category: string | null
  client_id: string | null; vacancy_id: string | null; entry_date: string
  recurrence: 'unica' | 'mensal' | 'ate_data'; recurrence_until: string | null
  client?: { name: string } | null; vacancy?: { title: string } | null
}

const EMPTY = { description: '', amount: '', category: '', client_id: '', entry_date: format(new Date(), 'yyyy-MM-dd'), recurrence: 'unica' as Entry['recurrence'], recurrence_until: '' }

export default function FinanceiroPage() {
  const { user } = useAuth()
  const qc = useQueryClient()
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [showForm, setShowForm] = useState<Kind | null>(null)
  const [form, setForm] = useState(EMPTY)

  const mStart = format(startOfMonth(new Date(month + '-15')), 'yyyy-MM-dd')
  const mEnd = format(endOfMonth(new Date(month + '-15')), 'yyyy-MM-dd')

  const { data: entries } = useQuery({
    queryKey: ['financial-entries'],
    queryFn: async () => {
      const { data, error } = await supabase.from('financial_entries')
        .select('*, client:clients(name), vacancy:vacancies(title)').order('entry_date', { ascending: false })
      if (error) throw error
      return (data || []) as Entry[]
    },
  })

  // Confirmações do mês (check-in "entrou mesmo")
  const { data: confirmations } = useQuery({
    queryKey: ['financial-confirmations', month],
    queryFn: async () => {
      const { data, error } = await supabase.from('financial_confirmations')
        .select('entry_id, received').eq('month', month)
      if (error) throw error
      return data || []
    },
  })
  const confirmedIds = new Set((confirmations || []).filter(c => c.received).map(c => c.entry_id))

  const { data: clients } = useQuery({
    queryKey: ['clients-fin'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id,name').order('name')
      if (error) throw error
      return data || []
    },
  })

  // Folha do mês = salários efetivamente pagos (saída realizada, sem duplicar Estimativa/Real)
  const { data: folhaPaga } = useQuery({
    queryKey: ['financial-folha', month],
    queryFn: async () => {
      const { data, error } = await supabase.from('payments').select('amount,status,reference_month,due_date')
        .eq('status', 'Pago')
        .or(`reference_month.eq.${month},and(reference_month.is.null,due_date.gte.${mStart},due_date.lte.${mEnd})`)
      if (error) throw error
      return (data || []).reduce((s, p) => s + (Number(p.amount) || 0), 0)
    },
  })

  // Um lançamento se aplica a este mês? (recorrência calculada na hora — nada é duplicado)
  const appliesToMonth = (e: Entry) => {
    const startM = e.entry_date.slice(0, 7)
    if (e.recurrence === 'unica') return startM === month
    if (e.recurrence === 'mensal') return startM <= month
    if (e.recurrence === 'ate_data') return startM <= month && (!e.recurrence_until || month <= e.recurrence_until.slice(0, 7))
    return false
  }

  const monthEntries = (entries || []).filter(appliesToMonth)
  const entradas = monthEntries.filter(e => e.kind === 'entrada')
  const despesas = monthEntries.filter(e => e.kind === 'saida')
  // Entrou = só o que foi confirmado (check-in). O resto é "a receber".
  const totalRecebido = entradas.filter(e => confirmedIds.has(e.id)).reduce((s, e) => s + Number(e.amount), 0)
  const totalAReceber = entradas.filter(e => !confirmedIds.has(e.id)).reduce((s, e) => s + Number(e.amount), 0)
  const totalDespesas = despesas.reduce((s, e) => s + Number(e.amount), 0)
  const folha = folhaPaga ?? 0
  const saldo = totalRecebido - folha - totalDespesas

  const addEntry = useMutation({
    mutationFn: async (kind: Kind) => {
      if (!form.description.trim()) throw new Error('Descreva o lançamento')
      if (!form.amount || Number(form.amount) <= 0) throw new Error('Informe um valor válido')
      if (form.recurrence === 'ate_data' && !form.recurrence_until) throw new Error('Escolha até quando repete')
      const { error } = await supabase.from('financial_entries').insert({
        kind,
        description: form.description.trim(),
        amount: Number(form.amount),
        category: form.category.trim() || null,
        client_id: kind === 'entrada' && form.client_id ? form.client_id : null,
        entry_date: form.entry_date,
        recurrence: form.recurrence,
        recurrence_until: form.recurrence === 'ate_data' ? form.recurrence_until : null,
        created_by: user?.id,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Lançamento registrado!')
      qc.invalidateQueries({ queryKey: ['financial-entries'] })
      setShowForm(null); setForm(EMPTY)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const delEntry = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('financial_entries').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Removido.'); qc.invalidateQueries({ queryKey: ['financial-entries'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  // Check-in: confirma (ou desfaz) que a entrada caiu neste mês
  const confirmEntry = useMutation({
    mutationFn: async ({ entryId, on }: { entryId: string; on: boolean }) => {
      if (on) {
        const { error } = await supabase.from('financial_confirmations').upsert(
          { entry_id: entryId, month, received: true, received_at: new Date().toISOString() },
          { onConflict: 'entry_id,month' })
        if (error) throw error
      } else {
        const { error } = await supabase.from('financial_confirmations').delete().eq('entry_id', entryId).eq('month', month)
        if (error) throw error
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['financial-confirmations', month] }),
    onError: (e: Error) => toast.error(e.message),
  })

  const recLabel = (e: Entry) => e.recurrence === 'mensal' ? 'todo mês' : e.recurrence === 'ate_data' ? `todo mês até ${e.recurrence_until ? formatDate(e.recurrence_until) : ''}` : ''

  const List = ({ list, kind }: { list: Entry[]; kind: Kind }) => (
    <div className="divide-y divide-line-soft">
      {list.length === 0 && <p className="px-4 md:px-5 py-6 text-sm text-ink-500">Nenhum lançamento neste mês.</p>}
      {list.map(e => {
        const confirmed = confirmedIds.has(e.id)
        return (
          <div key={e.id} className="flex items-start justify-between gap-3 px-4 md:px-5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink-900">{e.description}</p>
              <div className="flex items-center gap-2 flex-wrap mt-0.5">
                {e.category && <span className="badge bg-ink-100 text-ink-600">{e.category}</span>}
                {e.client?.name && <span className="badge bg-ink-100 text-ink-600">{e.client.name}</span>}
                {e.vacancy?.title && <span className="badge bg-ink-100 text-ink-600">Vaga: {e.vacancy.title}</span>}
                {e.recurrence !== 'unica' && <span className="text-xs text-ink-600">{recLabel(e)}</span>}
                <span className="stamp stamp-plain text-xs text-ink-500">{formatDate(e.entry_date)}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className={`font-semibold tnum text-sm ${kind === 'entrada' ? (confirmed ? 'text-primary-700' : 'text-ink-400') : 'text-ink-800'}`}>
                {kind === 'entrada' ? '+' : '−'} {formatCurrency(Number(e.amount))}
              </span>
              {kind === 'entrada' && (
                <button onClick={() => confirmEntry.mutate({ entryId: e.id, on: !confirmed })} aria-pressed={confirmed}
                  className={`btn-secondary btn-sm shrink-0 ${confirmed ? '!border-primary-200 !bg-primary-50 !text-primary-800' : ''}`}>
                  {confirmed ? <><Check size={13} />Entrou</> : 'Confirmar'}
                </button>
              )}
              <button onClick={() => delEntry.mutate(e.id)} className="btn-icon hover:!text-red-700" aria-label="Remover" title="Remover"><Trash2 size={15} strokeWidth={1.75} /></button>
            </div>
          </div>
        )
      })}
    </div>
  )

  return (
    <div className="space-y-5">
      <PageHeader
        title="Financeiro"
        actions={<input type="month" className="input w-auto" aria-label="Mês" value={month} onChange={e => setMonth(e.target.value)} />}
      />

      {/* Fluxo de caixa */}
      <Fatos>
        <Fato rotulo="Entrou" valor={formatCurrency(totalRecebido)} tom="done"
          dica={totalAReceber > 0 ? <span className="text-amber-700">a receber: {formatCurrency(totalAReceber)}</span> : undefined} />
        <Fato rotulo="Folha (salários)" valor={formatCurrency(folha)} dica="pagos no mês" />
        <Fato rotulo="Despesas" valor={formatCurrency(totalDespesas)} />
        <Fato rotulo="Saldo do mês" valor={formatCurrency(saldo)} tom={saldo >= 0 ? undefined : 'late'} dica="entrou − folha − despesas" />
      </Fatos>

      {/* Entradas */}
      <Cartao semPadding titulo="Entradas"
        acao={<button onClick={() => { setShowForm('entrada'); setForm(EMPTY) }} className="btn-secondary"><Plus size={16} /> Nova entrada</button>}>
        <List list={entradas} kind="entrada" />
      </Cartao>

      {/* Despesas */}
      <Cartao semPadding titulo={<>Despesas <span className="text-xs font-normal text-ink-500">(fora da folha)</span></>}
        acao={<button onClick={() => { setShowForm('saida'); setForm(EMPTY) }} className="btn-secondary"><Plus size={16} /> Nova despesa</button>}>
        <List list={despesas} kind="saida" />
      </Cartao>

      {/* Modal de lançamento */}
      {showForm && (
        <div className="modal-overlay" onClick={() => setShowForm(null)}>
          <div className="modal-box max-w-md space-y-3" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-ink-900">{showForm === 'entrada' ? 'Nova entrada (dinheiro que entra)' : 'Nova despesa'}</h3>
              <button onClick={() => setShowForm(null)} className="btn-icon -mr-2" aria-label="Fechar"><X size={18} /></button>
            </div>
            <div>
              <label className="label">Descrição *</label>
              <input className="input" placeholder={showForm === 'entrada' ? 'Ex: Pagamento Cliente X' : 'Ex: Aluguel, ferramenta...'} value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">Valor (R$) *</label>
                <input className="input" type="number" step="0.01" placeholder="0,00" value={form.amount} onChange={e => setForm(p => ({ ...p, amount: e.target.value }))} />
              </div>
              <div>
                <label className="label">Data</label>
                <input className="input" type="date" value={form.entry_date} onChange={e => setForm(p => ({ ...p, entry_date: e.target.value }))} />
              </div>
              <div>
                <label className="label">Categoria <span className="text-ink-400 font-normal">(opcional)</span></label>
                <input className="input" placeholder="Ex: Mensalidade, Imposto..." value={form.category} onChange={e => setForm(p => ({ ...p, category: e.target.value }))} />
              </div>
              {showForm === 'entrada' && (
                <div>
                  <label className="label">Cliente <span className="text-ink-400 font-normal">(opcional)</span></label>
                  <select className="input" value={form.client_id} onChange={e => setForm(p => ({ ...p, client_id: e.target.value }))}>
                    <option value="">Nenhum</option>
                    {clients?.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            <div>
              <label className="label">Repetição</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {([['unica', 'Só esse mês'], ['mensal', 'Todo mês'], ['ate_data', 'Todo mês até...']] as const).map(([v, t]) => (
                  <button key={v} type="button" aria-pressed={form.recurrence === v} onClick={() => setForm(p => ({ ...p, recurrence: v }))}
                    className={`min-h-[40px] px-2.5 rounded-lg border text-sm font-medium transition-colors ${form.recurrence === v ? 'border-primary-700 bg-primary-50 text-primary-800' : 'border-line text-ink-600 hover:border-ink-300'}`}>
                    {t}
                  </button>
                ))}
              </div>
              {form.recurrence === 'ate_data' && (
                <input className="input mt-2" type="date" value={form.recurrence_until} onChange={e => setForm(p => ({ ...p, recurrence_until: e.target.value }))} />
              )}
            </div>
            <button className="btn-primary w-full" disabled={addEntry.isPending} onClick={() => addEntry.mutate(showForm)}>
              {addEntry.isPending ? 'Salvando...' : 'Registrar'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
