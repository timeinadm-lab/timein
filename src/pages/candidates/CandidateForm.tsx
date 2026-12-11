import { useState, useEffect, useRef, FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { BRAZIL_STATES, SP_REGIONS, TOOLS_OPTIONS, POSTGRAD_OPTIONS, SEGMENT_OPTIONS, UAN_OPTIONS, PIPELINE_STAGES, CONTRACT_TYPE_OPTIONS } from '../../lib/utils'
import MultiCheck from '../../components/ui/MultiCheck'
import { PageHeader } from '../../components/ui/kit'
import toast from 'react-hot-toast'

type Tab = 'geral' | 'formacao' | 'ferramentas' | 'disponibilidade' | 'pipeline'

const EMPTY = {
  full_name: '', state: '', city: '', sp_region: '', whatsapp: '', email: '',
  crn_number: '', crn_region: '', requires_travel: false, requires_relocation: false, has_vehicle: false,
  formation: '', graduation_year: '', institution: '', postgrad_options: [] as string[],
  experience_area: '', experience_time: '', segments: [] as string[], uan_areas: [] as string[], max_meals_volume: '',
  tools: [] as string[], available_start: '', available_weekends: false, work_shift: '', work_hours: '',
  contract_types: [] as string[], pipeline_stage: 'Banco',
}

export default function CandidateForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const isEdit = !!id
  const [tab, setTab] = useState<Tab>('geral')
  const [form, setForm] = useState(EMPTY)
  const [dataLoaded, setDataLoaded] = useState(!isEdit)

  const { data: candidateData, isLoading: loadingCandidate } = useQuery({
    queryKey: ['candidate', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidates').select('*').eq('id', id).single()
      if (error) throw error
      return data
    },
    enabled: isEdit,
  })

  // O preenchimento NÃO pode morar dentro do queryFn. A ficha do candidato usa
  // esta mesma queryKey, e com staleTime de 30s o queryFn não roda no cache-hit:
  // quem via a ficha e clicava em Editar em seguida abria o formulário VAZIO —
  // e salvar gravava vazio por cima, apagando nome, WhatsApp, CRN e todo o resto
  // do candidato, mantendo só o registro e os processos seletivos.
  const populated = useRef(false)
  useEffect(() => {
    if (!candidateData || populated.current) return
    populated.current = true
    setForm({
      ...EMPTY,
      ...Object.fromEntries(Object.entries(candidateData).map(([k, v]) => [k, v == null ? (Array.isArray(EMPTY[k as keyof typeof EMPTY]) ? [] : typeof EMPTY[k as keyof typeof EMPTY] === 'boolean' ? false : '') : v]))
    } as typeof EMPTY)
    setDataLoaded(true)
  }, [candidateData])

  const mutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => {
      if (isEdit) {
        const { error } = await supabase.from('candidates').update(payload).eq('id', id)
        if (error) throw error
        return id
      } else {
        const { data, error } = await supabase.from('candidates').insert(payload).select('id').single()
        if (error) throw error
        return data.id
      }
    },
    onSuccess: (newId) => {
      toast.success(isEdit ? 'Candidato atualizado!' : 'Candidato criado!')
      qc.invalidateQueries({ queryKey: ['candidates'] })
      navigate(`/candidatos/${newId}`)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const set = (k: string, v: unknown) => setForm(p => ({ ...p, [k]: v }))

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    // Cinto de segurança: editar sem os dados na tela só pode significar que o
    // formulário não carregou. Salvar aqui gravaria vazio por cima do cadastro.
    if (isEdit && !dataLoaded) {
      toast.error('Os dados ainda não carregaram. Recarregue a página antes de salvar.')
      return
    }
    if (!form.full_name.trim()) {
      toast.error('O nome do candidato é obrigatório.')
      return
    }
    mutation.mutate({
      full_name: form.full_name, state: form.state || null, city: form.city || null,
      sp_region: form.sp_region || null, whatsapp: form.whatsapp || null, email: form.email || null,
      crn_number: form.crn_number || null, crn_region: form.crn_region || null,
      requires_travel: form.requires_travel, requires_relocation: form.requires_relocation, has_vehicle: form.has_vehicle,
      formation: form.formation || null, graduation_year: form.graduation_year ? Number(form.graduation_year) : null,
      institution: form.institution || null, postgrad_options: form.postgrad_options,
      experience_area: form.experience_area || null, experience_time: form.experience_time || null,
      segments: form.segments, uan_areas: form.uan_areas,
      max_meals_volume: form.max_meals_volume ? Number(form.max_meals_volume) : null,
      tools: form.tools, available_start: form.available_start || null,
      available_weekends: form.available_weekends, work_shift: form.work_shift || null,
      work_hours: form.work_hours || null, contract_types: form.contract_types, pipeline_stage: form.pipeline_stage,
    })
  }

  const TABS: Tab[] = ['geral', 'formacao', 'ferramentas', 'disponibilidade', 'pipeline']
  const TAB_LABELS: Record<Tab, string> = { geral: 'Dados gerais', formacao: 'Formação', ferramentas: 'Ferramentas', disponibilidade: 'Disponibilidade', pipeline: 'Pipeline' }

  // Repaginação 12/2026 (DESIGN.md): topo padrão, abas .tabbar, cartão com
  // padding 16–20 e salvar/cancelar alinhados à direita.
  const voltar = <button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm -ml-2.5 max-md:h-10"><ArrowLeft size={16} strokeWidth={1.75} />Voltar</button>

  if (isEdit && loadingCandidate) {
    return (
      <div className="max-w-2xl mx-auto space-y-5">
        <PageHeader voltar={voltar} title="Editar candidato" />
        <div className="card p-8 flex items-center justify-center gap-3 text-sm text-ink-500">
          <div className="w-5 h-5 border-2 border-primary-600 border-t-transparent rounded-full animate-spin" />
          Carregando dados...
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <PageHeader voltar={voltar} title={isEdit ? 'Editar candidato' : 'Novo candidato'} />

      <div className="tabbar" role="tablist">
        {TABS.map(t => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`tab ${tab === t ? 'tab-on' : ''}`}>
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit}>
        {tab === 'geral' && (
          <div className="card p-4 md:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="col-span-full"><label className="label">Nome *</label><input className="input" required value={form.full_name} onChange={e => set('full_name', e.target.value)} /></div>
              <div>
                <label className="label">Estado</label>
                <select className="input" value={form.state} onChange={e => set('state', e.target.value)}>
                  <option value="">Selecionar</option>{BRAZIL_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div><label className="label">Cidade</label><input className="input" value={form.city} onChange={e => set('city', e.target.value)} /></div>
              {form.state === 'SP' && (
                <div>
                  <label className="label">Região SP</label>
                  <select className="input" value={form.sp_region} onChange={e => set('sp_region', e.target.value)}>
                    <option value="">Selecionar</option>{SP_REGIONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              )}
              <div><label className="label">WhatsApp</label><input className="input" value={form.whatsapp} onChange={e => set('whatsapp', e.target.value)} /></div>
              <div><label className="label">E-mail</label><input className="input" type="email" value={form.email} onChange={e => set('email', e.target.value)} /></div>
              <div><label className="label">CRN Nº</label><input className="input" value={form.crn_number} onChange={e => set('crn_number', e.target.value)} /></div>
              <div>
                <label className="label">CRN Região</label>
                <select className="input" value={form.crn_region} onChange={e => set('crn_region', e.target.value)}>
                  <option value="">Selecionar</option>{BRAZIL_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {[{ k: 'requires_travel', l: 'Aceita viagens' }, { k: 'requires_relocation', l: 'Aceita mudança' }, { k: 'has_vehicle', l: 'Tem veículo' }].map(({ k, l }) => (
                <label key={k} className="flex items-center gap-2 min-h-10 text-sm text-ink-700 cursor-pointer">
                  <input type="checkbox" checked={form[k as keyof typeof form] as boolean} onChange={e => set(k, e.target.checked)} className="rounded accent-primary-700" />
                  {l}
                </label>
              ))}
            </div>
          </div>
        )}

        {tab === 'formacao' && (
          <div className="card p-4 md:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label">Formação</label>
                <select className="input" value={form.formation} onChange={e => set('formation', e.target.value)}>
                  <option value="">Selecionar</option>
                  <option>Técnico em Nutrição</option><option>Nutricionista</option><option>Ambos</option>
                </select>
              </div>
              <div><label className="label">Ano de formação</label><input className="input" type="number" value={form.graduation_year} onChange={e => set('graduation_year', e.target.value)} /></div>
              <div className="col-span-full"><label className="label">Instituição</label><input className="input" value={form.institution} onChange={e => set('institution', e.target.value)} /></div>
              <div>
                <label className="label">Tempo de Experiência</label>
                <select className="input" value={form.experience_time} onChange={e => set('experience_time', e.target.value)}>
                  <option value="">Selecionar</option>
                  <option>Nenhuma</option><option>Até 1 ano</option><option>1-3 anos</option><option>3-5 anos</option><option>Mais de 5 anos</option>
                </select>
              </div>
              <div><label className="label">Volume Máx. Refeições</label><input className="input" type="number" value={form.max_meals_volume} onChange={e => set('max_meals_volume', e.target.value)} /></div>
            </div>
            <MultiCheck label="Pós-graduações" options={POSTGRAD_OPTIONS} value={form.postgrad_options} onChange={v => set('postgrad_options', v)} />
            <MultiCheck label="Segmentos" options={SEGMENT_OPTIONS} value={form.segments} onChange={v => set('segments', v)} />
            <MultiCheck label="Áreas UAN" options={UAN_OPTIONS} value={form.uan_areas} onChange={v => set('uan_areas', v)} />
          </div>
        )}

        {tab === 'ferramentas' && (
          <div className="card p-4 md:p-5">
            <MultiCheck label="Ferramentas" options={TOOLS_OPTIONS} value={form.tools} onChange={v => set('tools', v)} />
          </div>
        )}

        {tab === 'disponibilidade' && (
          <div className="card p-4 md:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label className="label">Início Disponível</label><select className="input" value={form.available_start} onChange={e => set('available_start', e.target.value)}>
                  <option value="">Selecionar</option>
                  {['Imediato', 'Até 15 dias', '30 dias ou mais', ...(form.available_start && !['Imediato', 'Até 15 dias', '30 dias ou mais'].includes(form.available_start) ? [form.available_start] : [])].map(o => <option key={o}>{o}</option>)}
                </select></div>
              <div>
                <label className="label">Turno</label>
                <select className="input" value={form.work_shift} onChange={e => set('work_shift', e.target.value)}>
                  <option value="">Qualquer</option><option>Manhã</option><option>Tarde</option><option>Noite</option><option>Integral</option>
                </select>
              </div>
              <div><label className="label">Horário</label><input className="input" placeholder="Ex: 08h-18h" value={form.work_hours} onChange={e => set('work_hours', e.target.value)} /></div>
              <div>
                <label className="flex items-center gap-2 min-h-10 sm:mt-[23px] cursor-pointer text-sm text-ink-700">
                  <input type="checkbox" checked={form.available_weekends} onChange={e => set('available_weekends', e.target.checked)} className="rounded accent-primary-700" />
                  Disponível fins de semana
                </label>
              </div>
            </div>
            <MultiCheck label="Tipo de Contrato Preferido" options={CONTRACT_TYPE_OPTIONS} value={form.contract_types} onChange={v => set('contract_types', v)} />
          </div>
        )}

        {tab === 'pipeline' && (
          <div className="card p-4 md:p-5">
            <label className="label">Estágio no Pipeline</label>
            <select className="input" value={form.pipeline_stage} onChange={e => set('pipeline_stage', e.target.value)}>
              {PIPELINE_STAGES.filter(s => !['Em Processo de Contratação', 'Contratado'].includes(s)).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        )}

        <div className="flex justify-end gap-2 mt-5">
          <button type="button" className="btn-secondary" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={mutation.isPending || loadingCandidate}>{mutation.isPending ? 'Salvando...' : loadingCandidate ? 'Carregando...' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
