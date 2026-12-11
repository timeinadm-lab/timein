import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Plus, Search, FileText } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, daysUntil, semAcento } from '../../lib/utils'
import Pagination from '../../components/ui/Pagination'
import { SkeletonRows } from '../../components/ui/Skeleton'
import { PageHeader, Pill, Stamp, Segmentos } from '../../components/ui/kit'

export default function ContractList() {
  const navigate = useNavigate()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [filterSigned, setFilterSigned] = useState('')
  const PAGE_SIZE = 20

  const { data: contracts, isLoading } = useQuery({
    queryKey: ['contracts'],
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts')
        .select('*,supervisor:user_profiles(full_name),employee:employees(full_name),client:clients(name)')
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const nome = (v: { full_name?: string } | { full_name?: string }[] | null | undefined) => {
    const u = Array.isArray(v) ? v[0] : v
    return u?.full_name || ''
  }
  const nomeCliente = (c: { client_name?: string | null; client?: { name?: string } | { name?: string }[] | null }) => {
    if (c.client_name) return c.client_name
    const u = Array.isArray(c.client) ? c.client[0] : c.client
    return u?.name || ''
  }
  const filtrados = (contracts || []).filter(c => {
    if (filterSigned === 'sim' && !c.signed) return false
    if (filterSigned === 'nao' && c.signed) return false
    const t = semAcento(search.trim())
    if (!t) return true
    return semAcento(`${nomeCliente(c)} ${nome(c.employee)}`).includes(t)
  })
  const paginated = filtrados.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  return (
    <div className="space-y-5">
      <PageHeader
        title="Contratos"
        actions={
          <button onClick={() => navigate('/contratos/novo')} className="btn-primary">
            <Plus size={16} strokeWidth={1.75} /> Novo contrato
          </button>
        }
      />

      <div className="toolbar">
        <label className="search-field">
          <Search size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
          <input
            placeholder="Buscar cliente ou colaborador..."
            aria-label="Buscar cliente ou colaborador"
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1) }}
          />
        </label>
        <Segmentos
          rotulo="Assinatura"
          valor={filterSigned}
          onChange={setFilterSigned}
          opcoes={[
            { valor: '', rotulo: 'Todos' },
            { valor: 'sim', rotulo: 'Assinados' },
            { valor: 'nao', rotulo: 'Não assinados' },
          ]}
        />
      </div>

      {isLoading ? (
        <SkeletonRows count={6} />
      ) : filtrados.length === 0 ? (
        <div className="card empty-state">
          <FileText size={22} strokeWidth={1.75} className="text-ink-400 mx-auto mb-3" />
          <p className="empty-title">Nenhum contrato encontrado</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="rtable">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Colaborador</th>
                <th>Tipo</th>
                <th>Início</th>
                <th>Fim</th>
                <th>Assinatura</th>
                <th>Supervisor</th>
                <th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {paginated.map(c => {
                const days = daysUntil(c.end_date)
                const supervisor = (c as { supervisor?: { full_name: string } }).supervisor?.full_name
                return (
                  <tr key={c.id} className="cursor-pointer" onClick={() => navigate(`/contratos/${c.id}`)}>
                    <td data-label="Cliente" className="font-semibold text-ink-900">{nomeCliente(c) || '-'}</td>
                    <td data-label="Colaborador">{nome(c.employee) || '—'}</td>
                    <td data-label="Tipo" className="text-ink-500">{c.type}</td>
                    <td data-label="Início"><Stamp>{formatDate(c.start_date)}</Stamp></td>
                    <td data-label="Fim">
                      <span className="inline-flex items-center gap-2 flex-wrap justify-end md:justify-start">
                        <Stamp atrasado={days !== null && days < 0}>{formatDate(c.end_date)}</Stamp>
                        {days !== null && (
                          days < 0 ? <Pill tom="late">Vencido</Pill>
                          : days <= 15 ? <Pill tom="attention">{days}d</Pill>
                          : <span className="text-[13px] text-ink-500 tnum">{days}d</span>
                        )}
                      </span>
                    </td>
                    <td data-label="Assinatura">
                      {c.signed ? <Pill tom="done">Assinado</Pill> : <Pill tom="attention">Pendente</Pill>}
                    </td>
                    {/* No celular, supervisor vazio não ocupa linha (como era no cartão antigo) */}
                    <td data-label="Supervisor" className={`text-ink-500 ${supervisor ? '' : '!hidden md:!table-cell'}`}>{supervisor || '-'}</td>
                    <td className="actions !justify-end" data-label="">
                      <button className="btn-ghost btn-sm max-md:h-10" onClick={e => { e.stopPropagation(); navigate(`/contratos/${c.id}/editar`) }}>Editar</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <Pagination page={page} total={filtrados.length} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      )}
    </div>
  )
}
