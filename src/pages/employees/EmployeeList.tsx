import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Plus, Search, Download, AlertCircle, ChevronRight, Star, X, MessageCircle } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate, getInitials, hojeISO, semAcento, formatWhatsApp, corDoAvatar } from '../../lib/utils'
import { vinculoEncerrado } from '../../lib/vinculo'
import { SignedImage } from '../../components/ui/SignedFile'
import { exportColaboradoresExcel } from '../../lib/colaboradoresExcel'
import toast from 'react-hot-toast'
import Pagination from '../../components/ui/Pagination'
import { SkeletonRows, EmptyState } from '../../components/ui/Skeleton'
import { PageHeader, Pill, Stamp, Segmentos } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'

const FAVORITES_KEY = '__favorites__'
const ACTING_KEY = '__acting__'

// UF pela faixa de CEP (padrão dos Correios) — permite filtrar por estado
// mesmo quando só o CEP foi cadastrado
const CEP_UF: [number, number, string][] = [
  [1000, 19999, 'SP'], [20000, 28999, 'RJ'], [29000, 29999, 'ES'], [30000, 39999, 'MG'],
  [40000, 48999, 'BA'], [49000, 49999, 'SE'], [50000, 56999, 'PE'], [57000, 57999, 'AL'],
  [58000, 58999, 'PB'], [59000, 59999, 'RN'], [60000, 63999, 'CE'], [64000, 64999, 'PI'],
  [65000, 65999, 'MA'], [66000, 68899, 'PA'], [68900, 68999, 'AP'], [69000, 69299, 'AM'],
  [69300, 69399, 'RR'], [69400, 69899, 'AM'], [69900, 69999, 'AC'], [70000, 72799, 'DF'],
  [72800, 72999, 'GO'], [73000, 73699, 'DF'], [73700, 76799, 'GO'], [76800, 76999, 'RO'],
  [77000, 77999, 'TO'], [78000, 78899, 'MT'], [78900, 78999, 'RO'], [79000, 79999, 'MS'],
  [80000, 87999, 'PR'], [88000, 89999, 'SC'], [90000, 99999, 'RS'],
]
function cepToUF(zip?: string | null): string | null {
  const digits = (zip || '').replace(/\D/g, '')
  if (digits.length < 5) return null
  const n = Number(digits.slice(0, 5))
  return CEP_UF.find(([a, b]) => n >= a && n <= b)?.[2] ?? null
}

// Situação da pessoa (repaginação 12/2026): Ativo = ponto verde, Ocioso pede
// atenção (sem cliente), Inativo apagado
const TOM_STATUS: Record<string, Tom> = { Ativo: 'today', Ocioso: 'attention', Inativo: 'muted' }

function Avatar({ nome, foto, grande }: { nome: string; foto?: string | null; grande?: boolean }) {
  const tam = grande ? 'w-10 h-10 text-sm' : 'w-9 h-9 text-xs'
  const iniciais = <div className={`${tam} rounded-full flex items-center justify-center font-semibold flex-shrink-0 ${corDoAvatar(nome)}`}>{getInitials(nome)}</div>
  return foto
    ? <SignedImage value={foto} bucket="fotos de funcionários" alt={nome} className={`${tam} rounded-full object-cover flex-shrink-0`} fallback={iniciais} />
    : iniciais
}

// Documento pendente: âmbar = precisa de atenção (antes era vermelho)
function DocPendente() {
  return (
    <span title="Tem documento pendente" className="inline-flex shrink-0">
      <AlertCircle size={15} strokeWidth={1.75} className="text-amber-600" aria-label="Tem documento pendente" />
    </span>
  )
}

