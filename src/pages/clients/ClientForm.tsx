import { useState, useEffect, useRef, FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { comprimirImagem, extensaoDoArquivo } from '../../lib/imagem'
import { PageHeader } from '../../components/ui/kit'
import toast from 'react-hot-toast'

export default function ClientForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const isEdit = !!id

  const [dataLoaded, setDataLoaded] = useState(!isEdit)
  const [form, setForm] = useState({
    name: '', cnpj: '', address: '',
    contact_name: '', contact_phone: '', contact_email: '',
    contract_start: '', contract_end: '',
    supervisor_id: '', requires_supervision: false,
    supervision_visits_per_month: '', target_employees: '1', observations: '',
  })
  // Logo do cliente: sai no canto direito do PDF do relatório de visita (20/11/2026).
  // Sem logo, o relatório sai só com a nossa.
  const [logo, setLogo] = useState<string | null>(null)
  const [enviandoLogo, setEnviandoLogo] = useState(false)
  const enviarLogo = async (arquivo?: File) => {
    if (!arquivo) return
    if (!arquivo.type.startsWith('image/')) { toast.error('Escolha uma imagem (PNG ou JPG).'); return }
    setEnviandoLogo(true)
    try {
      const f = await comprimirImagem(arquivo, 800, 0.9)
      const caminho = `clientes/logos/${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${extensaoDoArquivo(f)}`
      const { error } = await supabase.storage.from('arquivos').upload(caminho, f, { upsert: false, contentType: f.type || undefined })
      if (error) throw error
      setLogo(caminho)
    } catch (e) { toast.error('A logo não subiu: ' + (e as Error).message) }
    setEnviandoLogo(false)
  }

  // Units: just names — visit rates are defined per vacancy, not per unit
  const [units, setUnits] = useState<string[]>([])
  const [unitInput, setUnitInput] = useState('')

  const { data: supervisors } = useQuery({
    queryKey: ['user-profiles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id,full_name,role').order('full_name')
      if (error) throw error
      return data || []
    },
  })

  // Load existing data when editing.
  // O preenchimento é um efeito, não parte do queryFn: com staleTime de 30s o
  // queryFn não roda quando o dado já está no cache (sair do formulário e
  // voltar em seguida), a tela abriria em branco e salvar gravaria vazio.
  const { data: clientData } = useQuery({
    queryKey: ['client-edit', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('*').eq('id', id).single()
      if (error) throw error
      const { data: existingUnits } = await supabase.from('client_units').select('name').eq('client_id', id).order('name')
      return { ...data, __units: (existingUnits || []).map(u => u.name) }
    },
    enabled: isEdit,
  })

  const populated = useRef(false)
  useEffect(() => {
    if (!clientData || populated.current) return
    populated.current = true
    const data = clientData
    if (data.__units?.length) setUnits(data.__units)
    setLogo((data as { logo_url?: string | null }).logo_url || null)
    setForm({
        name: data.name || '',
        cnpj: data.cnpj || '',
        address: data.address || '',
        contact_name: data.contact_name || '',
        contact_phone: data.contact_phone || '',
        contact_email: data.contact_email || '',
        contract_start: data.contract_start || '',
        contract_end: data.contract_end || '__indeterminate__',
        supervisor_id: data.supervisor_id || '',
        requires_supervision: !!data.requires_supervision,
        supervision_visits_per_month: data.supervision_visits_per_month != null ? String(data.supervision_visits_per_month) : '',
        target_employees: data.target_employees != null ? String(data.target_employees) : '1',
      observations: data.observations || '',
    })
    setDataLoaded(true)
  }, [clientData])

  const addUnit = () => {
    if (!unitInput.trim()) return
    // Nome repetido no mesmo cliente vira duas unidades iguais na lista do portal
    if (units.some(u => u.trim().toLowerCase() === unitInput.trim().toLowerCase())) {
      toast.error('Essa unidade já está na lista'); return
    }
    setUnits(prev => [...prev, unitInput.trim()])
    setUnitInput('')
  }

  const removeUnit = (i: number) => setUnits(prev => prev.filter((_, j) => j !== i))

  const mutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: form.name,
        cnpj: form.cnpj || null,
        address: form.address || null,
        contact_name: form.contact_name || null,
        contact_phone: form.contact_phone || null,
        contact_email: form.contact_email || null,
        contract_start: form.contract_start || null,
        contract_end: form.contract_end && form.contract_end !== '__indeterminate__' ? form.contract_end : null,
        supervisor_id: form.supervisor_id || null,
        requires_supervision: form.requires_supervision,
        supervision_visits_per_month: form.supervision_visits_per_month ? Number(form.supervision_visits_per_month) : null,
        target_employees: Math.max(1, Number(form.target_employees) || 1),
        observations: form.observations || null,
        logo_url: logo,
      }

      let clientId = id
      if (isEdit) {
        const { error } = await supabase.from('clients').update(payload).eq('id', id)
        if (error) throw error
      } else {
        const { data, error } = await supabase.from('clients').insert(payload).select('id').single()
        if (error) throw error
        clientId = data.id
      }

      // Unidades: só cria as novas e remove as tiradas. Antes apagava todas e
      // criava de novo — as visitas/agenda/valores perdiam a unidade, e quando o
      // apagar falhava (unidade em uso) cada edição duplicava a lista inteira.
      const norm = (n: string) => n.trim().toLowerCase()
      const { data: atuais, error: errAtuais } = isEdit
        ? await supabase.from('client_units').select('id,name').eq('client_id', clientId!)
        : { data: [] as { id: string; name: string }[], error: null }
      if (errAtuais) throw errAtuais
      const nomesAtuais = new Set((atuais || []).map(u => norm(u.name)))
      const novas = Array.from(new Set(units.map(norm)))
        .map(n => units.find(u => norm(u) === n)!)
        .filter(n => !nomesAtuais.has(norm(n)))
      if (novas.length > 0) {
        const { error } = await supabase.from('client_units').insert(novas.map(name => ({ client_id: clientId, name })))
        if (error) throw error
      }
      const tiradas = (atuais || []).filter(u => !units.some(n => norm(n) === norm(u.name)))
      const naoRemovidas: string[] = []
      for (const u of tiradas) {
        const { error } = await supabase.from('client_units').delete().eq('id', u.id)
        if (error) naoRemovidas.push(u.name)
      }
      if (naoRemovidas.length) {
        toast.error(`Não removi ${naoRemovidas.join(', ')}: já tem visita ou agenda nessa unidade.`, { duration: 8000 })
      }
    },
    onSuccess: () => {
      toast.success(isEdit ? 'Cliente atualizado!' : 'Cliente criado!')
      qc.invalidateQueries({ queryKey: ['clients'] })
      qc.invalidateQueries({ queryKey: ['client-units'] })
      navigate('/clientes')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const set = (k: string, v: unknown) => setForm(prev => ({ ...prev, [k]: v }))

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (isEdit && !dataLoaded) {
      toast.error('Os dados ainda não carregaram. Recarregue a página antes de salvar.')
      return
    }
    mutation.mutate()
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <PageHeader
        voltar={
          <button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm max-md:h-10 -ml-2.5">
            <ArrowLeft size={16} strokeWidth={1.75} /> Voltar
          </button>
        }
        title={isEdit ? 'Editar cliente' : 'Novo cliente'}
      />

      <form onSubmit={handleSubmit} className="space-y-5">

        {/* Dados da Empresa */}
        <section className="card p-4 md:p-5 space-y-4">
          <h2 className="section-title">Dados da empresa</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="col-span-full">
              <label className="label">Nome *</label>
              <input className="input" required value={form.name} onChange={e => set('name', e.target.value)} placeholder="Ex: Hospital Santa Casa" />
            </div>
            <div>
              <label className="label">CNPJ</label>
              <input className="input" value={form.cnpj} onChange={e => set('cnpj', e.target.value)} placeholder="00.000.000/0001-00" />
            </div>
            <div className="col-span-full">
              <label className="label">Endereço</label>
              <input className="input" value={form.address} onChange={e => set('address', e.target.value)} />
            </div>
            <div className="col-span-full">
              <span className="label">Logo do cliente</span>
              <div className="flex items-center gap-3 flex-wrap">
                {logo
                  ? <img src={supabase.storage.from('arquivos').getPublicUrl(logo).data.publicUrl} alt="Logo do cliente" className="h-14 max-w-[10rem] object-contain rounded-lg border border-line bg-white p-1" />
                  : <div className="h-14 w-28 rounded-lg border border-dashed border-line-strong flex items-center justify-center text-xs text-ink-500">Sem logo</div>}
                <label className="btn-secondary cursor-pointer">
                  {enviandoLogo ? 'Enviando…' : logo ? 'Trocar a logo' : 'Escolher a logo'}
                  <input type="file" accept="image/*" className="hidden" disabled={enviandoLogo} onChange={e => { void enviarLogo(e.target.files?.[0]); e.target.value = '' }} />
                </label>
                {logo && <button type="button" className="btn-ghost" onClick={() => setLogo(null)}>Tirar</button>}
              </div>
              <p className="hint">Sai no canto direito do relatório de visita em PDF. Sem logo, sai só a nossa.</p>
            </div>
          </div>
        </section>

        {/* Unidades — opcional na criação, pode adicionar depois */}
        <section className="card p-4 md:p-5 space-y-3">
          <div>
            <h2 className="section-title">Unidades</h2>
            <p className="hint !mt-0.5">Pode adicionar depois, mas é preciso ao menos uma para vincular colaboradores.</p>
          </div>

          {units.length > 0 && (
            <ul className="border border-line rounded-lg divide-y divide-line-soft">
              {units.map((name, i) => (
                <li key={i} className="flex items-center justify-between gap-3 pl-3 pr-1 py-1">
                  <span className="text-sm text-ink-900 min-w-0 truncate">{name}</span>
                  <button type="button" onClick={() => removeUnit(i)} className="btn-icon max-md:w-11 max-md:h-11 hover:!text-red-700" aria-label={`Tirar a unidade ${name}`} title="Tirar">
                    <X size={16} strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex gap-2">
            <input
              className="input flex-1 min-w-0"
              aria-label="Nome da unidade"
              placeholder="Ex: UAN Central, Refeitório Norte..."
              value={unitInput}
              onChange={e => setUnitInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), addUnit())}
            />
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={addUnit}
              disabled={!unitInput.trim()}
            >
              <Plus size={16} strokeWidth={1.75} /> Adicionar
            </button>
          </div>
        </section>

        {/* Contato */}
        <section className="card p-4 md:p-5 space-y-4">
          <h2 className="section-title">Contato</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">Nome do contato</label>
              <input className="input" value={form.contact_name} onChange={e => set('contact_name', e.target.value)} />
            </div>
            <div>
              <label className="label">Telefone</label>
              <input className="input" value={form.contact_phone} onChange={e => set('contact_phone', e.target.value)} />
            </div>
            <div className="col-span-full">
              <label className="label">E-mail</label>
              <input className="input" type="email" value={form.contact_email} onChange={e => set('contact_email', e.target.value)} />
            </div>
          </div>
        </section>

        {/* Contrato */}
        <section className="card p-4 md:p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="section-title">Contrato</h2>
            {form.contract_start && form.contract_end && form.contract_end !== '__indeterminate__' && (() => {
              const months = Math.round((new Date(form.contract_end).getTime() - new Date(form.contract_start).getTime()) / (1000 * 60 * 60 * 24 * 30.44))
              return months > 0 ? (
                <span className="text-[13px] text-ink-500">
                  Duração: <strong className="font-semibold text-ink-900 tnum">{months} meses</strong>
                </span>
              ) : null
            })()}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">Data início</label>
              <input className="input" type="date" value={form.contract_start} onChange={e => set('contract_start', e.target.value)} />
            </div>
            {form.contract_end !== '__indeterminate__' && (
              <div>
                <label className="label">Data fim</label>
                <input className="input" type="date" value={form.contract_end} onChange={e => set('contract_end', e.target.value)} />
              </div>
            )}
            <div className="col-span-full">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  className="rounded mt-0.5"
                  checked={form.contract_end === '__indeterminate__'}
                  onChange={e => set('contract_end', e.target.checked ? '__indeterminate__' : '')}
                />
                <span className="text-sm text-ink-900">
                  Contrato por tempo indeterminado
                  <span className="hint !mt-0.5">Sem data de vencimento — pode ser rescindido a qualquer momento.</span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* Supervisão */}
        <section className="card p-4 md:p-5 space-y-4">
          <h2 className="section-title">Supervisão</h2>
          {/* Meta de cobertura — alimenta o sinal verde/amarelo/vermelho na lista */}
          <div>
            <label className="label">Quantos colaboradores este cliente precisa?</label>
            <input className="input sm:w-40" type="number" min={1} placeholder="1"
              value={form.target_employees} onChange={e => set('target_employees', e.target.value)} />
            <p className="hint">Na lista de clientes: vermelho sem ninguém vinculado, amarelo abaixo da meta, verde na meta.</p>
          </div>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input type="checkbox" checked={form.requires_supervision} onChange={e => set('requires_supervision', e.target.checked)} className="rounded" />
            <span className="text-sm text-ink-900">Este cliente requer supervisão periódica</span>
          </label>

          {form.requires_supervision && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label">Visitas de supervisão/mês</label>
                <input className="input" type="number" value={form.supervision_visits_per_month} onChange={e => set('supervision_visits_per_month', e.target.value)} />
              </div>
              <div>
                <label className="label">Supervisor responsável</label>
                <select className="input" value={form.supervisor_id} onChange={e => set('supervisor_id', e.target.value)}>
                  <option value="">Selecionar...</option>
                  {supervisors?.map(s => (
                    <option key={s.id} value={s.id}>{s.full_name} ({s.role})</option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </section>

        {/* Observações */}
        <section className="card p-4 md:p-5 space-y-4">
          <h2 className="section-title">Observações</h2>
          <textarea className="input" rows={3} aria-label="Observações" value={form.observations} onChange={e => set('observations', e.target.value)} />
        </section>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
          <button type="button" className="btn-secondary w-full sm:w-auto" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn-primary w-full sm:w-auto" disabled={mutation.isPending}>
            {mutation.isPending ? 'Salvando...' : isEdit ? 'Salvar alterações' : 'Criar cliente'}
          </button>
        </div>
      </form>
    </div>
  )
}
