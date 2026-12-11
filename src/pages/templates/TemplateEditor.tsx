import { useState, FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { ROTULO_VARIAVEL, VARIAVEIS_CONTRATO, tokenVariavel } from '../../lib/contratoDocumento'
import { PageHeader, Secao } from '../../components/ui/kit'
import toast from 'react-hot-toast'

export default function TemplateEditor() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const isEdit = !!id
  const [name, setName] = useState('')
  const [content, setContent] = useState('')

  useQuery({
    queryKey: ['template', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('contract_templates').select('*').eq('id', id).single()
      if (error) throw error
      setName(data.name)
      setContent(data.content)
      return data
    },
    enabled: isEdit,
  })

  const mutation = useMutation({
    mutationFn: async () => {
      if (isEdit) {
        const { error } = await supabase.from('contract_templates').update({ name, content }).eq('id', id)
        if (error) throw error
      } else {
        const { error } = await supabase.from('contract_templates').insert({ name, content })
        if (error) throw error
      }
    },
    onSuccess: () => {
      toast.success('Template salvo!')
      qc.invalidateQueries({ queryKey: ['contract-templates'] })
      navigate('/templates')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const copyVariable = (v: string) => {
    navigator.clipboard.writeText(v)
    toast.success('Variável copiada!')
  }

  const handleSubmit = (e: FormEvent) => { e.preventDefault(); mutation.mutate() }

  const listaVariaveis = (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-0.5">
      {VARIAVEIS_CONTRATO.map(k => (
        <button
          key={k}
          type="button"
          onClick={() => copyVariable(tokenVariavel(k))}
          className="group text-left px-2.5 py-2 rounded-lg hover:bg-ink-50 flex items-start gap-2 min-h-[40px] transition-colors"
        >
          <Copy size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-ink-400 group-hover:text-primary-700" />
          <span className="min-w-0">
            <span className="font-mono text-[12px] text-ink-900 block break-all">{tokenVariavel(k)}</span>
            <span className="text-[12px] text-ink-500">{ROTULO_VARIAVEL[k]}</span>
          </span>
        </button>
      ))}
    </div>
  )

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <PageHeader
        voltar={
          <button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm max-md:h-10 -ml-2.5">
            <ArrowLeft size={16} strokeWidth={1.75} /> Voltar
          </button>
        }
        title={isEdit ? 'Editar modelo' : 'Novo modelo'}
      />

      <form onSubmit={handleSubmit} className="flex flex-col lg:flex-row lg:items-start gap-5">
        <div className="flex-1 min-w-0 space-y-5">
          {/* Celular: as variáveis ficam recolhidas acima do texto; no computador, na lateral */}
          <Secao titulo="Variáveis" resumo="Clique para copiar" className="lg:hidden" semPadding>
            <div className="p-2">{listaVariaveis}</div>
          </Secao>
          <section className="card p-4 md:p-5 space-y-4">
            <div>
              <label className="label" htmlFor="tpl-nome">Nome do modelo *</label>
              <input id="tpl-nome" className="input" required value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="tpl-conteudo">Conteúdo</label>
              <textarea
                id="tpl-conteudo"
                className="input font-mono text-[13px] leading-relaxed"
                rows={22}
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder="Digite o conteúdo do contrato aqui..."
              />
            </div>
          </section>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
            <button type="button" className="btn-secondary" onClick={() => navigate(-1)}>Cancelar</button>
            <button type="submit" className="btn-primary" disabled={mutation.isPending}>{mutation.isPending ? 'Salvando...' : 'Salvar'}</button>
          </div>
        </div>

        <aside className="hidden lg:block lg:w-64 lg:flex-shrink-0">
          <div className="card lg:sticky lg:top-4">
            <div className="card-head">
              <h2 className="section-title">Variáveis</h2>
              <span className="text-[12.5px] text-ink-500">Clique para copiar</span>
            </div>
            <div className="p-2 max-h-[70vh] overflow-y-auto">{listaVariaveis}</div>
          </div>
        </aside>
      </form>
    </div>
  )
}
