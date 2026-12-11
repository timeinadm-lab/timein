import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Plus, Search, Building2, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, daysUntil, hojeISO } from '../../lib/utils'
import { vinculoEncerrado } from '../../lib/vinculo'
import Pagination from '../../components/ui/Pagination'
import DeletePinModal from '../../components/ui/DeletePinModal'
import { SkeletonRows, EmptyState } from '../../components/ui/Skeleton'
import { PageHeader, Pill, Stamp } from '../../components/ui/kit'
import toast from 'react-hot-toast'

export default function ClientList() {
  // Clientes: recrutador tem os mesmos direitos do chefe (só pagamentos são exclusivos do chefe)
  const canManageClient = true
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null)
  const PAGE_SIZE = 12

  const { data: clients, isLoading } = useQuery({
    queryKey: ['clients', search],
    queryFn: async () => {
      let q = supabase.from('clients').select('*,supervisor:user_profiles(full_name)').order('name')
      if (search) q = q.ilike('name', `%${search}%`)
      const { data, error } = await q
      if (error) throw error
      return data || []
    },
  })

  // Cobertura: quantos colaboradores ATIVOS cada cliente tem vinculados hoje.
  // Vínculo encerrado não conta — senão um cliente abandonado ficaria verde
  // pra sempre por causa de um freela que acabou mês passado.
  const { data: coberturaPorCliente } = useQuery({
    queryKey: ['clients-cobertura'],
    queryFn: async () => {
      const hoje = hojeISO()
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('client_id, contract_end_date, ended_at, employee:employees(status)')
      if (error) throw error
      const mapa: Record<string, number> = {}
      for (const l of data || []) {
        if ((l as { employee?: { status?: string } }).employee?.status !== 'Ativo') continue
        if (vinculoEncerrado(l, hoje)) continue
        if (!l.client_id) continue
        mapa[l.client_id] = (mapa[l.client_id] || 0) + 1
      }
      return mapa
    },
  })

  const deleteClient = useMutation({
    mutationFn: async (clientId: string) => {
      // Trava: não apaga cliente com vínculo
      const { data: linksData } = await supabase.from('employee_client_links').select('id').eq('client_id', clientId).limit(1)
      if (linksData?.length) throw new Error('Este cliente tem colaboradores vinculados. Desligue-os antes de excluir.')
      await supabase.from('vacancies').update({ unit_id: null }).eq('client_id', clientId)
      await supabase.from('client_units').delete().eq('client_id', clientId)
      await supabase.from('client_locations').delete().eq('client_id', clientId)
      await supabase.from('client_contracts').delete().eq('client_id', clientId)
      await supabase.from('shared_documents').delete().eq('client_id', clientId)
      const { error } = await supabase.from('clients').delete().eq('id', clientId)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Cliente excluído.')
      qc.invalidateQueries({ queryKey: ['clients'] })
      setConfirmDelete(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const paginated = clients?.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) ?? []

  return (
    <div className="space-y-5">
      <PageHeader
        title="Clientes"
        subtitle={clients ? `${clients.length} ${clients.length === 1 ? 'cliente' : 'clientes'}` : undefined}
        actions={canManageClient && (
          <button onClick={() => navigate('/clientes/novo')} className="btn-primary">
            <Plus size={16} strokeWidth={1.75} /> Novo cliente
          </button>
        )}
      />

      <div className="toolbar">
        <label className="search-field">
          <Search size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
          <input
            placeholder="Buscar por nome..."
            aria-label="Buscar cliente por nome"
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1) }}
          />
        </label>
      </div>

      {isLoading ? (
        <SkeletonRows count={6} />
      ) : clients?.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="Nenhum cliente encontrado"
          hint={search ? 'Tente buscar por outro nome.' : 'Cadastre seu primeiro cliente para começar a vincular colaboradores.'}
          actionLabel={canManageClient && !search ? 'Novo cliente' : undefined}
          onAction={canManageClient && !search ? () => navigate('/clientes/novo') : undefined}
        />
      ) : (
        <div className="card overflow-hidden">
          <table className="rtable">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Contato</th>
                <th>Colaboradores</th>
                <th>Contrato</th>
                <th className="w-12"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {paginated.map(c => {
                const days = daysUntil(c.contract_end)
                // Cobertura: nenhum = vermelho, abaixo da meta = amarelo,
                // meta batida = verde. Mede quem está atendendo hoje —
                // coisa que a vaga não mede (vaga é recrutamento).
                const meta = (c as { target_employees?: number }).target_employees ?? 1
                const tem = coberturaPorCliente?.[c.id] ?? 0
                return (
                  <tr key={c.id} className="cursor-pointer" onClick={() => navigate(`/clientes/${c.id}`)}>
                    <td data-label="Cliente" className="font-semibold text-ink-900">{c.name}</td>
                    <td data-label="Contato">
                      {c.contact_name || c.contact_phone ? (
                        <div className="min-w-0">
                          {c.contact_name && <p className="truncate">{c.contact_name}</p>}
                          {c.contact_phone && <p className="text-[13px] text-ink-500 tnum">{c.contact_phone}</p>}
                        </div>
                      ) : <span className="text-ink-400">—</span>}
                    </td>
                    <td data-label="Colaboradores">
                      {tem === 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-red-700">
                          <span className="dot dot-late" /> Nenhum colaborador vinculado
                        </span>
                      ) : tem < meta ? (
                        <Pill tom="attention">{tem} de {meta} colaboradores</Pill>
                      ) : (
                        // 04/12/2026: "2/1 colaborador vinculados" confundia. Agora: "2 colaboradores" ou "1 de 2 colaboradores"
                        <Pill tom="done">{tem} colaborador{tem > 1 ? 'es' : ''}</Pill>
                      )}
                    </td>
                    <td data-label="Contrato">
                      {c.contract_end ? (
                        <span className="inline-flex items-center gap-2 flex-wrap justify-end md:justify-start">
                          <Stamp atrasado={days !== null && days < 0}>{formatDate(c.contract_end)}</Stamp>
                          {days !== null && (
                            days < 0 ? <Pill tom="late">Vencido</Pill>
                            : days <= 15 ? <Pill tom="attention">{days === 0 ? 'Vence hoje' : `${days}d`}</Pill>
                            : <span className="text-[13px] text-ink-500 tnum">{days}d</span>
                          )}
                        </span>
                      ) : <span className="text-ink-500">Indeterminado</span>}
                    </td>
                    <td className="actions !justify-end" data-label="">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setConfirmDelete({ id: c.id, name: c.name }) }}
                        className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700"
                        title="Excluir cliente"
                        aria-label={`Excluir cliente ${c.name}`}
                      >
                        <Trash2 size={16} strokeWidth={1.75} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <Pagination page={page} total={clients?.length ?? 0} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      )}

      <DeletePinModal
        open={!!confirmDelete}
        title="Excluir cliente?"
        description={confirmDelete ? `Remove ${confirmDelete.name} e seus dados (unidades, contratos, documentos). Só é possível se não houver colaboradores vinculados.` : ''}
        confirmLabel="Excluir cliente"
        onConfirmed={async () => { if (confirmDelete) await deleteClient.mutateAsync(confirmDelete.id) }}
        onClose={() => setConfirmDelete(null)}
      />
    </div>
  )
}
