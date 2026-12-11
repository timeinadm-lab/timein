import { useState } from 'react'
import type { ReactNode } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowLeft, Edit, MessageCircle, UserCheck } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { formatWhatsApp, hojeISO } from '../../lib/utils'
import { SkeletonDetail } from '../../components/ui/Skeleton'
import { PageHeader, Cartao, Secao, Pill } from '../../components/ui/kit'
import NotasCandidato from './NotasCandidato'
import EtapaPill from './EtapaPill'

/** Par rótulo → valor da ficha (linha pontilhada até o valor, DESIGN.md) */
function Par({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="leader first:border-t-0 first:pt-0 last:pb-0">
      <span className="shrink-0 text-ink-500">{rotulo}</span>
      <i />
      <span className="min-w-0 text-right font-medium break-words">{children}</span>
    </div>
  )
}

/** Lista curta (pós-graduação, ferramentas): etiquetas neutras, sem cor */
function Etiquetas({ rotulo, itens }: { rotulo: string; itens: string[] }) {
  return (
    <div className="pt-3 mt-2.5 border-t border-line-soft">
      <p className="lbl mb-1.5">{rotulo}</p>
      <div className="flex flex-wrap gap-1">{itens.map(t => <span key={t} className="badge bg-ink-100 text-ink-700 font-medium">{t}</span>)}</div>
    </div>
  )
}

