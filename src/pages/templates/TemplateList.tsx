import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Plus, Copy, Trash2, Edit, FileText } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate } from '../../lib/utils'
import { SkeletonRows } from '../../components/ui/Skeleton'
import { PageHeader, Stamp } from '../../components/ui/kit'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'

export default function TemplateList() {
  const navigate = useNavigate()
  const qc = useQueryClient()

  const { data: templates, isLoading } = useQuery({
    queryKey: ['contract-templates'],
    queryFn: async () => {
      const { data, error } = await supabase.from('contract_templates').select('*').order('updated_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const duplicate = useMutation({
    mutationFn: async (id: string) => {
      const t = templates?.find(t => t.id === id)
      if (!t) return
      const { error } = await supabase.from('contract_templates').insert({ name: t.name + ' (cópia)', content: t.content })
      if (error) throw error
    },
    onSuccess: () => { toast.success('Template duplicado!'); qc.invalidateQueries({ queryKey: ['contract-templates'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteTemplate = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('contract_templates').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Template excluído!'); qc.invalidateQueries({ queryKey: ['contract-templates'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="space-y-5">
      {/* 12/2026: mesmo nome do menu ("Modelos de contrato") */}
      <PageHeader
        title="Modelos de contrato"
        actions={
          <button onClick={() => navigate('/templates/novo')} className="btn-primary">
            <Plus size={16} strokeWidth={1.75} /> Novo modelo
          </button>
        }
      />

      {isLoading ? (
        <SkeletonRows count={4} />
      ) : templates?.length === 0 ? (
        <div className="card empty-state">
          <FileText size={22} strokeWidth={1.75} className="text-ink-400 mx-auto mb-3" />
          <p className="empty-title">Nenhum template cadastrado</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="rtable">
            <thead>
              <tr>
                <th>Modelo</th>
                <th>Atualizado em</th>
                <th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {templates?.map(t => (
                <tr key={t.id} className="cursor-pointer" onClick={() => navigate(`/templates/${t.id}/editar`)}>
                  <td data-label="Modelo" className="font-semibold text-ink-900">{t.name}</td>
                  <td data-label="Atualizado em"><Stamp>{formatDate(t.updated_at)}</Stamp></td>
                  <td className="actions !justify-end" data-label="">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); navigate(`/templates/${t.id}/editar`) }}
                        className="btn-icon max-md:w-11 max-md:h-11" title="Editar" aria-label={`Editar ${t.name}`}
                      >
                        <Edit size={16} strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); duplicate.mutate(t.id) }}
                        className="btn-icon max-md:w-11 max-md:h-11" title="Duplicar" aria-label={`Duplicar ${t.name}`}
                      >
                        <Copy size={16} strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        onClick={async e => { e.stopPropagation(); if (await confirmar({ titulo: 'Excluir template?', perigo: true })) deleteTemplate.mutate(t.id) }}
                        className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700" title="Excluir" aria-label={`Excluir ${t.name}`}
                      >
                        <Trash2 size={16} strokeWidth={1.75} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