export default function EmployeeList() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('Ativo')
  const [cityFilter, setCityFilter] = useState('')
  const [ufFilter, setUfFilter] = useState('')
  const [page, setPage] = useState(1)
  const PAGE_SIZE = 50

  // A busca é feita aqui, não no banco: o banco só achava pelo nome exato e
  // com acento ("debora" não achava "Débora"). Agora acha sem acento e também
  // por CPF, telefone, e-mail, cidade e pelo cliente onde a pessoa trabalha.
  const { data: employees, isLoading } = useQuery({
    queryKey: ['employees', status],
    queryFn: async () => {
      let q = supabase.from('employees').select('id,full_name,role,status,admission_date,photo_url,email,whatsapp,phone,cpf,is_favorite,address_city,address_zip')
      if (status === FAVORITES_KEY) {
        q = q.eq('is_favorite', true)
      } else if (status && status !== ACTING_KEY) {
        q = q.eq('status', status)
      }
      q = q.order('is_favorite', { ascending: false }).order('full_name')
      const { data, error } = await q
      if (error) throw error
      return data || []
    },
  })

  // Vínculos ativos por colaborador — pro filtro "Atuando", a contagem na linha
  // e para mostrar (e buscar) em qual cliente a pessoa está
  const { data: vinculosAtivos } = useQuery({
    queryKey: ['employee-active-link-counts'],
    queryFn: async () => {
      const today = hojeISO()
      const { data, error } = await supabase.from('employee_client_links').select('employee_id, contract_end_date, ended_at, client:clients(name)')
      if (error) throw error
      const map = new Map<string, string[]>()
      for (const l of (data || []) as { employee_id: string; contract_end_date?: string | null; ended_at?: string | null; client?: { name?: string } | { name?: string }[] }[]) {
        if (vinculoEncerrado(l, today)) continue
        const c = Array.isArray(l.client) ? l.client[0] : l.client
        map.set(l.employee_id, [...(map.get(l.employee_id) || []), c?.name || 'Cliente'])
      }
      return map
    },
  })
  const linkCounts = { get: (id: string) => vinculosAtivos?.get(id)?.length }

  const termo = semAcento(search.trim())
  const digitos = search.replace(/\D/g, '')

  // Filtros locais: busca, atuando, cidade e UF (derivada do CEP)
  const filtered = (employees ?? []).filter(e => {
    if (termo) {
      const campos = [e.full_name, e.role, e.email, e.address_city, ...(vinculosAtivos?.get(e.id) || [])]
        .filter(Boolean).map(v => semAcento(String(v)))
      const porTexto = campos.some(c => c.includes(termo))
      const porNumero = digitos.length >= 3 && [e.cpf, e.whatsapp, e.phone].some(v => String(v || '').replace(/\D/g, '').includes(digitos))
      if (!porTexto && !porNumero) return false
    }
    if (status === ACTING_KEY && !linkCounts.get(e.id)) return false
    if (cityFilter && (e.address_city || '').trim().toLowerCase() !== cityFilter.toLowerCase()) return false
    if (ufFilter && cepToUF(e.address_zip) !== ufFilter) return false
    return true
  })

  const cityOptions = [...new Set((employees ?? []).map(e => (e.address_city || '').trim()).filter(Boolean))].sort()
  const ufOptions = [...new Set((employees ?? []).map(e => cepToUF(e.address_zip)).filter(Boolean) as string[])].sort()

  const { data: pendingDocs } = useQuery({
    queryKey: ['employees-pending-docs'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employee_documents').select('employee_id').eq('status', 'Pendente')
      if (error) throw error
      return new Set(data?.map(d => d.employee_id) ?? [])
    },
  })

  const toggleFavorite = useMutation({
    mutationFn: async ({ id, val }: { id: string; val: boolean }) => {
      const { error } = await supabase.from('employees').update({ is_favorite: val }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employees'] }),
  })

  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  // Excel de verdade (.xlsx) de quem está na lista filtrada: vínculo, clientes,
  // contrato, salário, dias de pagamento e dados pessoais
  const [exportando, setExportando] = useState(false)
  const handleExport = async () => {
    if (!filtered.length || exportando) return
    setExportando(true)
    try { await exportColaboradoresExcel(filtered.map(e => e.id), cepToUF) }
    catch (e) { toast.error('Não consegui gerar o Excel: ' + (e as Error).message) }
    finally { setExportando(false) }
  }

  const filterTabs = [
    { label: 'Favoritos', value: FAVORITES_KEY },
    { label: 'Ativos', value: 'Ativo' },
    { label: 'Atuando', value: ACTING_KEY },
    { label: 'Inativos', value: 'Inativo' },
    { label: 'Ociosos', value: 'Ocioso' },
    { label: 'Todos', value: '' },
  ]

  const clientesDe = (id: string) => vinculosAtivos?.get(id) ?? []

  // Estrela de favorito: tinta (não amarelo) — amarelo no sistema é "atenção"
  const estrela = (id: string, isFav: boolean, celular?: boolean) => (
    <button
      type="button"
      onClick={ev => { ev.stopPropagation(); toggleFavorite.mutate({ id, val: !isFav }) }}
      className={`btn-icon ${celular ? 'w-10 h-10' : ''} ${isFav ? 'text-ink-800' : 'text-ink-400'}`}
      title={isFav ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
      aria-label={isFav ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
      aria-pressed={isFav}
    >
      <Star size={16} strokeWidth={1.75} fill={isFav ? 'currentColor' : 'none'} />
    </button>
  )

  return (
    <div className="space-y-5">
      <PageHeader
        title={<>Colaboradores{employees && <span className="ml-2 font-mono text-base font-medium text-ink-400 align-middle">{filtered.length}</span>}</>}
        actions={<>
          <button onClick={handleExport} disabled={exportando} className="btn-secondary" title="Baixar Excel de quem está na lista" aria-label="Baixar Excel de quem está na lista">
            <Download size={16} strokeWidth={1.75} /><span className="hidden sm:inline">{exportando ? 'Gerando…' : 'Excel'}</span>
          </button>
          <button onClick={() => navigate('/colaboradores/novo')} className="btn-primary"><Plus size={16} strokeWidth={1.75} />Novo</button>
        </>}
      />

      {/* No celular a busca gruda no topo ao rolar: dá para procurar outra
          pessoa sem voltar lá em cima */}
      <div className="toolbar sticky top-[58px] z-10 -mx-4 px-4 py-2 bg-ground md:static md:mx-0 md:px-0 md:py-0 md:bg-transparent">
        <div className="flex flex-wrap items-center gap-2 max-md:w-full">
          <div className="search-field max-sm:basis-full max-md:h-11">
            <Search size={16} strokeWidth={1.75} className="shrink-0 text-ink-400" />
            <input className="max-md:!text-base" placeholder="Procurar por nome, CPF, telefone ou cliente" value={search}
              aria-label="Procurar colaborador"
              onChange={e => { setSearch(e.target.value); setPage(1) }} enterKeyHint="search" />
            {search && (
              <button type="button" onClick={() => { setSearch(''); setPage(1) }} className="-mr-2 w-9 h-9 inline-flex items-center justify-center shrink-0 rounded-md text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label="Limpar busca">
                <X size={14} strokeWidth={1.75} />
              </button>
            )}
          </div>
          {(ufOptions.length > 0 || cityOptions.length > 0) && (
            <div className="flex gap-2 max-sm:w-full">
              {ufOptions.length > 0 && (
                <select className="input w-auto max-sm:flex-1 max-sm:min-w-0" aria-label="Estado" value={ufFilter} onChange={e => { setUfFilter(e.target.value); setPage(1) }}>
                  <option value="">Estado (todos)</option>
                  {ufOptions.map(uf => <option key={uf} value={uf}>{uf}</option>)}
                </select>
              )}
              {cityOptions.length > 0 && (
                <select className="input w-auto max-sm:flex-1 max-sm:min-w-0" aria-label="Cidade" value={cityFilter} onChange={e => { setCityFilter(e.target.value); setPage(1) }}>
                  <option value="">Cidade (todas)</option>
                  {cityOptions.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
            </div>
          )}
        </div>
        {/* No celular os filtros rolam de lado numa linha só */}
        <div className="max-md:w-full overflow-x-auto scrollbar-none [&>.segmented]:flex-nowrap">
          <Segmentos
            rotulo="Situação"
            valor={status}
            opcoes={filterTabs.map(t => ({ valor: t.value, rotulo: t.label }))}
            onChange={v => { setStatus(v); setPage(1) }}
          />
        </div>
      </div>

      {isLoading ? (
        <SkeletonRows count={8} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={status === FAVORITES_KEY ? Star : Search}
          title={status === FAVORITES_KEY ? 'Nenhum favorito ainda' : status === ACTING_KEY ? 'Ninguém atuando com esses filtros' : 'Nenhum colaborador encontrado'}
          hint={status === FAVORITES_KEY ? 'Toque na estrela de um colaborador para favoritá-lo.' : 'Ajuste os filtros ou cadastre um novo.'}
        />
      ) : (
        <div className="card overflow-hidden">
          {/* Computador: tabela com colunas fixas */}
          <div className="hidden md:block">
            <table className="rtable table-fixed">
              <thead>
                <tr>
                  <th>Nome</th>
                  <th className="w-[30%]">Onde atua</th>
                  <th className="w-44">Situação</th>
                  <th className="w-32">Entrou em</th>
                  <th className="w-24"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody>
                {paginated.map(e => {
                  const isFav = !!(e as { is_favorite?: boolean }).is_favorite
                  const clientes = clientesDe(e.id)
                  return (
                    <tr key={e.id} onClick={() => navigate(`/colaboradores/${e.id}`)} className="cursor-pointer">
                      <td data-label="Nome">
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar nome={e.full_name} foto={e.photo_url} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-ink-900 truncate">{e.full_name}</span>
                              {pendingDocs?.has(e.id) && <DocPendente />}
                            </div>
                            <p className="text-xs text-ink-500 truncate">{e.role || 'Cargo não informado'}</p>
                          </div>
                        </div>
                      </td>
                      <td data-label="Onde atua">
                        {clientes.length > 0
                          ? <p className="truncate" title={clientes.join(', ')}>{clientes.join(', ')}</p>
                          : <p className="text-ink-400">Sem cliente no momento</p>}
                      </td>
                      <td data-label="Situação">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Pill tom={TOM_STATUS[e.status]}>{e.status}</Pill>
                          {(linkCounts?.get(e.id) ?? 0) > 1 && (
                            <span className="text-xs text-ink-500" title="Clientes em que atua agora">{linkCounts!.get(e.id)} clientes</span>
                          )}
                        </div>
                      </td>
                      <td data-label="Entrou em"><Stamp>{formatDate(e.admission_date)}</Stamp></td>
                      <td className="actions">
                        <div className="flex items-center justify-end gap-1">
                          {estrela(e.id, isFav)}
                          <ChevronRight size={16} strokeWidth={1.75} className="text-ink-400" />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Celular: cartão compacto — nome, cargo e cliente, situação; WhatsApp e estrela à mão */}
          <ul className="md:hidden divide-y divide-line-soft">
            {paginated.map(e => {
              const isFav = !!(e as { is_favorite?: boolean }).is_favorite
              const clientes = clientesDe(e.id)
              return (
                <li key={e.id} onClick={() => navigate(`/colaboradores/${e.id}`)} className="flex items-start gap-3 pl-4 pr-2 py-3 cursor-pointer hover:bg-ink-50 transition-colors">
                  <Avatar nome={e.full_name} foto={e.photo_url} grande />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-ink-900 truncate">{e.full_name}</span>
                      {pendingDocs?.has(e.id) && <DocPendente />}
                    </div>
                    <p className="text-xs text-ink-500 truncate">
                      {e.role || 'Sem cargo'}
                      {clientes.length > 0 && <> · <span className="text-ink-700">{clientes.join(', ')}</span></>}
                    </p>
                    <div className="mt-1.5 flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-ink-500">
                      <Pill tom={TOM_STATUS[e.status]}>{e.status}</Pill>
                      {(linkCounts?.get(e.id) ?? 0) > 1 && <span title="Clientes em que atua agora">{linkCounts!.get(e.id)} clientes</span>}
                      <span>Entrou em <Stamp className="text-xs">{formatDate(e.admission_date)}</Stamp></span>
                    </div>
                  </div>
                  <div className="flex items-center shrink-0">
                    {/* WhatsApp direto do cartão — no celular é o que mais se faz depois de achar a pessoa */}
                    {e.whatsapp && (
                      <a href={formatWhatsApp(e.whatsapp)}
                        target="_blank" rel="noopener noreferrer" onClick={ev => ev.stopPropagation()}
                        className="btn-icon w-10 h-10" title="Abrir WhatsApp" aria-label="WhatsApp">
                        <MessageCircle size={18} strokeWidth={1.75} />
                      </a>
                    )}
                    {estrela(e.id, isFav, true)}
                  </div>
                </li>
              )
            })}
          </ul>

          <Pagination page={page} total={filtered.length} pageSize={PAGE_SIZE} onChange={setPage} />
        </div>
      )}
    </div>
  )
}