export default function CandidateDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [showWAModal, setShowWAModal] = useState(false)
  const [waMessage, setWAMessage] = useState('')

  const { data: candidate } = useQuery({
    queryKey: ['candidate', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('candidates').select('*').eq('id', id).single()
      if (error) throw error
      return data
    },
  })

  const { data: vacancyHistory } = useQuery({
    queryKey: ['candidate-vacancies', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('vacancy_interests')
        .select('*,vacancy:vacancies(id,title,city,state,status)')
        .eq('candidate_id', id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    },
  })

  // ── Contratar: o candidato vira colaborador aqui mesmo (19/11/2026) ─────────
  // A aba Vagas saiu ("a gente não tá usando") e era só por ela que alguém virava
  // colaborador. Agora é um botão na ficha: cria a PESSOA com os dados do
  // formulário e abre a ficha dela já no "+ Vincular" — valores, escala e dias de
  // pagamento continuam sendo combinados só lá, como antes.
  const qc = useQueryClient()
  const [contratando, setContratando] = useState(false)
  const [contrato, setContrato] = useState({ cpf: '', admissao: hojeISO() })
  const soNumeros = (s?: string | null) => String(s || '').replace(/\D/g, '')

  // Colaborador que já veio deste candidato (para não cadastrar duas vezes)
  const { data: jaColaborador } = useQuery({
    queryKey: ['candidate-employee', id],
    enabled: !!candidate,
    queryFn: async () => {
      const porOrigem = await supabase.from('employees').select('id,full_name,status').eq('candidate_id', id!).limit(1).maybeSingle()
      if (porOrigem.data) return porOrigem.data as { id: string; full_name: string; status: string }
      // Contratado antes desta mudança (pela vaga): acha pelo interesse contratado
      const { data: vi } = await supabase.from('vacancy_interests').select('employee_id').eq('candidate_id', id!).not('employee_id', 'is', null).limit(1).maybeSingle()
      const empId = (vi as { employee_id?: string } | null)?.employee_id
      if (!empId) return null
      const { data } = await supabase.from('employees').select('id,full_name,status').eq('id', empId).maybeSingle()
      return (data || null) as { id: string; full_name: string; status: string } | null
    },
  })

  const contratar = useMutation({
    mutationFn: async () => {
      const cpf = soNumeros(contrato.cpf)
      if (cpf && cpf.length !== 11) throw new Error('O CPF precisa ter 11 números (ou deixe em branco para preencher depois).')
      if (cpf) {
        const { data: mesmoCpf } = await supabase.from('employees').select('id,full_name').eq('cpf', cpf).limit(1).maybeSingle()
        if (mesmoCpf) throw new Error(`Já existe colaborador com este CPF: ${mesmoCpf.full_name}. Abra a ficha dele em Colaboradores.`)
      }
      const base = {
        full_name: candidate.full_name, cpf: cpf || null,
        whatsapp: candidate.whatsapp || null, phone: candidate.whatsapp || null, email: candidate.email || null,
        crn_number: candidate.crn_number || null, crn_region: candidate.crn_region || null,
        role: candidate.formation || null, address_city: candidate.city || null,
        status: 'Ativo', admission_date: contrato.admissao || hojeISO(),
      }
      // candidate_id é da migração 110: sem ela, cadastra do mesmo jeito
      let r = await supabase.from('employees').insert({ ...base, candidate_id: id }).select('id').single()
      if (r.error && /candidate_id/.test(r.error.message)) r = await supabase.from('employees').insert(base).select('id').single()
      if (r.error) throw new Error(r.error.message)
      const empId = r.data.id as string
      // Senha do portal: a padrão, quando existe (054); senão uma própria, mostrada uma vez
      let senha: string | null = null
      const { data: tipoSenha } = await supabase.rpc('portal_tipo_senha', { p_employee: empId })
      if (tipoSenha !== 'padrao') {
        const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        const nova = Array.from(crypto.getRandomValues(new Uint32Array(8)), n => letras[n % letras.length]).join('')
        const { error: pinErr } = await supabase.rpc('portal_set_pin', { p_employee: empId, p_pin: nova })
        senha = pinErr ? null : nova
      }
      await supabase.from('candidates').update({ pipeline_stage: 'Contratado' }).eq('id', id!)
      return { empId, senha, semCpf: !cpf }
    },
    onSuccess: ({ empId, senha, semCpf }) => {
      toast.success(senha ? `Colaborador criado. Portal: CPF + senha ${senha}` : 'Colaborador criado. Portal: CPF + senha padrão.', { duration: 9000 })
      if (semCpf) toast('Sem CPF ela não entra no portal: preencha na ficha.', { duration: 8000 })
      qc.invalidateQueries({ queryKey: ['candidate', id] })
      qc.invalidateQueries({ queryKey: ['candidate-employee', id] })
      qc.invalidateQueries({ queryKey: ['candidates'] })
      qc.invalidateQueries({ queryKey: ['employees'] })
      setContratando(false)
      navigate(`/colaboradores/${empId}?abrir=vinculo`)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (!candidate) return <SkeletonDetail />

  // Repaginação 12/2026 (DESIGN.md): topo com nome + etapa + ações; dados em
  // pares rótulo → valor; o histórico antigo das vagas fica recolhido.
  const onde = candidate.state ? [candidate.city, candidate.state].filter(Boolean).join(', ') : ''
  const resumoTopo = [onde, candidate.formation].filter(Boolean).join(' · ')
  type Interesse = { vacancy?: { title?: string; city?: string; state?: string; status?: string } }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <PageHeader
        voltar={<button onClick={() => navigate(-1)} className="btn-ghost btn-sm -ml-2.5 max-md:h-10"><ArrowLeft size={16} strokeWidth={1.75} />Voltar</button>}
        title={candidate.full_name}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <EtapaPill etapa={candidate.pipeline_stage} />
            {resumoTopo && <span>{resumoTopo}</span>}
          </span>
        }
        actions={<>
          {candidate.whatsapp && (
            <button onClick={() => { setWAMessage(''); setShowWAModal(true) }} className="btn-secondary" aria-label="WhatsApp" title="WhatsApp">
              <MessageCircle size={16} strokeWidth={1.75} /><span className="max-sm:hidden">WhatsApp</span>
            </button>
          )}
          <button onClick={() => navigate(`/candidatos/${id}/editar`)} className="btn-secondary" aria-label="Editar" title="Editar"><Edit size={16} strokeWidth={1.75} /><span className="max-sm:hidden">Editar</span></button>
          {jaColaborador ? (
            <button onClick={() => navigate(`/colaboradores/${jaColaborador.id}`)} className="btn-secondary"><UserCheck size={16} strokeWidth={1.75} />Ver ficha de colaborador</button>
          ) : candidate.pipeline_stage !== 'Inativo' && (
            <button onClick={() => { setContrato({ cpf: '', admissao: hojeISO() }); setContratando(true) }} className="btn-primary"><UserCheck size={16} strokeWidth={1.75} />Contratar</button>
          )}
        </>}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
        <Cartao titulo="Dados pessoais">
          <div>
            <Par rotulo="WhatsApp">{candidate.whatsapp || '-'}</Par>
            <Par rotulo="E-mail">{candidate.email || '-'}</Par>
            {/* Sem região preenchida saía "84826/null" na cara do usuário */}
            <Par rotulo="CRN">{candidate.crn_number ? [candidate.crn_number, candidate.crn_region].filter(Boolean).join('/') : '-'}</Par>
            <Par rotulo="Idade">{candidate.idade || '-'}</Par>
            <Par rotulo="Pode começar">{candidate.available_start || '-'}</Par>
            <Par rotulo="Veículo">{candidate.has_vehicle ? 'Sim' : 'Não'}</Par>
            <Par rotulo="Viagens">{candidate.requires_travel ? 'Aceita' : 'Não'}</Par>
            <Par rotulo="Mudança">{candidate.requires_relocation ? 'Aceita' : 'Não'}</Par>
          </div>
        </Cartao>

        <Cartao titulo="Formação">
          <div>
            <Par rotulo="Formação">{candidate.formation || '-'}</Par>
            <Par rotulo="Instituição">{candidate.institution || '-'}</Par>
            <Par rotulo="Experiência">{candidate.experience_time || '-'}</Par>
            <Par rotulo="Maior volume de refeições">{candidate.volume_refeicoes || (candidate.max_meals_volume ? `a partir de ${Number(candidate.max_meals_volume).toLocaleString('pt-BR')}` : '-')}</Par>
          </div>
          {candidate.postgrad_options?.length > 0 && <Etiquetas rotulo="Pós-graduação" itens={candidate.postgrad_options} />}
          {candidate.tools?.length > 0 && <Etiquetas rotulo="Ferramentas" itens={candidate.tools} />}
        </Cartao>
      </div>

      {/* Resposta aberta do formulário (18/11/2026): pode ser um texto longo */}
      {candidate.sobre && (
        <Cartao titulo="Sobre a pessoa e a experiência em UAN">
          <p className="text-sm text-ink-700 whitespace-pre-wrap break-words leading-relaxed max-h-96 overflow-y-auto">{candidate.sobre}</p>
        </Cartao>
      )}

      <NotasCandidato candidateId={id!} />

      {/* Histórico das vagas (aba que saiu em 11/2026): recolhido, abre num clique */}
      {vacancyHistory && vacancyHistory.length > 0 && (
        <Secao titulo="Processos seletivos antigos" resumo={`${vacancyHistory.length} da época das vagas`} semPadding>
          <ul className="divide-y divide-line-soft">
            {vacancyHistory.map(vi => {
              const vaga = (vi as Interesse).vacancy
              return (
                <li key={vi.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 md:px-5 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink-900">{vaga?.title || 'Vaga removida'}</p>
                    <p className="text-xs text-ink-500">{vaga?.city}, {vaga?.state}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <Pill tom={vi.status === 'Aprovado' ? 'done' : vi.status === 'Reprovado' ? 'muted' : 'attention'}>{vi.status || 'Em avaliação'}</Pill>
                    <Pill tom={vaga?.status === 'Aberta' ? 'today' : 'muted'}>Vaga {vaga?.status || '-'}</Pill>
                  </div>
                </li>
              )
            })}
          </ul>
        </Secao>
      )}

      {/* Contratar: vira colaborador e segue para o vínculo */}
      {contratando && (
        <div className="modal-overlay">
          <div className="modal-box max-w-md space-y-4">
            <div>
              <h3 className="section-title">Contratar {candidate.full_name}</h3>
              <p className="text-sm text-ink-500 mt-1">Vira colaborador com os dados do formulário (nome, WhatsApp, e-mail, CRN, cidade). Em seguida abre a ficha para você vincular ao cliente e combinar valores.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">CPF</label>
                <input className="input" inputMode="numeric" placeholder="Só números" value={contrato.cpf} onChange={e => setContrato(p => ({ ...p, cpf: e.target.value }))} autoFocus />
                <p className="hint">É o login no portal. Pode preencher depois.</p>
              </div>
              <div>
                <label className="label">Data de início</label>
                <input className="input" type="date" value={contrato.admissao} onChange={e => setContrato(p => ({ ...p, admissao: e.target.value }))} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" disabled={contratar.isPending} onClick={() => setContratando(false)}>Cancelar</button>
              <button className="btn-primary" disabled={contratar.isPending} onClick={() => contratar.mutate()}>{contratar.isPending ? 'Criando…' : 'Contratar e vincular'}</button>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp modal */}
      {showWAModal && (
        <div className="modal-overlay">
          <div className="modal-box max-w-md space-y-4">
            <h3 className="section-title">Mensagem WhatsApp</h3>
            <textarea className="input" rows={5} value={waMessage} onChange={e => setWAMessage(e.target.value)} placeholder={`Olá ${candidate.full_name}, ...`} aria-label="Mensagem" />
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setShowWAModal(false)}>Cancelar</button>
              <a
                href={formatWhatsApp(candidate.whatsapp) + (waMessage ? `?text=${encodeURIComponent(waMessage)}` : '')}
                target="_blank" rel="noreferrer"
                className="btn-primary"
                onClick={() => setShowWAModal(false)}
              >Abrir WhatsApp</a>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
