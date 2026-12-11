import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { StickyNote, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, hojeISO } from '../../lib/utils'
import { useAuth } from '../../contexts/AuthContext'
import { Secao, Stamp } from '../../components/ui/kit'

/**
 * Notas do candidato (pedido de 07/10/2026: "mandando mensagem pra muita gente…
 * deixar uma nota ali"). Usa a tabela candidate_contacts (o antigo Histórico de
 * Contatos): data de hoje + quem escreveu, automáticos. Aparece na ficha do
 * candidato e, compacta, em cada interessado da vaga.
 */

const RAPIDAS = ['Mandei mensagem', 'Não respondeu', 'Sem interesse', 'Interessada', 'Chamar depois']

type Nota = { id: string; contact_date: string | null; responsible: string | null; observations: string | null; created_at: string }

export default function NotasCandidato({ candidateId, compacta = false }: { candidateId: string; compacta?: boolean }) {
  const qc = useQueryClient()
  const { profile } = useAuth()
  const [aberta, setAberta] = useState(!compacta)
  const [texto, setTexto] = useState('')
  const { data: notas = [] } = useQuery({
    queryKey: ['candidate-contacts', candidateId],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidate_contacts').select('id, contact_date, responsible, observations, created_at')
        .eq('candidate_id', candidateId).order('created_at', { ascending: false })
      if (error) throw error
      return (data || []) as Nota[]
    },
  })
  const salvar = useMutation({
    mutationFn: async (obs: string) => {
      const { error } = await supabase.from('candidate_contacts').insert({
        candidate_id: candidateId, contact_date: hojeISO(), responsible: profile?.full_name || null, observations: obs,
      })
      if (error) throw error
    },
    onSuccess: () => {
      setTexto('')
      if (compacta) setAberta(false)
      toast.success('Nota salva')
      qc.invalidateQueries({ queryKey: ['candidate-contacts', candidateId] })
      qc.invalidateQueries({ queryKey: ['candidates'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const apagar = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('candidate_contacts').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['candidate-contacts', candidateId] }),
    onError: (e: Error) => toast.error(e.message),
  })
  const enviar = () => { const t = texto.trim(); if (t) salvar.mutate(t) }
  const ultima = notas[0]
  const quando = (n: Nota) => formatDate(n.contact_date || n.created_at.slice(0, 10)).slice(0, 5)

  const formulario = (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {RAPIDAS.map(r => (
          <button key={r} type="button" onClick={() => setTexto(t => t ? `${t} · ${r}` : r)}
            className="h-8 max-md:h-10 px-2.5 rounded-lg border border-line bg-white text-[12.5px] text-ink-600 transition-colors hover:border-line-strong hover:text-ink-900">{r}</button>
        ))}
      </div>
      <div className="flex gap-2">
        <textarea className="input text-sm min-h-[2.5rem]" rows={2} value={texto} onChange={e => setTexto(e.target.value)}
          placeholder="Ex.: mandei a vaga no WhatsApp, vai responder amanhã" autoFocus={compacta} aria-label="Nova nota"
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) enviar() }} />
        <button className="btn-primary self-end" disabled={!texto.trim() || salvar.isPending} onClick={enviar}>Salvar</button>
      </div>
    </div>
  )

  if (compacta) {
    return (
      <div className="mt-2 space-y-2">
        <div className="flex items-start gap-2 text-xs">
          <StickyNote size={14} strokeWidth={1.75} className="text-ink-400 mt-0.5 shrink-0" />
          {ultima
            ? <p className="text-ink-600 flex-1 min-w-0"><span className="text-ink-500 tnum">{quando(ultima)}</span> {ultima.observations}{notas.length > 1 && <span className="text-ink-500"> · +{notas.length - 1}</span>}</p>
            : <p className="text-ink-500 flex-1">Sem nota</p>}
          {!aberta && <button className="link-action text-xs shrink-0" onClick={() => setAberta(true)}>+ nota</button>}
        </div>
        {aberta && formulario}
      </div>
    )
  }

  // Repaginação 12/2026: as notas entram como Secao (aberta, porque é onde se
  // anota o contato do dia), com a contagem ao lado do título.
  return (
    <Secao titulo="Notas" resumo={notas.length ? `${notas.length} ${notas.length === 1 ? 'nota' : 'notas'}` : undefined} aberta>
      <div className="space-y-3">
        {formulario}
        <ul className="divide-y divide-line-soft">
          {notas.map(n => (
            <li key={n.id} className="py-3 first:pt-1 last:pb-0 flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm text-ink-800 whitespace-pre-wrap break-words">{n.observations}</p>
                <p className="text-xs text-ink-500 mt-1">
                  <Stamp className="!text-xs">{formatDate(n.contact_date || n.created_at.slice(0, 10))}</Stamp>{n.responsible ? ` · ${n.responsible}` : ''}
                </p>
              </div>
              <button className="btn-icon -my-1.5 -mr-2 max-md:h-10 max-md:w-10 hover:!text-red-600" title="Apagar nota" aria-label="Apagar nota" onClick={() => apagar.mutate(n.id)}><Trash2 size={16} strokeWidth={1.75} /></button>
            </li>
          ))}
          {!notas.length && <li className="text-sm text-ink-500 pt-1">Nenhuma nota ainda.</li>}
        </ul>
      </div>
    </Secao>
  )
}
