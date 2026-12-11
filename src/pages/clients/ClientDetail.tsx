import { useState, useRef } from 'react'
import type { ReactNode } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Edit, Plus, Trash2, Upload, FileText, ExternalLink, Check, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { SignedLink } from '../../components/ui/SignedFile'
import DeletePinModal from '../../components/ui/DeletePinModal'
import { SkeletonDetail } from '../../components/ui/Skeleton'
import { PageHeader, Fatos, Fato, Secao, Cartao, Pill, Stamp } from '../../components/ui/kit'
import { formatDate, formatCurrency, serviceTypeLabel, hojeISO } from '../../lib/utils'
import { vinculoEncerrado, diasAteFim } from '../../lib/vinculo'
import { differenceInDays, parseISO } from 'date-fns'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'

export default function ClientDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  // Clientes: recrutador tem os mesmos direitos do chefe (só pagamentos são exclusivos do chefe)
  const canManageClient = true
  const qc = useQueryClient()
  const [tab, setTab] = useState<'dados' | 'contratos' | 'colaboradores' | 'vistorias' | 'unidades' | 'documentos' | 'calendario'>('contratos')
  const [calMonth, setCalMonth] = useState(new Date().toISOString().slice(0, 7))
  const [calDayOpen, setCalDayOpen] = useState<string | null>(null)
  const [docForm, setDocForm] = useState({ topic: '', name: '' })
  const [docFile, setDocFile] = useState<File | null>(null)
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [confirmDeleteClient, setConfirmDeleteClient] = useState(false)

  const deleteClient = useMutation({
    mutationFn: async () => {
      // Trava de segurança: não apaga cliente com vínculo
      const { data: linksData } = await supabase.from('employee_client_links').select('id').eq('client_id', id).limit(1)
      if (linksData?.length) throw new Error('Este cliente tem colaboradores vinculados. Desligue-os antes de excluir.')
      // 19/11/2026: a aba Vagas saiu (pedido do Gabriel: "a gente não tá usando"): vaga antiga não trava mais; só solta a unidade dela
      await supabase.from('vacancies').update({ unit_id: null }).eq('client_id', id)
      // Compromissos da agenda continuam existindo, só perdem o vínculo com o cliente
      await supabase.from('interviews').update({ client_id: null }).eq('client_id', id)

      // Visitas e agenda de vínculos antigos sobrevivem ao desligamento e travavam
      // a exclusão aqui com erro de chave estrangeira sem explicação.
      const CHILD_TABLES = [
        'nutritionist_visits', 'nutritionist_agenda', 'schedule_notices',
        'client_units', 'client_locations', 'client_contracts', 'shared_documents',
      ]
      const failed: string[] = []
      for (const table of CHILD_TABLES) {
        const { error } = await supabase.from(table).delete().eq('client_id', id)
        if (error) { console.warn(`excluir cliente — ${table}:`, error.message); failed.push(table) }
      }
      if (failed.length) {
        throw new Error(`Não foi possível limpar: ${failed.join(', ')}. O cliente NÃO foi excluído.`)
      }

      const { error } = await supabase.from('clients').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Cliente excluído.')
      qc.invalidateQueries({ queryKey: ['clients'] })
      navigate('/clientes')
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploadingId, setUploadingId] = useState<string | null>(null)
  const [newLoc, setNewLoc] = useState({ name: '', hourly_rate: '' })
  const [showLocForm, setShowLocForm] = useState(false)
  const [newUnit, setNewUnit] = useState({ name: '', visit_rate: '', service_type: 'Consultoria' })
  const [showUnitForm, setShowUnitForm] = useState(false)
  const [showContractForm, setShowContractForm] = useState(false)
  const [newContract, setNewContract] = useState({ title: '', contract_number: '', start_date: '', end_date: '', monthly_value: '', status: 'Vigente', notes: '' })

  const { data: client } = useQuery({
    queryKey: ['client', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('*,supervisor:user_profiles(full_name)').eq('id', id).single()
      if (error) throw error
      return data
    },
  })

  const { data: locations } = useQuery({
    queryKey: ['client-locations', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('client_locations').select('*').eq('client_id', id).order('name')
      if (error) throw error
      return data || []
    },
  })

  const { data: links } = useQuery({
    queryKey: ['client-employee-links', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('*,employee:employees(id,full_name,role),payment_dates:employee_payment_dates(day_of_month,amount)')
        .eq('client_id', id)
      if (error) throw error
      return data || []
    },
  })

  const { data: inspections } = useQuery({
    queryKey: ['client-inspections', id],
    queryFn: async () => {
      const links2 = await supabase.from('inspection_links').select('id').eq('client_id', id)
      if (!links2.data?.length) return []
      const ids = links2.data.map(l => l.id)
      const { data, error } = await supabase.from('inspections').select('*,location:client_locations(name)').in('link_id', ids).order('check_in', { ascending: false }).limit(20)
      if (error) throw error
      return data || []
    },
  })

  // ── Contratos dos colaboradores vinculados a este cliente ────────────────
  // O contrato anexado na ficha do colaborador vive em employee_documents e
  // nunca apareceu aqui: as duas abas liam tabelas diferentes, sem ligação.
  // Lemos direto do vínculo (leitura, sem cópia) — duplicar o registro foi o
  // que criou as unidades fantasma, não repetir o padrão.
  const { data: contratosVinculos } = useQuery({
    queryKey: ['client-link-contracts', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('employee_client_links')
        .select('id, contract_file_url, service_type, contract_end_date, ended_at, employee:employees(id, full_name)')
        .eq('client_id', id)
        .not('contract_file_url', 'is', null)
      if (error) throw error
      return data || []
    },
    enabled: tab === 'documentos',
  })

  // ── Documentos compartilhados (anexados aqui ou nas vagas deste cliente) ──
  const { data: sharedDocs } = useQuery({
    queryKey: ['client-shared-docs', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('shared_documents')
        .select('*, vacancy:vacancies(title)')
        .eq('client_id', id)
        .order('topic').order('created_at')
      if (error) throw error
      return data || []
    },
    enabled: tab === 'documentos',
  })

  const uploadClientDoc = async () => {
    if (!docFile || !docForm.name.trim()) { toast.error('Informe o nome e escolha o arquivo'); return }
    setUploadingDoc(true)
    try {
      const ext = docFile.name.split('.').pop()
      const { data: inserted, error } = await supabase.from('shared_documents').insert({
        client_id: id,
        topic: docForm.topic.trim() || 'Geral',
        name: docForm.name.trim(),
      }).select('id').single()
      if (error) throw error
      const path = `shared/${id}/${inserted.id}.${ext}`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, docFile, { upsert: true })
      if (upErr) throw upErr
      await supabase.from('shared_documents').update({ file_url: path }).eq('id', inserted.id)
      toast.success('Documento anexado!')
      qc.invalidateQueries({ queryKey: ['client-shared-docs', id] })
      setDocForm({ topic: docForm.topic, name: '' })
      setDocFile(null)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setUploadingDoc(false)
    }
  }

  const deleteSharedDoc = useMutation({
    mutationFn: async (docId: string) => {
      const { error } = await supabase.from('shared_documents').delete().eq('id', docId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Documento removido.'); qc.invalidateQueries({ queryKey: ['client-shared-docs', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const addLocation = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('client_locations').insert({
        client_id: id,
        name: newLoc.name,
        hourly_rate: newLoc.hourly_rate ? Number(newLoc.hourly_rate) : null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Local adicionado!')
      qc.invalidateQueries({ queryKey: ['client-locations', id] })
      setNewLoc({ name: '', hourly_rate: '' })
      setShowLocForm(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteLocation = useMutation({
    mutationFn: async (locId: string) => {
      const { error } = await supabase.from('client_locations').delete().eq('id', locId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Local removido!'); qc.invalidateQueries({ queryKey: ['client-locations', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: contracts } = useQuery({
    queryKey: ['client-contracts', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('client_contracts').select('*').eq('client_id', id).order('start_date', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  const addContract = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from('client_contracts').insert({
        client_id: id,
        title: newContract.title,
        contract_number: newContract.contract_number || null,
        start_date: newContract.start_date || null,
        end_date: newContract.end_date || null,
        monthly_value: newContract.monthly_value ? Number(newContract.monthly_value) : null,
        status: newContract.status,
        notes: newContract.notes || null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Contrato adicionado!')
      qc.invalidateQueries({ queryKey: ['client-contracts', id] })
      setNewContract({ title: '', contract_number: '', start_date: '', end_date: '', monthly_value: '', status: 'Vigente', notes: '' })
      setShowContractForm(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteContract = useMutation({
    mutationFn: async (contractId: string) => {
      const { error } = await supabase.from('client_contracts').delete().eq('id', contractId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Contrato removido!'); qc.invalidateQueries({ queryKey: ['client-contracts', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const uploadContractFile = async (contractId: string, file: File) => {
    setUploadingId(contractId)
    try {
      const path = `clients/${id}/${contractId}_${Date.now()}.pdf`
      const { error: upErr } = await supabase.storage.from('arquivos').upload(path, file, { upsert: true })
      if (upErr) throw upErr
      const { error: updErr } = await supabase.from('client_contracts').update({ file_url: path }).eq('id', contractId)
      if (updErr) throw updErr
      toast.success('Arquivo anexado!')
      qc.invalidateQueries({ queryKey: ['client-contracts', id] })
    } catch (e: unknown) {
      toast.error((e as Error).message)
    } finally {
      setUploadingId(null)
    }
  }

  const { data: units } = useQuery({
    queryKey: ['client-units', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('client_units').select('*').eq('client_id', id).order('name')
      if (error) throw error
      return data || []
    },
  })

  // ── Calendário do cliente: visitas realizadas + planejadas ──
  const calStart = `${calMonth}-01`
  const calEnd = `${calMonth}-${String(new Date(Number(calMonth.slice(0, 4)), Number(calMonth.slice(5, 7)), 0).getDate()).padStart(2, '0')}`

  const { data: calVisits } = useQuery({
    queryKey: ['client-cal-visits', id, calMonth],
    queryFn: async () => {
      const { data, error } = await supabase.from('nutritionist_visits')
        .select('id, visit_date, check_in, check_out, break_start, break_end, unit_name, observations, report_url, is_unavailable, employee_id, employee:employees(full_name)')
        .eq('client_id', id).gte('visit_date', calStart).lte('visit_date', calEnd)
      if (error) throw error
      return data || []
    },
    enabled: tab === 'calendario',
  })

  const { data: calAgenda } = useQuery({
    queryKey: ['client-cal-agenda', id, calMonth],
    queryFn: async () => {
      const { data, error } = await supabase.from('nutritionist_agenda')
        .select('id, planned_date, planned_time, notes, hours_expected, employee_id, employee:employees(full_name), unit:client_units(name)')
        .eq('client_id', id).gte('planned_date', calStart).lte('planned_date', calEnd)
      if (error) throw error
      return data || []
    },
    enabled: tab === 'calendario',
  })

  const addUnit = useMutation({
    mutationFn: async () => {
      // O valor da visita da unidade fica aqui no cliente (pedido de 29/09):
      // a pessoa é vinculada ao cliente e escolhe a unidade no portal.
      const { error } = await supabase.from('client_units').insert({
        client_id: id,
        name: newUnit.name.trim(),
        visit_rate: Number(newUnit.visit_rate) || 0,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Unidade adicionada!')
      qc.invalidateQueries({ queryKey: ['client-units', id] })
      setNewUnit({ name: '', visit_rate: '', service_type: 'Consultoria' })
      setShowUnitForm(false)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Valor da visita da unidade (consultoria por visita). Vínculo com valor
  // próprio continua valendo o dele; sem valor no vínculo, vale este.
  const salvarValorUnidade = useMutation({
    mutationFn: async ({ unitId, valor }: { unitId: string; valor: number }) => {
      const { error } = await supabase.from('client_units').update({ visit_rate: valor }).eq('id', unitId)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Valor da unidade salvo'); qc.invalidateQueries({ queryKey: ['client-units', id] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteUnit = useMutation({
    mutationFn: async (unitId: string) => {
      // Limpa a unidade de qualquer vínculo/vaga que ainda a referencie — senão ela vira uma
      // unidade "fantasma": some da lista mas continua contando escondida na média/estimativa.
      const { data: links } = await supabase.from('employee_client_links')
        .select('id,link_units').eq('client_id', id).not('link_units', 'is', null)
      for (const link of links || []) {
        const units = (link.link_units as { unit_id: string }[] | null) || []
        if (units.some(u => u.unit_id === unitId)) {
          await supabase.from('employee_client_links')
            .update({ link_units: units.filter(u => u.unit_id !== unitId) }).eq('id', link.id)
        }
      }
      const { data: vacs } = await supabase.from('vacancies')
        .select('id,vacancy_units').eq('client_id', id).not('vacancy_units', 'is', null)
      for (const vac of vacs || []) {
        const units = (vac.vacancy_units as { unit_id: string }[] | null) || []
        if (units.some(u => u.unit_id === unitId)) {
          await supabase.from('vacancies')
            .update({ vacancy_units: units.filter(u => u.unit_id !== unitId) }).eq('id', vac.id)
        }
      }
      const { error } = await supabase.from('client_units').delete().eq('id', unitId)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Unidade removida!')
      qc.invalidateQueries({ queryKey: ['client-units', id] })
      qc.invalidateQueries({ queryKey: ['employee-links'] })
      qc.invalidateQueries({ queryKey: ['edit-client-units'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (!client) return <SkeletonDetail />

  // ── Topo: situação do contrato e destaques (só o que as abas já mostram) ──
  const diasContrato = client.contract_end ? differenceInDays(parseISO(client.contract_end), new Date()) : null
  const contratoVencido = diasContrato !== null && diasContrato < 0
  const contratoVencendo = diasContrato !== null && diasContrato >= 0 && diasContrato <= 40
  const contratoIndeterminado = !client.contract_end
  const textoDias = (d: number) => d < 0 ? `Vencido há ${Math.abs(d)} dias` : d === 0 ? 'Vence hoje' : `Faltam ${d} dias`
  const vinculosAtivos = (links || []).filter(l => !vinculoEncerrado(l))
  const vinculosEncerrados = (links || []).filter(l => vinculoEncerrado(l))

  // Data de fim + quanto falta (contrato principal e adicionais)
  const celulaVencimento = (fim: string, dias: number | null) => (
    <span className="inline-flex flex-col items-end md:items-start gap-0.5">
      <Stamp atrasado={dias !== null && dias < 0}>{formatDate(fim)}</Stamp>
      {dias !== null && (
        <span className={`text-[12.5px] tnum ${dias < 0 ? 'text-red-700 font-medium' : dias <= 40 ? 'text-amber-700 font-medium' : 'text-ink-500'}`}>
          {textoDias(dias)}
        </span>
      )}
    </span>
  )

  // Célula vazia não ocupa linha no celular (no computador a coluna continua alinhada)
  const soComputador = (vazio: boolean) => (vazio ? '!hidden md:!table-cell' : '')

  // Linha de vínculo (ativo ou encerrado): mesmas colunas nas duas tabelas
  const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
  const ROTULO_ENCERRAMENTO: Record<string, string> = { cliente: 'Cliente rompeu', nutricionista: 'Nutricionista pediu para sair', tin: 'TIN desligou', acordo: 'Acordo entre as partes' }
  const linhaVinculo = (l: (typeof vinculosAtivos)[number]) => {
    const emp = (l as { employee?: { id: string; full_name: string; role?: string } }).employee
    // Encerrado = último dia já passou. Fica listado como histórico,
    // com o registro do encerramento (quem, motivo, multa, distrato).
    const encerrado = vinculoEncerrado(l)
    const enc = l as { ended_at?: string; end_initiated_by?: string; end_reason?: string; end_fine_amount?: number; end_fine_description?: string; end_document_url?: string }
    const isFixo = l.service_type !== 'Consultoria'
    const payDates = ((l as { payment_dates?: { day_of_month: number; amount: number }[] }).payment_dates || []).sort((a, b) => a.day_of_month - b.day_of_month)
    const contractEnd = (l as { contract_end_date?: string }).contract_end_date
    const daysToEnd = diasAteFim(contractEnd, hojeISO())
    const daysOff = ((l as { days_off?: number[] }).days_off || []).map((d: number) => WEEKDAYS[d]).join(', ')
    const tipoEscala = (l as { work_schedule_type?: string }).work_schedule_type
    const escala = isFixo && tipoEscala
      ? (tipoEscala === 'horas'
        ? `${String((l as { horas_semana?: number }).horas_semana || '?').replace('.', ',')}h por semana · dias livres`
        : tipoEscala === 'cliente' ? 'Escala do cliente · salário inteiro'
        : `${tipoEscala}${daysOff ? ` — folga: ${daysOff}` : ''}`)
      : null
    const temPagamento = l.monthly_amount != null || payDates.length > 0
    return (
      <tr key={l.id}>
        <td data-label="Colaborador">
          <div className="min-w-0">
            <button
              className="font-semibold text-ink-900 hover:text-primary-700 hover:underline text-left"
              onClick={() => emp?.id && navigate(`/colaboradores/${emp.id}`)}
            >
              {emp?.full_name || '—'}
            </button>
            {emp?.role && <p className="text-[12.5px] font-normal text-ink-500">{emp.role}</p>}
            {encerrado && !!(enc.end_initiated_by || enc.end_reason || enc.end_fine_amount || enc.end_document_url) && (
              <div className="mt-1.5 space-y-0.5 text-[12.5px] font-normal text-ink-500">
                {enc.end_initiated_by && <p className="text-ink-700">{ROTULO_ENCERRAMENTO[enc.end_initiated_by] || enc.end_initiated_by}</p>}
                {enc.end_reason && <p>Motivo: {enc.end_reason}</p>}
                {enc.end_fine_amount ? <p>Multa/indenização: {formatCurrency(Number(enc.end_fine_amount))}{enc.end_fine_description ? ` — ${enc.end_fine_description}` : ''}</p> : null}
                {enc.end_document_url && (
                  <SignedLink value={enc.end_document_url} bucket="arquivos" className="link-action">Ver distrato</SignedLink>
                )}
              </div>
            )}
          </div>
        </td>
        <td data-label="Tipo">{serviceTypeLabel(l.service_type)}</td>
        <td data-label="Início" className={soComputador(!l.start_date)}>
          {l.start_date ? <Stamp>{formatDate(l.start_date)}</Stamp> : <span className="text-ink-400">—</span>}
        </td>
        <td data-label="Escala" className={soComputador(!escala && !l.weekly_hours_quota)}>
          {escala || l.weekly_hours_quota ? (
            <div className="min-w-0">
              {escala && <p>{escala}</p>}
              {!!l.weekly_hours_quota && <p className="text-[12.5px] text-ink-500 tnum">{l.weekly_hours_quota}h por semana</p>}
            </div>
          ) : <span className="text-ink-400">—</span>}
        </td>
        <td data-label="Pagamento" className={`num ${soComputador(!temPagamento)}`}>
          {temPagamento ? (
            <div>
              {l.monthly_amount != null && <Stamp>{formatCurrency(l.monthly_amount)}</Stamp>}
              {payDates.length > 0 && <p className="text-[12.5px] text-ink-500">{payDates.map(d => `dia ${d.day_of_month}`).join(' e ')}</p>}
            </div>
          ) : <span className="text-ink-400">—</span>}
        </td>
        <td data-label={encerrado ? 'Fim' : 'Vencimento'} className={soComputador(!contractEnd)}>
          {contractEnd ? (
            <span className="inline-flex items-center gap-2 flex-wrap justify-end md:justify-start">
              <Stamp atrasado={!encerrado && daysToEnd !== null && daysToEnd < 0}>{formatDate(contractEnd)}</Stamp>
              {!encerrado && daysToEnd !== null && (
                daysToEnd < 0 ? <Pill tom="late">Vencido</Pill>
                : daysToEnd <= 30 ? <Pill tom="attention">{daysToEnd}d restantes</Pill>
                : <span className={`text-[12.5px] tnum ${daysToEnd <= 60 ? 'text-amber-700' : 'text-ink-500'}`}>{daysToEnd}d restantes</span>
              )}
            </span>
          ) : <span className="text-ink-400">—</span>}
        </td>
      </tr>
    )
  }
  const cabecalhoVinculos = (fim: string) => (
    <thead>
      <tr>
        <th>Colaborador</th>
        <th>Tipo</th>
        <th>Início</th>
        <th>Escala</th>
        <th className="num">Pagamento</th>
        <th>{fim}</th>
      </tr>
    </thead>
  )

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <PageHeader
        voltar={
          <button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm max-md:h-10 -ml-2.5">
            <ArrowLeft size={16} strokeWidth={1.75} /> Voltar
          </button>
        }
        title={client.name}
        subtitle={
          contratoIndeterminado ? <Pill tom="muted">Contrato indeterminado</Pill>
          : contratoVencido ? <Pill tom="late">Contrato vencido</Pill>
          : contratoVencendo ? <Pill tom="attention">{diasContrato === 0 ? 'Contrato vence hoje' : 'Contrato vencendo'}</Pill>
          : <Pill tom="done">Contrato vigente</Pill>
        }
        actions={canManageClient && (
          <>
            <button onClick={() => navigate(`/clientes/${id}/editar`)} className="btn-secondary">
              <Edit size={16} strokeWidth={1.75} /> Editar
            </button>
            <button onClick={() => setConfirmDeleteClient(true)} className="btn-ghost hover:!text-red-700" aria-label="Excluir cliente" title="Excluir cliente">
              <Trash2 size={16} strokeWidth={1.75} /> <span className="hidden sm:inline">Excluir</span>
            </button>
          </>
        )}
      />

      {/* Destaques: cada um abre a aba onde o detalhe está */}
      <Fatos>
        <Fato
          rotulo="Colaboradores"
          valor={links ? vinculosAtivos.length : '…'}
          dica={vinculosEncerrados.length > 0 ? `${vinculosEncerrados.length} ${vinculosEncerrados.length === 1 ? 'vínculo encerrado' : 'vínculos encerrados'}` : undefined}
          tom={links && vinculosAtivos.length === 0 ? 'late' : undefined}
          onClick={() => setTab('colaboradores')}
        />
        <Fato
          rotulo="Contrato até"
          valor={client.contract_end ? formatDate(client.contract_end) : 'Indeterminado'}
          dica={diasContrato !== null ? textoDias(diasContrato) : client.contract_start ? `Desde ${formatDate(client.contract_start)}` : undefined}
          tom={contratoVencido ? 'late' : contratoVencendo ? 'attention' : undefined}
          onClick={() => setTab('contratos')}
        />
        {(units?.length ?? 0) > 0 && (
          <Fato rotulo="Unidades" valor={units!.length} onClick={() => setTab('unidades')} />
        )}
      </Fatos>

      <DeletePinModal
        open={confirmDeleteClient}
        title="Excluir cliente?"
        description={`Remove ${client.name} e seus dados (unidades, contratos, documentos). Só é possível se não houver colaboradores vinculados.`}
        confirmLabel="Excluir cliente"
        onConfirmed={() => deleteClient.mutateAsync()}
        onClose={() => setConfirmDeleteClient(false)}
      />

      {/* Tabs */}
      <div className="tabbar">
        {(['contratos', 'dados', 'unidades', 'colaboradores', 'calendario', 'vistorias', 'documentos'] as const).map(t => (
          <button key={t} onClick={() => setTab(t as typeof tab)}
            className={`tab ${tab === t ? 'tab-on' : ''}`}>
            {t === 'unidades' ? 'Unidades' : t === 'contratos' ? 'Contratos' : t === 'documentos' ? 'Documentos' : t === 'calendario' ? 'Calendário' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {/* DOCUMENTOS do cliente */}
      {tab === 'documentos' && (
        <div className="space-y-5">
          <Cartao titulo="Anexar documento">
            <div className="space-y-4">
              <p className="text-[13px] text-ink-500">Crie o tópico na hora (ex.: Colaboradores, Contratos, Fotos 3x4). Documentos de vagas deste cliente também aparecem aqui.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label" htmlFor="client-doc-topic">Tópico</label>
                  <input id="client-doc-topic" className="input" placeholder="Ex: Colaboradores" list="client-doc-topics" value={docForm.topic} onChange={e => setDocForm(p => ({ ...p, topic: e.target.value }))} />
                  <datalist id="client-doc-topics">
                    {[...new Set((sharedDocs || []).map(d => d.topic))].map(t => <option key={t} value={t} />)}
                    <option value="Contratos" /><option value="Colaboradores" /><option value="Fotos 3x4" />
                  </datalist>
                </div>
                <div>
                  <label className="label" htmlFor="client-doc-name">Nome do documento *</label>
                  <input id="client-doc-name" className="input" placeholder="Ex: Contrato assinado – Maria" value={docForm.name} onChange={e => setDocForm(p => ({ ...p, name: e.target.value }))} />
                </div>
              </div>
              <input id="client-doc-file" type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" className="hidden"
                onChange={e => setDocFile(e.target.files?.[0] || null)} />
              <div className="flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => document.getElementById('client-doc-file')?.click()}
                  className="flex-1 min-w-0 min-h-[44px] sm:min-h-[36px] inline-flex items-center justify-center gap-2 border border-dashed border-line-strong rounded-lg px-4 py-2 text-sm text-ink-500 hover:border-primary-700 hover:text-ink-900 transition-colors"
                >
                  {docFile
                    ? <><Check size={16} strokeWidth={1.75} className="text-primary-700 shrink-0" /><span className="truncate text-ink-900">{docFile.name}</span></>
                    : <><Upload size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />Escolher arquivo (PDF ou foto)</>}
                </button>
                <button className="btn-primary" disabled={uploadingDoc || !docFile || !docForm.name.trim()} onClick={uploadClientDoc}>
                  {uploadingDoc ? 'Enviando...' : 'Anexar documento'}
                </button>
              </div>
            </div>
          </Cartao>

          <Cartao titulo="Documentos" semPadding>
            {(!sharedDocs || sharedDocs.length === 0) ? (
              <div className="empty-state">
                <FileText size={22} strokeWidth={1.75} className="text-ink-400 mx-auto mb-3" />
                <p className="empty-text !mt-0">Nenhum documento neste cliente ainda.</p>
              </div>
            ) : (
              [...new Set((sharedDocs || []).map(d => d.topic))].map(topic => (
                <div key={topic} className="border-t border-line-soft first:border-t-0">
                  <p className="lbl px-4 md:px-5 py-2 bg-ink-50 border-b border-line-soft">{topic}</p>
                  <ul className="divide-y divide-line-soft">
                    {(sharedDocs || []).filter(d => d.topic === topic).map(d => (
                      <li key={d.id} className="px-4 md:px-5 py-2.5 flex items-center gap-3">
                        <FileText size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-ink-900 truncate">{d.name}</p>
                          <p className="text-[12.5px] text-ink-500">
                            <Stamp className="text-[12px]">{formatDate(d.created_at)}</Stamp>
                            {(d as { vacancy?: { title?: string } }).vacancy?.title ? ` · via vaga: ${(d as { vacancy?: { title?: string } }).vacancy!.title}` : ''}
                          </p>
                        </div>
                        {d.file_url && <SignedLink value={d.file_url} bucket="arquivos" className="link-action">Abrir</SignedLink>}
                        <button
                          className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700 shrink-0"
                          aria-label={`Excluir ${d.name}`}
                          title="Excluir"
                          onClick={async () => { if (await confirmar({ titulo: `Excluir "${d.name}"?`, perigo: true })) deleteSharedDoc.mutate(d.id) }}
                        >
                          <Trash2 size={16} strokeWidth={1.75} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </Cartao>

          {/* Contratos que estão na ficha dos colaboradores — mesmos arquivos,
              vistos daqui. Não são cópias: apagou lá, some daqui. */}
          {(contratosVinculos?.length ?? 0) > 0 && (
            <Secao titulo="Contratos dos colaboradores" resumo={contratosVinculos!.length} semPadding>
              <p className="px-4 md:px-5 pt-3 pb-2 text-[12.5px] text-ink-500">Anexados na ficha de cada um. Para trocar, abra o colaborador → Vínculos.</p>
              <ul className="divide-y divide-line-soft border-t border-line-soft">
                {contratosVinculos!.map(l => {
                  const emp = (l as unknown as { employee?: { id: string; full_name: string } }).employee
                  const encerrado = vinculoEncerrado(l, hojeISO())
                  return (
                    <li key={l.id} className="px-4 md:px-5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <button onClick={() => emp?.id && navigate(`/colaboradores/${emp.id}`)}
                          className="text-sm font-medium text-ink-900 hover:text-primary-700 hover:underline truncate text-left">
                          {emp?.full_name || '—'}
                        </button>
                        <p className="text-[12.5px] text-ink-500">
                          {serviceTypeLabel(l.service_type)}
                          {encerrado ? ' · vínculo encerrado' : ''}
                        </p>
                      </div>
                      <SignedLink value={l.contract_file_url!} bucket="arquivos"
                        className="link-action inline-flex items-center gap-1.5">
                        <FileText size={14} strokeWidth={1.75} /> Ver contrato
                      </SignedLink>
                    </li>
                  )
                })}
              </ul>
            </Secao>
          )}
        </div>
      )}

      {tab === 'contratos' && (
        <Cartao
          semPadding
          titulo="Contratos"
          acao={canManageClient && !showContractForm && (
            <button onClick={() => setShowContractForm(true)} className="btn-secondary btn-sm max-md:h-10">
              <Plus size={14} strokeWidth={1.75} /> Novo contrato
            </button>
          )}
        >
          {showContractForm && (
            <div className="p-4 md:p-5 bg-ink-50 border-b border-line space-y-4">
              <h3 className="text-sm font-semibold text-ink-900">Novo contrato</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="label">Título / descrição</label>
                  <input className="input" value={newContract.title} onChange={e => setNewContract(p => ({ ...p, title: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Número do contrato</label>
                  <input className="input" value={newContract.contract_number} onChange={e => setNewContract(p => ({ ...p, contract_number: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Valor mensal (R$)</label>
                  <input className="input tnum" type="number" value={newContract.monthly_value} onChange={e => setNewContract(p => ({ ...p, monthly_value: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Início</label>
                  <input className="input" type="date" value={newContract.start_date} onChange={e => setNewContract(p => ({ ...p, start_date: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Vencimento</label>
                  <input className="input" type="date" value={newContract.end_date} onChange={e => setNewContract(p => ({ ...p, end_date: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Situação</label>
                  <select className="input" value={newContract.status} onChange={e => setNewContract(p => ({ ...p, status: e.target.value }))}>
                    <option>Vigente</option><option>Encerrado</option><option>Suspenso</option>
                  </select>
                </div>
                <div>
                  <label className="label">Observações</label>
                  <input className="input" value={newContract.notes} onChange={e => setNewContract(p => ({ ...p, notes: e.target.value }))} />
                </div>
              </div>
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button className="btn-secondary" onClick={() => setShowContractForm(false)}>Cancelar</button>
                <button className="btn-primary" onClick={() => addContract.mutate()} disabled={!newContract.title || addContract.isPending}>Salvar</button>
              </div>
            </div>
          )}

          <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx" className="hidden"
            onChange={async e => {
              const file = e.target.files?.[0]
              if (!file || !uploadingId) return
              await uploadContractFile(uploadingId, file)
              e.target.value = ''
            }}
          />

          <table className="rtable">
            <thead>
              <tr>
                <th>Contrato</th>
                <th>Início</th>
                <th>Vencimento</th>
                <th className="num">Valor/mês</th>
                <th>Situação</th>
                <th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {/* Contrato principal (do cadastro do cliente) */}
              <tr>
                <td data-label="Contrato" className="font-semibold text-ink-900">Contrato principal</td>
                <td data-label="Início" className={soComputador(!client.contract_start)}>
                  {client.contract_start ? <Stamp>{formatDate(client.contract_start)}</Stamp> : <span className="text-ink-400">—</span>}
                </td>
                <td data-label="Vencimento">
                  {client.contract_end ? celulaVencimento(client.contract_end, diasContrato) : <span className="text-ink-500">Sem data de vencimento</span>}
                </td>
                <td data-label="Valor/mês" className={`num ${soComputador(true)}`}><span className="text-ink-400">—</span></td>
                <td data-label="Situação">
                  {contratoIndeterminado ? <Pill tom="muted">Indeterminado</Pill> : contratoVencido ? <Pill tom="late">Encerrado</Pill> : <Pill tom="done">Vigente</Pill>}
                </td>
                <td className="actions !justify-end" data-label="">
                  <button onClick={() => navigate(`/clientes/${id}/editar`)} className="btn-ghost btn-sm max-md:h-10">
                    <Edit size={14} strokeWidth={1.75} /> Editar datas
                  </button>
                </td>
              </tr>

              {contracts?.map(c => {
                const daysLeft = c.end_date ? differenceInDays(parseISO(c.end_date), new Date()) : null
                return (
                  <tr key={c.id}>
                    <td data-label="Contrato">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink-900">
                          {c.title}
                          {c.contract_number && <span className="ml-2 font-normal text-ink-500 tnum">#{c.contract_number}</span>}
                        </p>
                        {c.notes && <p className="text-[12.5px] font-normal text-ink-500 mt-0.5">{c.notes}</p>}
                      </div>
                    </td>
                    <td data-label="Início" className={soComputador(!c.start_date)}>
                      {c.start_date ? <Stamp>{formatDate(c.start_date)}</Stamp> : <span className="text-ink-400">—</span>}
                    </td>
                    <td data-label="Vencimento" className={soComputador(!c.end_date)}>
                      {c.end_date ? celulaVencimento(c.end_date, daysLeft) : <span className="text-ink-400">—</span>}
                    </td>
                    <td data-label="Valor/mês" className={`num ${soComputador(!c.monthly_value)}`}>
                      {c.monthly_value ? <Stamp>{formatCurrency(c.monthly_value)}</Stamp> : <span className="text-ink-400">—</span>}
                    </td>
                    <td data-label="Situação">
                      <Pill tom={c.status === 'Vigente' ? 'done' : c.status === 'Encerrado' ? 'muted' : 'attention'}>{c.status}</Pill>
                    </td>
                    <td className="actions !justify-end" data-label="">
                      <div className="inline-flex items-center justify-end gap-1 flex-wrap">
                        {c.file_url ? (
                          <SignedLink value={c.file_url} bucket="arquivos" className="btn-ghost btn-sm max-md:h-10">
                            <ExternalLink size={14} strokeWidth={1.75} /> Ver PDF
                          </SignedLink>
                        ) : null}
                        {canManageClient && (
                          <button onClick={() => { setUploadingId(c.id); setTimeout(() => fileInputRef.current?.click(), 50) }}
                            className="btn-ghost btn-sm max-md:h-10"
                            disabled={uploadingId === c.id}>
                            <Upload size={14} strokeWidth={1.75} /> {uploadingId === c.id ? 'Enviando...' : c.file_url ? 'Trocar PDF' : 'Anexar PDF'}
                          </button>
                        )}
                        {canManageClient && (
                          <button onClick={() => deleteContract.mutate(c.id)} className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700" aria-label={`Excluir o contrato ${c.title}`} title="Excluir">
                            <Trash2 size={16} strokeWidth={1.75} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Cartao>
      )}

      {tab === 'dados' && (
        <div className="space-y-5">
          <section className="card p-4 md:p-5">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
              <Campo rotulo="CNPJ"><span className="tnum">{client.cnpj || '-'}</span></Campo>
              <Campo rotulo="Endereço">{client.address || '-'}</Campo>
              <Campo rotulo="Contato">{client.contact_name || '-'}</Campo>
              <Campo rotulo="Telefone"><span className="tnum">{client.contact_phone || '-'}</span></Campo>
              <Campo rotulo="E-mail"><span className="break-all">{client.contact_email || '-'}</span></Campo>
              <Campo rotulo="Posições">{client.positions_count || '-'}</Campo>
              <Campo rotulo="Início contrato">{client.contract_start ? <Stamp>{formatDate(client.contract_start)}</Stamp> : '-'}</Campo>
              <Campo rotulo="Fim contrato">{client.contract_end ? <Stamp>{formatDate(client.contract_end)}</Stamp> : 'Indeterminado'}</Campo>
              <Campo rotulo="Supervisor">{client.supervisor?.full_name || '-'}</Campo>
              <Campo rotulo="Visitas/mês">{client.supervision_visits_per_month || '-'}</Campo>
              {client.observations && <Campo rotulo="Observações" largo><span className="whitespace-pre-wrap">{client.observations}</span></Campo>}
            </dl>
          </section>

          {/* Locations */}
          <Secao
            titulo="Locais de vistoria"
            resumo={locations?.length ? `${locations.length} ${locations.length === 1 ? 'local' : 'locais'}` : undefined}
          >
            <div className="space-y-3">
              {showLocForm ? (
                <div className="flex gap-2 flex-wrap">
                  <input className="input flex-1 min-w-[10rem]" aria-label="Nome do local" placeholder="Nome do local" value={newLoc.name} onChange={e => setNewLoc(p => ({ ...p, name: e.target.value }))} />
                  <input className="input w-32 tnum" aria-label="Valor por hora" placeholder="R$/hora" type="number" value={newLoc.hourly_rate} onChange={e => setNewLoc(p => ({ ...p, hourly_rate: e.target.value }))} />
                  <button className="btn-primary" onClick={() => addLocation.mutate()} disabled={!newLoc.name}>Salvar</button>
                  <button className="btn-secondary" onClick={() => setShowLocForm(false)}>Cancelar</button>
                </div>
              ) : canManageClient && (
                <button onClick={() => setShowLocForm(true)} className="btn-secondary btn-sm max-md:h-10">
                  <Plus size={14} strokeWidth={1.75} /> Adicionar local
                </button>
              )}
              {locations?.length ? (
                <ul className="divide-y divide-line-soft border-y border-line-soft">
                  {locations.map(l => (
                    <li key={l.id} className="flex items-center justify-between gap-3 py-1.5">
                      <span className="text-sm text-ink-900 min-w-0">{l.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {l.hourly_rate ? <Stamp>{formatCurrency(l.hourly_rate)}/h</Stamp> : <span className="text-ink-400">-</span>}
                        {canManageClient && (
                          <button onClick={() => deleteLocation.mutate(l.id)} className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700" aria-label={`Remover o local ${l.name}`} title="Remover">
                            <Trash2 size={16} strokeWidth={1.75} />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-ink-500">Nenhum local cadastrado</p>}
            </div>
          </Secao>
        </div>
      )}

      {tab === 'calendario' && (() => {
        // Junta realizadas + planejadas por dia (planejada não duplica se já foi feita)
        type CEv = { kind: 'realizada' | 'planejada' | 'ausencia'; employee: string; unit?: string; time?: string | null; hours?: number | null; note?: string | null; employeeId?: string }
        const byDay: Record<string, CEv[]> = {}
        const push = (d: string, ev: CEv) => { (byDay[d] ||= []).push(ev) }
        const m = (t: string) => { const [h, mm] = t.slice(0, 5).split(':').map(Number); return h * 60 + mm }
        for (const v of calVisits || []) {
          let hours: number | null = null
          if (v.check_in && v.check_out) {
            let net = m(v.check_out) - m(v.check_in)
            if (v.break_start && v.break_end) net -= Math.max(0, m(v.break_end) - m(v.break_start))
            hours = net > 0 ? Math.round((net / 60) * 10) / 10 : null
          }
          push(v.visit_date, {
            kind: v.is_unavailable ? 'ausencia' : 'realizada',
            employee: (v as unknown as { employee?: { full_name: string } }).employee?.full_name || '—',
            unit: v.unit_name || undefined,
            time: v.check_in ? v.check_in.slice(0, 5) : null,
            hours, note: v.is_unavailable ? 'Falta' : v.observations, employeeId: v.employee_id,
          })
        }
        for (const a of calAgenda || []) {
          const already = (calVisits || []).some(v => v.visit_date === a.planned_date && v.employee_id === a.employee_id && !v.is_unavailable)
          if (already) continue
          push(a.planned_date, {
            kind: 'planejada',
            employee: (a as unknown as { employee?: { full_name: string } }).employee?.full_name || '—',
            unit: (a as unknown as { unit?: { name: string } }).unit?.name,
            time: a.planned_time ? a.planned_time.slice(0, 5) : null,
            hours: a.hours_expected ?? null, note: a.notes, employeeId: a.employee_id,
          })
        }
        const [yy, mm2] = calMonth.split('-').map(Number)
        const dim = new Date(yy, mm2, 0).getDate()
        const firstDow = new Date(yy, mm2 - 1, 1).getDay()
        const todayStr = hojeISO()
        // Cor com significado: feita = verde, planejada = âmbar (pendente), ausência = vermelho (falta)
        const DOT = { realizada: 'dot-done', planejada: 'dot-attention', ausencia: 'dot-late' }
        const TOM = { realizada: 'done', planejada: 'attention', ausencia: 'late' } as const
        const ROTULO = { realizada: 'Realizada', planejada: 'Planejada', ausencia: 'Ausência' }
        const realizadas = Object.values(byDay).flat().filter(e => e.kind === 'realizada').length
        const planejadas = Object.values(byDay).flat().filter(e => e.kind === 'planejada').length
        const temAusencia = Object.values(byDay).flat().some(e => e.kind === 'ausencia')
        return (
          <Cartao
            titulo="Calendário do cliente"
            acao={<input type="month" aria-label="Mês" className="input w-auto" value={calMonth} onChange={e => setCalMonth(e.target.value)} />}
          >
            <div className="space-y-3">
              {/* Contagem e legenda juntas: só o que aparece no mês */}
              <div className="flex items-center gap-x-4 gap-y-1 flex-wrap text-[13px] text-ink-500">
                {realizadas > 0 && <span className="inline-flex items-center gap-1.5"><span className="dot dot-done" /><b className="font-semibold text-ink-900 tnum">{realizadas}</b> realizadas</span>}
                {planejadas > 0 && <span className="inline-flex items-center gap-1.5"><span className="dot dot-attention" /><b className="font-semibold text-ink-900 tnum">{planejadas}</b> planejadas</span>}
                {temAusencia && <span className="inline-flex items-center gap-1.5"><span className="dot dot-late" /> Ausência</span>}
                {calVisits && calAgenda && realizadas === 0 && planejadas === 0 && !temAusencia && <span>Nenhuma visita neste mês</span>}
              </div>
              <div>
                <div className="grid grid-cols-7 mb-1">
                  {['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map(d => <div key={d} className="lbl text-center py-1">{d}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {Array.from({ length: firstDow }).map((_, i) => <div key={`b${i}`} />)}
                  {Array.from({ length: dim }).map((_, i) => {
                    const day = i + 1
                    const dateStr = `${calMonth}-${String(day).padStart(2, '0')}`
                    const evs = byDay[dateStr] || []
                    const isToday = dateStr === todayStr
                    const kinds = [...new Set(evs.map(e => e.kind))]
                    return (
                      <button key={day} type="button" onClick={() => evs.length && setCalDayOpen(dateStr)} disabled={!evs.length}
                        className={`min-h-[58px] min-w-0 rounded-lg border p-1.5 flex flex-col items-start gap-1 text-left transition-colors
                          ${isToday ? 'bg-[var(--today-bg)] border-primary-700' : evs.length ? 'border-line' : 'border-line-soft'}
                          ${evs.length ? 'hover:border-line-strong hover:bg-ink-50 cursor-pointer' : 'cursor-default'}`}>
                        <span className={`text-xs font-semibold tnum ${isToday ? 'text-primary-700' : evs.length ? 'text-ink-900' : 'text-ink-400'}`}>{day}</span>
                        {evs.length > 0 && (
                          <>
                            <div className="flex gap-0.5">{kinds.map(k => <span key={k} className={`dot !w-1.5 !h-1.5 ${DOT[k]}`} />)}</div>
                            <span className="text-[11px] text-ink-500 leading-tight truncate w-full">{evs.length === 1 ? evs[0].employee.split(' ')[0] : `${evs.length} visitas`}</span>
                          </>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {calDayOpen && (
              <div className="modal-overlay" onClick={() => setCalDayOpen(null)}>
                <div className="modal-box max-w-md space-y-3" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="section-title tnum">{formatDate(calDayOpen)}</h3>
                    <button onClick={() => setCalDayOpen(null)} className="btn-icon max-md:w-11 max-md:h-11 -mr-2" aria-label="Fechar">
                      <X size={18} strokeWidth={1.75} />
                    </button>
                  </div>
                  {(byDay[calDayOpen] || []).map((e, idx) => (
                    <div key={idx} className="rounded-lg border border-line p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <p className="font-semibold text-sm text-ink-900">{e.employee}</p>
                        <Pill tom={TOM[e.kind]}>{ROTULO[e.kind]}</Pill>
                      </div>
                      {e.unit && <p className="text-[13px] text-ink-500">{e.unit}</p>}
                      {(e.time || e.hours != null) && (
                        <div className="flex gap-3">
                          {e.time && <Stamp className={e.kind === 'planejada' ? 'stamp-plain' : undefined}>{e.time}</Stamp>}
                          {e.hours != null && <Stamp className={e.kind === 'planejada' ? 'stamp-plain' : undefined}>{e.hours}h</Stamp>}
                        </div>
                      )}
                      {e.note && <p className="text-[13px] text-ink-700">{e.note}</p>}
                      {e.employeeId && <button onClick={() => navigate(`/colaboradores/${e.employeeId}`)} className="btn-secondary btn-sm max-md:h-10 mt-1">Abrir colaborador</button>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Cartao>
        )
      })()}

      {tab === 'unidades' && (
        <Cartao
          semPadding
          titulo="Unidades do cliente"
          acao={canManageClient && !showUnitForm && (
            <button onClick={() => setShowUnitForm(true)} className="btn-secondary btn-sm max-md:h-10">
              <Plus size={14} strokeWidth={1.75} /> Adicionar unidade
            </button>
          )}
        >
          <p className="px-4 md:px-5 py-2.5 text-[12.5px] text-ink-500 border-b border-line-soft">A pessoa escolhe a unidade no portal; o valor da visita de cada unidade fica aqui.</p>
          {showUnitForm && (
            <div className="p-4 md:p-5 bg-ink-50 border-b border-line flex gap-2 flex-wrap">
              <input className="input flex-1 min-w-[12rem]" aria-label="Nome da unidade" placeholder="Nome da unidade (ex: Unidade Centro)" value={newUnit.name} onChange={e => setNewUnit(p => ({ ...p, name: e.target.value }))} onKeyDown={e => { if (e.key === 'Enter' && newUnit.name) addUnit.mutate() }} />
              <input className="input w-36 shrink-0 tnum" aria-label="Valor por visita" type="number" min={0} step="0.01" inputMode="decimal" placeholder="R$ por visita" value={newUnit.visit_rate} onChange={e => setNewUnit(p => ({ ...p, visit_rate: e.target.value }))} />
              <button className="btn-primary shrink-0" onClick={() => addUnit.mutate()} disabled={!newUnit.name || addUnit.isPending}>Salvar</button>
              <button className="btn-secondary shrink-0" onClick={() => setShowUnitForm(false)}>Cancelar</button>
            </div>
          )}
          {units?.length ? (
            <table className="rtable">
              <thead>
                <tr>
                  <th>Unidade</th>
                  <th className="num">R$ por visita</th>
                  {canManageClient && <th className="w-12"><span className="sr-only">Ações</span></th>}
                </tr>
              </thead>
              <tbody>
                {units.map(u => (
                  <tr key={u.id}>
                    <td data-label="Unidade" className="font-medium text-ink-900">{u.name}</td>
                    <td data-label="R$ por visita" className="num">
                      {canManageClient ? (
                        <input key={`${u.id}-${u.visit_rate}`} className="input w-28 py-1.5 text-right tnum" type="number" min={0} step="0.01" inputMode="decimal"
                          aria-label={`Valor por visita em ${u.name}`}
                          defaultValue={Number(u.visit_rate) > 0 ? String(u.visit_rate) : ''} placeholder="0,00"
                          onBlur={e => { const v = Number(e.target.value) || 0; if (v !== (Number(u.visit_rate) || 0)) salvarValorUnidade.mutate({ unitId: u.id, valor: v }) }}
                          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
                      ) : Number(u.visit_rate) > 0 ? (
                        <Stamp>{formatCurrency(Number(u.visit_rate))}</Stamp>
                      ) : null}
                    </td>
                    {canManageClient && (
                      <td className="actions !justify-end" data-label="">
                        <button onClick={async () => { if (await confirmar({ titulo: `Remover a unidade ${u.name}?`, perigo: true, confirmar: 'Remover' })) deleteUnit.mutate(u.id) }} className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700" aria-label={`Remover a unidade ${u.name}`} title="Remover">
                          <Trash2 size={16} strokeWidth={1.75} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="px-4 md:px-5 py-6 text-center text-sm text-ink-500">Nenhuma unidade cadastrada.</p>
          )}
        </Cartao>
      )}

      {tab === 'colaboradores' && (
        <div className="space-y-5">
          <Cartao semPadding titulo="Colaboradores vinculados">
            {vinculosAtivos.length === 0 ? (
              <p className="px-4 md:px-5 py-6 text-center text-sm text-ink-500">
                {links?.length ? 'Nenhum vínculo ativo' : 'Nenhum colaborador vinculado'}
              </p>
            ) : (
              <table className="rtable">
                {cabecalhoVinculos('Vencimento')}
                <tbody>{vinculosAtivos.map(linhaVinculo)}</tbody>
              </table>
            )}
          </Cartao>

          {vinculosEncerrados.length > 0 && (
            <Secao titulo="Vínculos encerrados" resumo={vinculosEncerrados.length} semPadding>
              <p className="px-4 md:px-5 py-2.5 text-[12.5px] text-ink-500 border-b border-line-soft">Histórico preservado: visitas e pagamentos continuam na ficha do colaborador.</p>
              <table className="rtable">
                {cabecalhoVinculos('Fim')}
                <tbody>{vinculosEncerrados.map(linhaVinculo)}</tbody>
              </table>
            </Secao>
          )}
        </div>
      )}

      {tab === 'vistorias' && (
        <Cartao semPadding titulo="Histórico de vistorias">
          {inspections?.length === 0 ? (
            <p className="px-4 md:px-5 py-6 text-center text-sm text-ink-500">Nenhuma vistoria registrada</p>
          ) : (
            <table className="rtable">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Local</th>
                  <th>Entrada</th>
                  <th>Saída</th>
                  <th className="num">Horas</th>
                  <th className="num">Valor</th>
                </tr>
              </thead>
              <tbody>
                {inspections?.map(i => (
                  <tr key={i.id}>
                    <td data-label="Data"><Stamp>{formatDate(i.check_in)}</Stamp></td>
                    <td data-label="Local">{(i as { location?: { name: string } }).location?.name || '-'}</td>
                    <td data-label="Entrada" className="tnum">{formatDate(i.check_in, 'HH:mm')}</td>
                    <td data-label="Saída" className="tnum">{formatDate(i.check_out, 'HH:mm')}</td>
                    <td data-label="Horas" className="num">{i.hours_worked}h</td>
                    <td data-label="Valor" className="num"><Stamp>{formatCurrency(i.amount)}</Stamp></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Cartao>
      )}
    </div>
  )
}

// Campo de leitura (rótulo em cima, valor embaixo)
function Campo({ rotulo, children, largo }: { rotulo: string; children: ReactNode; largo?: boolean }) {
  return (
    <div className={largo ? 'sm:col-span-2' : undefined}>
      <dt className="lbl">{rotulo}</dt>
      <dd className="mt-1 text-sm text-ink-900">{children}</dd>
    </div>
  )
}
