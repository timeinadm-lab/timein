import { useState, useEffect, FormEvent, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Camera } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { BRAZIL_STATES, DEFAULT_DOCUMENTS } from '../../lib/utils'
import { SignedImage } from '../../components/ui/SignedFile'
import { PageHeader } from '../../components/ui/kit'
import toast from 'react-hot-toast'

type Tab = 'pessoal' | 'profissional' | 'bancario'

const EMPTY = {
  full_name: '', rg: '', cpf: '', birth_date: '',
  phone: '', whatsapp: '', email: '', emergency_phone: '',
  address_street: '', address_number: '', address_neighborhood: '', address_city: '', address_zip: '',
  crn_number: '', crn_region: '', role: '', admission_date: '',
  status: 'Ativo' as 'Ativo' | 'Inativo' | 'Ocioso',
  dismissal_date: '', dismissal_reason: '',
  bank_name: '', bank_agency: '', bank_account: '', bank_account_type: 'Corrente' as 'Corrente' | 'Poupança', pix: '',
  photo_url: '',
}

export default function EmployeeForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const isEdit = !!id
  const [tab, setTab] = useState<Tab>('pessoal')
  const [form, setForm] = useState(EMPTY)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const { data: employee, isLoading: empLoading } = useQuery({
    queryKey: ['employee-edit', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('*').eq('id', id).single()
      if (error) throw error
      return data
    },
    enabled: isEdit,
  })

  useEffect(() => {
    if (employee) {
      setForm({ ...EMPTY, ...Object.fromEntries(Object.entries(employee).map(([k, v]) => [k, v == null ? (typeof EMPTY[k as keyof typeof EMPTY] === 'boolean' ? false : '') : v])) } as typeof EMPTY)
    }
  }, [employee])

  const mutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => {
      // CPF repetido gerava dois cadastros da mesma pessoa (vínculos e pagamentos
      // divididos entre os dois). Confere antes de gravar — com e sem pontuação.
      const cpf = String(payload.cpf || '').replace(/\D/g, '')
      if (cpf.length === 11) {
        const comPontos = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`
        let q = supabase.from('employees').select('id, full_name, status').or(`cpf.eq.${cpf},cpf.eq.${comPontos}`).limit(1)
        if (isEdit) q = q.neq('id', id!)
        const { data: mesmoCpf } = await q
        if (mesmoCpf?.length) {
          const outro = mesmoCpf[0] as { full_name: string; status?: string }
          throw new Error(`Esse CPF já está no cadastro de ${outro.full_name}${outro.status && outro.status !== 'Ativo' ? ` (${outro.status})` : ''}. Abra esse cadastro em vez de criar outro.`)
        }
      }
      if (isEdit) {
        if (payload.status === 'Inativo') {
          const { data: emp } = await supabase.from('employees').select('status').eq('id', id!).single()
          const { data: interest } = await supabase.from('vacancy_interests')
            .select('vacancy_id').eq('candidate_id', id!).eq('status', 'Contratado').limit(1).maybeSingle()
          if (emp?.status === 'Ativo' && interest?.vacancy_id) {
            const { data: vac } = await supabase.from('vacancies').select('hired_count').eq('id', interest.vacancy_id).single()
            if (vac) {
              await supabase.from('vacancies').update({
                hired_count: Math.max(0, (vac.hired_count || 1) - 1),
                status: 'Aberta',
              }).eq('id', interest.vacancy_id)
            }
          }
        }
        const { error } = await supabase.from('employees').update(payload).eq('id', id)
        if (error) throw error
        return id
      } else {
        // A senha NÃO vai no insert: o banco proíbe guardar credencial na tabela
        // de colaboradores (ela vive num cofre separado). Cria a pessoa primeiro
        // e define a senha pelo caminho oficial, que é quem sabe escrever lá.
        const { data, error } = await supabase.from('employees').insert(payload).select('id').single()
        if (error) throw error

        // Com senha padrão definida (migração 054), a pessoa entra com ela — igual à
        // contratação pela vaga. Antes criava sempre uma senha aleatória e a padrão
        // não funcionava para ela. Sem senha padrão configurada, cria uma.
        const { data: tipoSenha } = await supabase.rpc('portal_tipo_senha', { p_employee: data.id })
        if (tipoSenha === 'padrao') {
          toast.success('Colaborador criado! Acesso ao portal: CPF e a senha padrão.', { duration: 8000 })
          return data.id
        }
        const autoPin = String(Math.floor(100000 + Math.random() * 900000))
        const { error: pinErr } = await supabase.rpc('portal_set_pin', { p_employee: data.id, p_pin: autoPin })
        if (pinErr) {
          toast.error('Colaborador criado, mas a senha do portal não foi definida. Crie na aba Portal da ficha.', { duration: 8000 })
        } else {
          toast.success(`Colaborador criado! Senha do portal: ${autoPin}`, { duration: 8000 })
        }
        return data.id
      }
    },
    onSuccess: (newId) => {
      if (isEdit) toast.success('Colaborador atualizado!')
      qc.invalidateQueries({ queryKey: ['employees'] })
      navigate(`/colaboradores/${newId}`)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const set = (k: string, v: unknown) => setForm(p => ({ ...p, [k]: v }))

  const handlePhoto = async (file: File) => {
    if (!file.type.startsWith('image/')) { toast.error('Apenas imagens'); return }
    if (file.size > 5_000_000) { toast.error('Máx 5MB'); return }
    setUploading(true)
    const ext = file.name.split('.').pop()
    const path = `${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('fotos de funcionários').upload(path, file, { upsert: true })
    if (error) { toast.error('Erro no upload'); setUploading(false); return }
    set('photo_url', path) // guarda o caminho; a exibição usa URL assinada
    setUploading(false)
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    mutation.mutate({
      full_name: form.full_name,
      rg: form.rg || null,
      cpf: form.cpf || null,
      birth_date: form.birth_date || null,
      phone: form.phone || null,
      whatsapp: form.whatsapp || null,
      email: form.email || null,
      emergency_phone: form.emergency_phone || null,
      address_street: form.address_street || null,
      address_number: form.address_number || null,
      address_neighborhood: form.address_neighborhood || null,
      address_city: form.address_city || null,
      address_zip: form.address_zip || null,
      photo_url: form.photo_url || null,
      crn_number: form.crn_number || null,
      crn_region: form.crn_region || null,
      role: form.role || null,
      admission_date: form.admission_date || null,
      status: form.status,
      dismissal_date: form.dismissal_date || null,
      dismissal_reason: form.dismissal_reason || null,
      bank_name: form.bank_name || null,
      bank_agency: form.bank_agency || null,
      bank_account: form.bank_account || null,
      bank_account_type: form.bank_account_type,
      pix: form.pix || null,
    })
  }

  const TABS: { key: Tab; label: string }[] = [
    { key: 'pessoal', label: 'Dados pessoais' },
    { key: 'profissional', label: 'Profissional' },
    { key: 'bancario', label: 'Bancário' },
  ]

  // Repaginação 12/2026: cada aba é um cartão; dentro, seções com título e
  // campos em 2 colunas no computador (1 no celular)
  const secao = 'p-4 md:p-5 space-y-4'
  const grade = 'grid grid-cols-1 sm:grid-cols-2 gap-4'

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <PageHeader
        voltar={<button type="button" onClick={() => navigate(-1)} className="btn-ghost btn-sm -ml-2.5 max-md:h-10"><ArrowLeft size={16} strokeWidth={1.75} />Voltar</button>}
        title={isEdit ? 'Editar colaborador' : 'Novo colaborador'}
      />

      <div className="tabbar" role="tablist">
        {TABS.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            className={`tab ${tab === t.key ? 'tab-on' : ''}`}>
            {t.label}
          </button>
        ))}
      </div>

      {isEdit && empLoading && (
        <div className="card empty-state">
          <p className="empty-text">Carregando dados…</p>
        </div>
      )}

      <form onSubmit={handleSubmit} className={isEdit && empLoading ? 'hidden' : 'space-y-5'}>
        {/* ── DADOS PESSOAIS ── */}
        {tab === 'pessoal' && (
          <div className="card divide-y divide-line-soft">
            {/* Foto */}
            <div className="p-4 md:p-5 flex items-center gap-4">
              <button
                type="button"
                aria-label="Escolher foto"
                className="w-20 h-20 rounded-full bg-ink-50 flex items-center justify-center overflow-hidden border border-dashed border-line-strong hover:border-primary-700 transition-colors shrink-0"
                onClick={() => fileRef.current?.click()}
              >
                <SignedImage value={form.photo_url} bucket="fotos de funcionários" alt="foto" className="w-full h-full object-cover"
                  fallback={<Camera size={22} strokeWidth={1.75} className="text-ink-400" />} />
              </button>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink-900">Foto 3x4</p>
                <p className="hint mt-0.5">PNG, JPG — máx 5MB</p>
                {uploading && <p className="hint text-primary-700">Enviando…</p>}
              </div>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={e => e.target.files?.[0] && handlePhoto(e.target.files[0])} />
            </div>

            {/* Identificação */}
            <section className={secao}>
              <h2 className="section-title">Identificação</h2>
              <div className={grade}>
                <div className="col-span-full">
                  <label className="label">Nome completo *</label>
                  <input className="input" required value={form.full_name} onChange={e => set('full_name', e.target.value)} />
                </div>
                <div>
                  <label className="label">CPF <span className="font-normal text-ink-500">(login do portal)</span></label>
                  <input className={`input ${!form.cpf ? 'border-amber-400' : ''}`} placeholder="Só os números" inputMode="numeric" value={form.cpf} onChange={e => set('cpf', e.target.value.replace(/\D/g, ''))} />
                  {!form.cpf && <p className="hint text-amber-700">Sem o CPF a pessoa não entra no portal</p>}
                </div>
                <div>
                  <label className="label">RG</label>
                  <input className="input" placeholder="00.000.000-0" value={form.rg} onChange={e => set('rg', e.target.value)} />
                </div>
                <div>
                  <label className="label">Data de nascimento</label>
                  <input className="input" type="date" value={form.birth_date} onChange={e => set('birth_date', e.target.value)} />
                </div>
              </div>
            </section>

            {/* Contato */}
            <section className={secao}>
              <h2 className="section-title">Contato</h2>
              <div className={grade}>
                <div>
                  <label className="label">Telefone</label>
                  <input className="input" placeholder="(00) 0000-0000" value={form.phone} onChange={e => set('phone', e.target.value)} />
                </div>
                <div>
                  <label className="label">WhatsApp</label>
                  <input className="input" placeholder="(00) 90000-0000" value={form.whatsapp} onChange={e => set('whatsapp', e.target.value)} />
                </div>
                <div className="col-span-full">
                  <label className="label">E-mail</label>
                  <input className="input" type="email" value={form.email} onChange={e => set('email', e.target.value)} />
                </div>
                <div className="col-span-full">
                  <label className="label">Telefone de emergência</label>
                  <input className="input" placeholder="Nome e telefone do contato de emergência" value={form.emergency_phone} onChange={e => set('emergency_phone', e.target.value)} />
                </div>
              </div>
            </section>

            {/* Endereço */}
            <section className={secao}>
              <h2 className="section-title">Endereço</h2>
              <div className={grade}>
                <div className="col-span-full">
                  <label className="label">Rua / Avenida</label>
                  <input className="input" placeholder="Ex: Rua das Flores" value={form.address_street} onChange={e => set('address_street', e.target.value)} />
                </div>
                <div>
                  <label className="label">Número</label>
                  <input className="input" placeholder="123" value={form.address_number} onChange={e => set('address_number', e.target.value)} />
                </div>
                <div>
                  <label className="label">CEP</label>
                  <input className="input" placeholder="00000-000" value={form.address_zip} onChange={e => set('address_zip', e.target.value)} />
                </div>
                <div>
                  <label className="label">Bairro</label>
                  <input className="input" value={form.address_neighborhood} onChange={e => set('address_neighborhood', e.target.value)} />
                </div>
                <div>
                  <label className="label">Cidade</label>
                  <input className="input" value={form.address_city} onChange={e => set('address_city', e.target.value)} />
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ── PROFISSIONAL ── */}
        {tab === 'profissional' && (
          <div className="card divide-y divide-line-soft">
            <section className={secao}>
              <div className={grade}>
                <div><label className="label">Número CRN</label><input className="input" value={form.crn_number} onChange={e => set('crn_number', e.target.value)} /></div>
                <div>
                  <label className="label">Região CRN</label>
                  <select className="input" value={form.crn_region} onChange={e => set('crn_region', e.target.value)}>
                    <option value="">Selecionar</option>
                    {BRAZIL_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div><label className="label">Cargo / Função</label><input className="input" placeholder="Ex: Nutricionista Clínica" value={form.role} onChange={e => set('role', e.target.value)} /></div>
                <div><label className="label">Data de admissão</label><input className="input" type="date" value={form.admission_date} onChange={e => set('admission_date', e.target.value)} /></div>
                <div>
                  <label className="label">Status</label>
                  <select className="input" value={form.status} onChange={e => set('status', e.target.value as 'Ativo' | 'Inativo' | 'Ocioso')}>
                    <option>Ativo</option>
                    <option>Inativo</option>
                    <option>Ocioso</option>
                  </select>
                </div>
              </div>
            </section>
            {form.status === 'Inativo' && (
              <section className={secao}>
                <h2 className="section-title">Informações de saída</h2>
                <div className={grade}>
                  <div><label className="label">Data de saída</label><input className="input" type="date" value={form.dismissal_date} onChange={e => set('dismissal_date', e.target.value)} /></div>
                  <div>
                    <label className="label">Motivo</label>
                    <select className="input" value={form.dismissal_reason} onChange={e => set('dismissal_reason', e.target.value)}>
                      <option value="">Selecionar</option>
                      <option>Pediu demissão</option>
                      <option>Fim de contrato</option>
                      <option>Decisão da empresa</option>
                      <option>Outro</option>
                    </select>
                  </div>
                </div>
              </section>
            )}
          </div>
        )}

        {/* ── BANCÁRIO ── */}
        {tab === 'bancario' && (
          <div className="card">
            <section className={secao}>
              <div className={grade}>
                <div className="col-span-full"><label className="label">Banco</label><input className="input" placeholder="Ex: Nubank, Itaú, Bradesco..." value={form.bank_name} onChange={e => set('bank_name', e.target.value)} /></div>
                <div><label className="label">Agência</label><input className="input" placeholder="0000-0" value={form.bank_agency} onChange={e => set('bank_agency', e.target.value)} /></div>
                <div><label className="label">Conta corrente</label><input className="input" placeholder="00000-0" value={form.bank_account} onChange={e => set('bank_account', e.target.value)} /></div>
                <div>
                  <label className="label">Tipo de conta</label>
                  <select className="input" value={form.bank_account_type} onChange={e => set('bank_account_type', e.target.value as 'Corrente' | 'Poupança')}>
                    <option>Corrente</option>
                    <option>Poupança</option>
                  </select>
                </div>
                <div><label className="label">Chave PIX</label><input className="input" placeholder="CPF, e-mail, telefone ou aleatória" value={form.pix} onChange={e => set('pix', e.target.value)} /></div>
              </div>
            </section>
            <div className="card-foot">
              Os dados bancários são usados para geração de relatórios de pagamento. Mantenha sempre atualizado.
            </div>
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => navigate(-1)}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={mutation.isPending}>{mutation.isPending ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </div>
  )
}
