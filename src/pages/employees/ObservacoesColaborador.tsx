// Observações do colaborador (migração 094, pedido de 15/10/2026).
// Ficam salvas até o RH apagar. As de destaque aparecem numa faixa no topo do
// perfil, em qualquer aba — "isso tem que ter destaque na hora que eu acesso".
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { StickyNote, Trash2, Pin, PinOff } from 'lucide-react'
import toast from 'react-hot-toast'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { Pill } from '../../components/ui/kit'

export type Observacao = { id: string; employee_id: string; texto: string; destaque: boolean; criado_por: string | null; criado_em: string }

const quando = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
const faltaMigracao = (e: unknown) => /employee_observacoes/.test((e as Error)?.message || '')

export function useObservacoes(employeeId: string) {
  return useQuery({
    queryKey: ['observacoes', employeeId],
    queryFn: async () => {
      const { data, error } = await supabase.from('employee_observacoes').select('*')
        .eq('employee_id', employeeId).order('criado_em', { ascending: false })
      if (error) throw error
      return (data || []) as Observacao[]
    },
    retry: false,
  })
}

/** Faixa no topo do colaborador com as observações em destaque */
export function FaixaObservacoes({ employeeId, abrir }: { employeeId: string; abrir: () => void }) {
  const { data } = useObservacoes(employeeId)
  const destaques = (data || []).filter(o => o.destaque)
  if (!destaques.length) return null
  // Aviso âmbar (precisa de atenção), no padrão `notice` da repaginação 12/2026
  return (
    <div className="notice">
      <StickyNote size={16} strokeWidth={1.75} className="shrink-0 mt-0.5" aria-hidden />
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3">
          <p className="font-semibold">Atenção</p>
          <button type="button" onClick={abrir} className="text-xs font-semibold underline underline-offset-2 whitespace-nowrap">Ver observações</button>
        </div>
        <ul className="mt-1 space-y-1 list-disc pl-4 marker:text-amber-500">
          {destaques.map(o => (
            <li key={o.id} className="leading-snug whitespace-pre-line">{o.texto}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** Aba Observações: escrever, destacar e apagar */
export function AbaObservacoes({ employeeId }: { employeeId: string }) {
  const qc = useQueryClient()
  const { profile } = useAuth()
  const { data, isLoading, error } = useObservacoes(employeeId)
  const [texto, setTexto] = useState('')
  const [destaque, setDestaque] = useState(true)
  const atualizar = () => qc.invalidateQueries({ queryKey: ['observacoes', employeeId] })

  const salvar = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('employee_observacoes')
        .insert({ employee_id: employeeId, texto: texto.trim(), destaque, criado_por: profile?.full_name || null })
      if (error) throw error
    },
    onSuccess: () => { setTexto(''); setDestaque(true); atualizar(); toast.success('Observação salva') },
    onError: e => toast.error(faltaMigracao(e) ? 'Falta rodar a migração 094 no Supabase.' : 'Não salvou: ' + (e as Error).message),
  })
  const alternar = useMutation({
    mutationFn: async (o: Observacao) => {
      const { error } = await supabase.from('employee_observacoes').update({ destaque: !o.destaque }).eq('id', o.id)
      if (error) throw error
    },
    onSuccess: atualizar,
    onError: e => toast.error('Não mudou: ' + (e as Error).message),
  })
  const apagar = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('employee_observacoes').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { atualizar(); toast.success('Observação apagada') },
    onError: e => toast.error('Não apagou: ' + (e as Error).message),
  })

  // Botão só-ícone: 40px de toque no celular
  const icone = 'btn-icon max-md:h-10 max-md:w-10'

  return (
    <div className="space-y-5">
      <div className="card p-4 md:p-5 space-y-3">
        <textarea className="input resize-none" rows={3} value={texto} onChange={e => setTexto(e.target.value)}
          aria-label="Nova observação"
          placeholder="Ex.: atualizar o valor no contrato dela · metade o cliente paga, metade a gente paga" />
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <label className="flex items-center gap-2 text-sm text-ink-700 cursor-pointer select-none min-h-[40px]">
            <input type="checkbox" className="h-4 w-4 rounded border-line accent-primary-700" checked={destaque} onChange={e => setDestaque(e.target.checked)} />
            Destacar no topo do colaborador
          </label>
          <button className="btn-primary max-sm:w-full" disabled={!texto.trim() || salvar.isPending} onClick={() => salvar.mutate()}>
            {salvar.isPending ? 'Salvando…' : 'Salvar observação'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="notice">
          {faltaMigracao(error) ? 'Falta rodar a migração 094 (observações) no Supabase.' : 'Não carregou: ' + (error as Error).message}
        </div>
      ) : isLoading ? <p className="text-sm text-ink-500">Carregando…</p>
      : !data?.length ? <div className="card empty-state"><p className="empty-text">Nenhuma observação ainda.</p></div>
      : (
        <div className="card divide-y divide-line-soft overflow-hidden">
          {data.map(o => (
            <div key={o.id} className={`flex items-start gap-2 pl-4 pr-2 py-3 ${o.destaque ? 'bg-amber-50' : ''}`}>
              <div className="flex-1 min-w-0 py-1">
                <p className="text-sm text-ink-900 whitespace-pre-line">{o.texto}</p>
                <div className="mt-1.5 flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-ink-500">
                  <span className="font-mono">{quando(o.criado_em)}</span>
                  {o.criado_por && <><span aria-hidden>·</span><span>{o.criado_por}</span></>}
                  {o.destaque && <Pill tom="attention" className="text-xs">em destaque</Pill>}
                </div>
              </div>
              <button type="button" title={o.destaque ? 'Tirar do destaque' : 'Destacar no topo'} aria-label={o.destaque ? 'Tirar do destaque' : 'Destacar no topo'}
                onClick={() => alternar.mutate(o)} className={icone}>
                {o.destaque ? <PinOff size={16} strokeWidth={1.75} /> : <Pin size={16} strokeWidth={1.75} />}
              </button>
              <button type="button" title="Apagar" aria-label="Apagar observação" className={`${icone} hover:!text-red-700 hover:!bg-red-50`}
                onClick={async () => {
                  if (await confirmar({ titulo: 'Apagar observação?', texto: o.texto, confirmar: 'Apagar', cancelar: 'Cancelar' })) apagar.mutate(o.id)
                }}>
                <Trash2 size={16} strokeWidth={1.75} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
