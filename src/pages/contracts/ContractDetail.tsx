import { useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Edit, Plus, FileDown } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatDate } from '../../lib/utils'
import { nomeArquivoContrato } from '../../lib/contratoDocumento'
import { baixarBlob, blobDoContrato } from '../../lib/contratoPdf'
import { anexarNoVinculo, enviarPdfContrato } from '../../lib/anexarContrato'
import { SignedLink } from '../../components/ui/SignedFile'
import { SkeletonDetail } from '../../components/ui/Skeleton'
import { PageHeader, Cartao, Pill, Stamp } from '../../components/ui/kit'
import toast from 'react-hot-toast'

export default function ContractDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [showVisitForm, setShowVisitForm] = useState(false)
  const [gerando, setGerando] = useState(false)
  const [visit, setVisit] = useState({ visit_date: '', supervisor_id: '', supervisor_name: '', observations: '' })

  const { data: contract } = useQuery({
    queryKey: ['contract', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts')
        .select('*,supervisor:user_profiles(full_name),employee:employees(id,full_name),client:clients(id,name)')
        .eq('id', id).single()
      if (error) throw error
      return data
    },
  })

  const { data: visits } = useQuery({
    queryKey: ['supervision-visits', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('supervision_visits').select('*,supervisor:user_profiles!supervisor_id(full_name)').eq('contract_id', id).order('visit_date', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const { data: supervisors } = useQuery({
    queryKey: ['user-profiles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id,full_name').order('full_name')
      if (error) throw error
      return data || []
    },
  })

  const addVisit = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('supervision_visits').insert({
        contract_id: id,
        visit_date: visit.visit_date,
        supervisor_id: visit.supervisor_id || null,
        supervisor_name: visit.supervisor_name || null,
        observations: visit.observations || null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Visita registrada!')
      qc.invalidateQueries({ queryKey: ['supervision-visits', id] })
      setShowVisitForm(false)
      setVisit({ visit_date: '', supervisor_id: '', supervisor_name: '', observations: '' })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const pessoa = (Array.isArray(contract?.employee) ? contract?.employee[0] : contract?.employee) as { id?: string; full_name?: string } | null
  const cliente = (Array.isArray(contract?.client) ? contract?.client[0] : contract?.client) as { id?: string; name?: string } | null

  const gerarPdf = async (anexar: boolean) => {
    if (!contract?.content) { toast.error('Este contrato não tem texto para gerar o PDF.'); return }
    if (!contract.employee_id) { toast.error('Ligue o contrato a um colaborador antes de gerar o PDF.'); return }
    setGerando(true)
    try {
      const nomePessoa = pessoa?.full_name || ''
      const nomeCliente = contract.client_name || cliente?.name || ''
      const blob = await blobDoContrato({
        titulo: 'Contrato de prestação de serviços',
        linha: [nomePessoa, nomeCliente].filter(Boolean).join(' · '),
        corpo: contract.content,
      })
      const path = await enviarPdfContrato(contract.employee_id, blob, contract.link_id)
      const { error } = await supabase.from('contracts').update({ file_url: path }).eq('id', id)
      if (error) throw error
      if (anexar && contract.link_id) {
        await anexarNoVinculo({
          employeeId: contract.employee_id,
          linkId: contract.link_id,
          path,
          clientName: nomeCliente,
        })
      }
      baixarBlob(blob, nomeArquivoContrato(nomePessoa, nomeCliente))
      toast.success(anexar && contract.link_id ? 'PDF gerado e anexado ao vínculo.' : 'PDF gerado.')
      qc.invalidateQueries({ queryKey: ['contract', id] })
      qc.invalidateQueries({ queryKey: ['contracts'] })
      qc.invalidateQueries({ queryKey: ['avisos-sino'] })
      qc.invalidateQueries({ queryKey: ['employee-links'] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setGerando(false)
    }
  }

  if (!contract) return <SkeletonDetail />

  const supervisorNome = (contract as { supervisor?: { full_name: string } }).supervisor?.full_name

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <PageHeader
        voltar={
          <button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm max-md:h-10 -ml-2.5">
            <ArrowLeft size={16} strokeWidth={1.75} /> Voltar
          </button>
        }
        title={contract.client_name || 'Contrato'}
        subtitle={contract.signed
          ? <Pill tom="done">Assinado em {formatDate(contract.signed_at)}</Pill>
          : <Pill tom="attention">Assinatura pendente</Pill>}
        actions={
          <button onClick={() => navigate(`/contratos/${id}/editar`)} className="btn-secondary">
            <Edit size={16} strokeWidth={1.75} /> Editar
          </button>
        }
      />

      <section className="card p-4 md:p-5">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
          <div>
            <dt className="lbl">Colaborador</dt>
            <dd className="mt-1">
              {pessoa?.id
                ? <button className="font-medium text-primary-700 hover:underline text-left" onClick={() => navigate(`/colaboradores/${pessoa.id}`)}>{pessoa.full_name}</button>
                : '—'}
            </dd>
          </div>
          <div>
            <dt className="lbl">Cliente</dt>
            <dd className="mt-1">
              {cliente?.id
                ? <button className="font-medium text-primary-700 hover:underline text-left" onClick={() => navigate(`/clientes/${cliente.id}`)}>{contract.client_name || cliente.name}</button>
                : (contract.client_name || '—')}
            </dd>
          </div>
          <div>
            <dt className="lbl">Período</dt>
            <dd className="mt-1 flex items-center gap-2 flex-wrap">
              <Stamp>{formatDate(contract.start_date)}</Stamp>
              <span className="text-ink-400" aria-hidden>→</span>
              <Stamp>{formatDate(contract.end_date)}</Stamp>
            </dd>
          </div>
          <div><dt className="lbl">Tipo</dt><dd className="mt-1">{contract.type}</dd></div>
          <div><dt className="lbl">Responsável</dt><dd className="mt-1">{contract.employee_responsible || '-'}</dd></div>
          <div><dt className="lbl">Supervisor</dt><dd className="mt-1">{supervisorNome || '-'}</dd></div>
          {contract.observations && (
            <div className="sm:col-span-2"><dt className="lbl">Observações</dt><dd className="mt-1 whitespace-pre-wrap">{contract.observations}</dd></div>
          )}
        </dl>
      </section>

      <Cartao
        titulo="Texto do contrato"
        acao={
          <div className="flex flex-wrap gap-2">
            {contract.file_url && (
              <SignedLink value={contract.file_url} bucket="arquivos" className="btn-secondary btn-sm max-md:h-10">
                Abrir PDF salvo
              </SignedLink>
            )}
            <button className="btn-secondary btn-sm max-md:h-10" disabled={gerando || !contract.content} onClick={() => gerarPdf(false)}>
              <FileDown size={14} strokeWidth={1.75} /> {gerando ? 'Gerando…' : 'Gerar PDF'}
            </button>
            {contract.link_id && (
              <button className="btn-primary btn-sm max-md:h-10" disabled={gerando || !contract.content} onClick={() => gerarPdf(true)}>
                {gerando ? 'Gerando…' : 'Gerar e anexar ao vínculo'}
              </button>
            )}
          </div>
        }
      >
        {contract.content
          ? <pre className="text-sm text-ink-800 whitespace-pre-wrap font-sans leading-relaxed max-h-[28rem] overflow-auto bg-ink-50 border border-line-soft rounded-lg p-3 md:p-4">{contract.content}</pre>
          : <p className="text-sm text-ink-500">Este registro não tem texto. Edite e escolha um modelo para preencher.</p>}
      </Cartao>

      <Cartao
        semPadding
        titulo={
          <>
            Visitas de supervisão
            {/* 0/0 não informa nada: só aparece quando há visita ou meta */}
            {(visits?.length || contract.supervision_visits_per_month) ? (
              <span className="text-[13px] font-medium text-ink-500">
                <Stamp className="stamp-plain">{visits?.length || 0}/{contract.supervision_visits_per_month || 0}</Stamp> no mês
              </span>
            ) : null}
          </>
        }
        acao={
          !showVisitForm && (
            <button onClick={() => setShowVisitForm(true)} className="btn-secondary btn-sm max-md:h-10">
              <Plus size={14} strokeWidth={1.75} /> Registrar visita
            </button>
          )
        }
      >
        {showVisitForm && (
          <div className="p-4 md:p-5 bg-ink-50 border-b border-line space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label">Data *</label>
                <input className="input" type="date" value={visit.visit_date} onChange={e => setVisit(p => ({ ...p, visit_date: e.target.value }))} required />
              </div>
              <div>
                <label className="label">Supervisor</label>
                <select className="input" value={visit.supervisor_id} onChange={e => setVisit(p => ({ ...p, supervisor_id: e.target.value }))}>
                  <option value="">Selecionar ou digitar abaixo</option>
                  {supervisors?.map(s => <option key={s.id} value={s.id}>{s.full_name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Supervisor (texto livre)</label>
                <input className="input" placeholder="Nome do supervisor" value={visit.supervisor_name} onChange={e => setVisit(p => ({ ...p, supervisor_name: e.target.value }))} />
              </div>
              <div>
                <label className="label">Observação</label>
                <input className="input" value={visit.observations} onChange={e => setVisit(p => ({ ...p, observations: e.target.value }))} />
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button className="btn-secondary" onClick={() => setShowVisitForm(false)}>Cancelar</button>
              <button className="btn-primary" onClick={() => addVisit.mutate()} disabled={!visit.visit_date}>Salvar</button>
            </div>
          </div>
        )}
        {visits?.length === 0 ? (
          <p className="px-4 md:px-5 py-6 text-sm text-ink-500 text-center">Nenhuma visita registrada</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {visits?.map(v => (
              <li key={v.id} className="px-4 md:px-5 py-3 flex items-start gap-4">
                <Stamp className="pt-0.5 w-[88px] shrink-0">{formatDate(v.visit_date)}</Stamp>
                <div className="min-w-0">
                  <p className="text-sm text-ink-900">{(v as { supervisor?: { full_name: string } }).supervisor?.full_name || v.supervisor_name || 'Sem supervisor'}</p>
                  {v.observations && <p className="text-[13px] text-ink-500 mt-0.5">{v.observations}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Cartao>
    </div>
  )
}
