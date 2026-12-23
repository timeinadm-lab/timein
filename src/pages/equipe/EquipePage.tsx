import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ChevronLeft, ChevronRight, FileDown, Plus, Trash2, FileText, Check, X, Pencil, Repeat } from 'lucide-react'
import { supabase, fetchAll } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { formatCurrency, formatDate, hojeISO, formatLocalTime } from '../../lib/utils'
import { getSignedUrl } from '../../lib/storage'
import { SignedLink } from '../../components/ui/SignedFile'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { SkeletonRows } from '../../components/ui/Skeleton'
import { PageHeader, Fatos, Fato, Pill, Stamp, Segmentos } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'
import { comprimirImagem, miniaturaJpeg } from '../../lib/imagem'
import {
  periodoDe, andarPeriodo, saldoDoCaixa, textoDoSaldo, ROTULO_PAPEL, ROTULO_TIPO_CAIXA,
  ROTULO_TIPO_VISITA, ROTULO_SITUACAO_VISITA, situacaoDaVisitaEquipe, minutosDaVisita, horasTexto, tipoDaVisita, ehPaga,
  gradeDoMes, mesDoPeriodo,
} from '../../lib/equipe'
import type { Periodo, TipoPeriodo, LancamentoCaixa, TipoVisitaEquipe, SituacaoVisitaEquipe } from '../../lib/equipe'

/**
 * Meu trabalho (antes "Equipe") — o trabalho de quem tem login no sistema
 * (pedido do Gabriel, 01/10/2026). Junta sozinho o que a pessoa já registra
 * (atividades, reuniões/compromissos, supervisões) e o caixa de compras
 * (migração 075). Cada um vê o seu; só a contabilidade vê todos (migração 078).
 * A própria pessoa baixa o relatório (semana ou mês) e entrega para a chefe.
 *
 * 19/10/2026: calendário grande do mês com tudo da pessoa, e o registro de
 * visita (= vistoria) ou supervisão como no portal (cliente, entrada e saída) —
 * sem pagamento: só entra no relatório e no calendário (migração 099). A visita
 * paga (valor + aprovação da contabilidade) continua como opção.
 */

type Perfil = { id: string; full_name: string; role: string; photo_url?: string | null; employee_id?: string | null }
type Atividade = { id: string; user_id: string; activity_date: string; activity_name: string; notes?: string | null; done: boolean | null }
type Compromisso = { id: string; title: string; category?: string | null; scheduled_at: string; status?: string | null; notes?: string | null; recruiter_id?: string | null; participant_ids?: string[] | null; client?: { name?: string } | null }
type Supervisao = { id: string; supervisor_id: string | null; visit_date: string; status?: string | null; unit_name?: string | null; observations?: string | null; motivo_nao_realizada?: string | null; checked_in_at?: string | null; client?: { name?: string } | null }
type VisitaEquipe = {
  id: string; user_id: string; client_id: string | null; unidade?: string | null; data: string
  entrada?: string | null; saida?: string | null; valor?: number | string | null; relatorio?: string | null; observacoes?: string | null
  status: 'pendente' | 'aprovada' | 'recusada' | 'registrada'; motivo_recusa?: string | null; client?: { name?: string } | null
  paga?: boolean | null; tipo?: string | null
}
type ModeloVisita = { id: string; client_id: string | null; unidade?: string | null; valor?: number | string | null; entrada?: string | null; saida?: string | null; observacoes?: string | null; paga?: boolean | null; tipo?: string | null }
type InicialVisita = {
  qual?: Qual   // o que abre no Registrar (visita, supervisão, reunião, atividade)
  id?: string; tipo?: TipoVisitaEquipe; paga?: boolean; cliente?: string; unidade?: string; data?: string
  entrada?: string; saida?: string; valor?: string; obs?: string
}
type Dados = { perfis: Perfil[]; atividades: Atividade[]; compromissos: Compromisso[]; supervisoes: Supervisao[]; caixa: LancamentoCaixa[]; caixaErro: boolean; visitas: VisitaEquipe[]; visitasErro: boolean }

// Situação com o tom do sistema (DESIGN.md): uma cor = um significado.
// Programada fica sem tom (bolinha vazia); recusada não tem efeito (cinza).
const TOM_SITUACAO: Record<SituacaoVisitaEquipe, Tom | undefined> = {
  programada: undefined, sem_horario: 'attention', realizada: 'done',
  pendente: 'attention', aprovada: 'done', recusada: 'muted',
}
// Botões só-ícone das linhas: 32px no computador, 40px no celular
const ICONE = 'btn-icon w-8 h-8 max-md:w-10 max-md:h-10'
// Escolha em grade nas janelas: a mesma cara do .segmented, com botões de 40px
const GRADE_ESCOLHA = 'grid gap-0.5 p-0.5 rounded-lg border border-line bg-ground'
const opcaoEscolha = (on: boolean) =>
  `h-10 px-1 rounded-md text-[13px] leading-tight transition-colors ${on ? 'bg-white text-ink-900 font-semibold ring-1 ring-line' : 'font-medium text-ink-500 hover:text-ink-900'}`
const maiuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const situacao = (v: VisitaEquipe) => situacaoDaVisitaEquipe(v, hojeISO())
// A própria pessoa corrige e apaga enquanto não foi decidida (paga) — a não paga, sempre
const editavel = (v: VisitaEquipe) => v.status === 'pendente' || v.status === 'registrada'
const horarioDaVisita = (v: VisitaEquipe) => {
  const min = minutosDaVisita(v.entrada, v.saida)
  return min == null ? null : `${v.entrada!.slice(0, 5)}–${v.saida!.slice(0, 5)} · ${horasTexto(min)}`
}
const paraEditar = (v: VisitaEquipe): InicialVisita => ({
  id: v.id, tipo: tipoDaVisita(v), paga: ehPaga(v), cliente: v.client_id || '', unidade: v.unidade || '', data: v.data,
  entrada: (v.entrada || '').slice(0, 5), saida: (v.saida || '').slice(0, 5), valor: v.valor != null ? String(v.valor).replace('.', ',') : '', obs: v.observacoes || '',
})
const paraRepetir = (v: VisitaEquipe): InicialVisita => ({ ...paraEditar(v), id: undefined, data: undefined })

const iniciais = (nome: string) => nome.split(' ').filter(Boolean).slice(0, 2).map(s => s[0]).join('').toUpperCase()
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const diaLongo = (ds: string) => `${DIAS[new Date(ds.slice(0, 10) + 'T12:00:00').getDay()]}, ${formatDate(ds.slice(0, 10))}`
// Compromisso é gravado como "hora de parede" (cadastrou 11h → banco guarda 11:00, sem fuso).
// new Date() convertia para Brasília e 11h virava 08h no relatório (05/10/2026).
const hora = (ts: string) => formatLocalTime(ts)
// checked_in_at é carimbo real (com fuso): converte para o horário do aparelho
const horaReal = (ts: string) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) // fuso-ok: carimbo real
const situacaoSup = (s: Supervisao) => s.status === 'nao_realizada' ? 'Não realizada' : s.status === 'agendada' ? 'Agendada' : 'Realizada'
const tomSup = (s: Supervisao): Tom | undefined => situacaoSup(s) === 'Realizada' ? 'done' : situacaoSup(s) === 'Não realizada' ? 'late' : undefined
const tomCompromisso = (status?: string | null): Tom | undefined =>
  /realiz/i.test(status || '') ? 'done' : /falt/i.test(status || '') ? 'late' : /cancel/i.test(status || '') ? 'muted' : undefined
const doUsuario = (c: Compromisso, uid: string) => c.recruiter_id === uid || (c.participant_ids || []).includes(uid)

/** Tudo do período — de todo mundo (lista da chefia) ou de uma pessoa */
async function carregar(p: { ini: string; fim: string }, uid?: string): Promise<Dados> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dele = (q: any, col: string) => (uid ? q.eq(col, uid) : q)
  // Com a migração 076 o login tem o cadastro de colaborador ligado; sem ela, só o básico
  const comCadastro = await supabase.from('user_profiles').select('id, full_name, role, photo_url, employee_id').order('full_name')
  const perfisR = comCadastro.error ? await supabase.from('user_profiles').select('id, full_name, role, photo_url').order('full_name') : comCadastro
  const [atividades, compromissos, supervisoes, caixaR, visitasR] = await Promise.all([
    fetchAll<Atividade>(() => dele(supabase.from('activity_logs').select('id, user_id, activity_date, activity_name, notes, done'), 'user_id')
      .gte('activity_date', p.ini).lte('activity_date', p.fim).order('id')),
    fetchAll<Compromisso>(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q: any = supabase.from('interviews').select('id, title, category, scheduled_at, status, notes, recruiter_id, participant_ids, client:clients(name)')
        .gte('scheduled_at', `${p.ini}T00:00:00`).lte('scheduled_at', `${p.fim}T23:59:59`)   // hora de parede: sem fuso
      if (uid) q = q.or(`recruiter_id.eq.${uid},participant_ids.cs.{${uid}}`)
      return q.order('id')
    }),
    fetchAll<Supervisao>(() => dele(supabase.from('supervision_visits').select('*, client:clients(name)'), 'supervisor_id')
      .gte('visit_date', p.ini).lte('visit_date', p.fim).order('id')),
    // Caixa: tudo (o saldo vem de antes do período também)
    dele(supabase.from('equipe_caixa').select('*'), 'user_id').order('data'),
    // Visitas e supervisões registradas (pagas 076 e não pagas 099)
    dele(supabase.from('equipe_visitas').select('*, client:clients(name)'), 'user_id').gte('data', p.ini).lte('data', p.fim).order('data'),
  ])
  return {
    perfis: (perfisR.data || []) as Perfil[],
    atividades, compromissos, supervisoes,
    caixa: (caixaR.error ? [] : caixaR.data || []) as LancamentoCaixa[],
    caixaErro: !!caixaR.error,
    visitas: (visitasR.error ? [] : visitasR.data || []) as VisitaEquipe[],
    visitasErro: !!visitasR.error,
  }
}

function resumoDe(d: Dados, uid: string, p: Periodo) {
  const atividades = d.atividades.filter(a => a.user_id === uid)
  const compromissos = d.compromissos.filter(c => doUsuario(c, uid))
  const supervisoes = d.supervisoes.filter(s => s.supervisor_id === uid)
  const caixaDele = d.caixa.filter(c => c.user_id === uid)
  const visitas = d.visitas.filter(v => v.user_id === uid)
  const pagas = visitas.filter(v => ehPaga(v))
  return {
    atividades, compromissos, supervisoes, caixaDele, visitas,
    visitasPendentes: pagas.filter(v => v.status === 'pendente').length,
    valorVisitas: pagas.filter(v => v.status !== 'recusada').reduce((t, v) => t + (Number(v.valor) || 0), 0),
    // Horas feitas: só o que já aconteceu e tem entrada e saída (recusada não conta)
    minutosVisitas: visitas.filter(v => v.status !== 'recusada' && v.data <= hojeISO()).reduce((t, v) => t + (minutosDaVisita(v.entrada, v.saida) || 0), 0),
    caixaPeriodo: caixaDele.filter(c => c.data >= p.ini && c.data <= p.fim),
    feitas: atividades.filter(a => a.done === true).length,
    supReal: supervisoes.filter(s => (s.status || 'realizada') === 'realizada').length,
    movPeriodo: saldoDoCaixa(caixaDele, p.fim, p.ini),
    saldoFim: saldoDoCaixa(caixaDele, p.fim),
    saldoAgora: saldoDoCaixa(caixaDele),
  }
}

// ── Página ────────────────────────────────────────────────────────────────
export default function EquipePage() {
  const { profile, isContabilidade } = useAuth()
  // Cada um vê só o seu — nem o chefe abre o dos outros. Só a contabilidade vê todos (pedido de 02/10).
  const chefia = isContabilidade
  const [params, setParams] = useSearchParams()
  const tipo: TipoPeriodo = params.get('periodo') === 'mes' ? 'mes' : 'semana'
  const periodo = periodoDe(tipo, /^\d{4}-\d{2}(-\d{2})?$/.test(params.get('ref') || '') ? (params.get('ref')!.length === 7 ? params.get('ref') + '-01' : params.get('ref')!) : hojeISO())
  const pessoa = chefia ? (params.get('pessoa') || '') : (profile?.id || '')
  const ir = (mudar: Record<string, string | null>) => {
    const q = new URLSearchParams(params)
    for (const [k, v] of Object.entries(mudar)) { if (v) q.set(k, v); else q.delete(k) }
    setParams(q)
  }

  // Período do relatório e das listas (vai na barra logo abaixo do título)
  const controles = (
    <div className="flex items-center gap-2 flex-wrap max-md:[&_.segmented>button]:h-10">
      <Segmentos<TipoPeriodo> rotulo="Período do relatório e das listas" valor={tipo}
        opcoes={[{ valor: 'semana', rotulo: 'Semana' }, { valor: 'mes', rotulo: 'Mês' }]}
        onChange={k => ir({ periodo: k === 'mes' ? 'mes' : null, ref: periodo.ini })} />
      <div className="inline-flex items-center rounded-lg border border-line bg-white">
        <button className="btn-icon max-md:w-11 max-md:h-11" aria-label="Período anterior" onClick={() => ir({ ref: andarPeriodo(periodo, -1).ini })}><ChevronLeft size={16} strokeWidth={1.75} /></button>
        <span className="px-1 text-sm font-medium text-ink-900 text-center tnum sm:min-w-[13rem]">
          <span className="sm:hidden">{maiuscula(periodo.curto)}</span>
          <span className="hidden sm:inline">{maiuscula(periodo.rotulo)}</span>
        </span>
        <button className="btn-icon max-md:w-11 max-md:h-11" aria-label="Próximo período" onClick={() => ir({ ref: andarPeriodo(periodo, 1).ini })}><ChevronRight size={16} strokeWidth={1.75} /></button>
      </div>
    </div>
  )

  // O título fica com cada tela (a da pessoa mostra o nome dela quando a contabilidade abre)
  return (
    <div className="space-y-5">
      {chefia && !pessoa
        ? <ListaEquipe periodo={periodo} controles={controles} abrir={id => ir({ pessoa: id })} />
        : pessoa
          ? <PerfilEquipe uid={pessoa} periodo={periodo} controles={controles} proprio={pessoa === profile?.id} chefia={chefia} voltar={chefia ? () => ir({ pessoa: null }) : undefined} />
          : <><PageHeader title="Meu trabalho" /><div className="toolbar">{controles}</div><SkeletonRows count={4} /></>}
    </div>
  )
}

// ── Lista (chefia) ────────────────────────────────────────────────────────
function ListaEquipe({ periodo, controles, abrir }: { periodo: Periodo; controles: React.ReactNode; abrir: (id: string) => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['equipe', periodo.ini, periodo.fim], queryFn: () => carregar(periodo) })
  const membros = useMemo(() => (data?.perfis || []).filter(p => p.role !== 'contabilidade'), [data])
  // Zero fica apagado na tabela: a coluna continua, o olho vai para o que tem
  const fraco = (n: number) => (n === 0 ? 'text-ink-400' : undefined)
  return (
    <>
      <PageHeader title="Equipe" />
      <div className="toolbar">{controles}</div>
      {error ? <div className="notice notice-late">Não carregou: {(error as Error).message}</div>
        : isLoading || !data ? <SkeletonRows count={5} />
        : membros.length === 0 ? <div className="card empty-state"><p className="empty-title">Ninguém na equipe ainda.</p></div>
        : (
          <div className="card overflow-hidden">
            <table className="rtable">
              <thead>
                <tr>
                  <th>Pessoa</th>
                  <th className="num">Atividades</th>
                  <th className="num">Reuniões</th>
                  <th className="num">Supervisões</th>
                  <th className="num">Visitas</th>
                  <th className="num">Compras</th>
                </tr>
              </thead>
              <tbody>
                {membros.map(m => {
                  const r = resumoDe(data, m.id, periodo)
                  return (
                    <tr key={m.id} className="cursor-pointer" onClick={() => abrir(m.id)}>
                      <td data-label="">
                        <button onClick={e => { e.stopPropagation(); abrir(m.id) }} className="flex items-center gap-3 min-w-0 text-left">
                          <span className="w-9 h-9 rounded-full bg-ink-100 text-ink-700 flex items-center justify-center text-xs font-semibold shrink-0">{iniciais(m.full_name)}</span>
                          <span className="min-w-0">
                            <span className="block font-semibold text-ink-900 truncate">{m.full_name}</span>
                            <span className="block text-xs font-normal text-ink-500">{ROTULO_PAPEL[m.role] || m.role}</span>
                            {r.visitasPendentes > 0 && <Pill tom="attention" className="mt-1 text-xs">{r.visitasPendentes} visita{r.visitasPendentes > 1 ? 's' : ''} para aprovar</Pill>}
                          </span>
                        </button>
                      </td>
                      <td data-label="Atividades" className={`num ${fraco(r.atividades.length) || ''}`}>{r.feitas}/{r.atividades.length}</td>
                      <td data-label="Reuniões" className={`num ${fraco(r.compromissos.length) || ''}`}>{r.compromissos.length}</td>
                      <td data-label="Supervisões" className={`num ${fraco(r.supReal) || ''}`}>{r.supReal}</td>
                      <td data-label="Visitas" className={`num ${fraco(r.visitas.length) || ''}`}>{r.visitas.length}</td>
                      <td data-label="Compras" className="num">
                        {r.movPeriodo.gasto > 0 ? <Stamp>{formatCurrency(r.movPeriodo.gasto)}</Stamp> : <span className="text-ink-400">{formatCurrency(0)}</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
    </>
  )
}

// ── Perfil de uma pessoa ──────────────────────────────────────────────────
// 23/12/2026 (pedido do Gabriel: "mais slim"): a aba "Supervisões da agenda" saiu.
// Supervisão é uma coisa só para quem usa: as da agenda aparecem junto das visitas.
type Aba = 'calendario' | 'visitas' | 'atividades' | 'reunioes' | 'compras'
const ABAS: { k: Aba; t: string }[] = [
  { k: 'calendario', t: 'Calendário' },
  { k: 'visitas', t: 'Visitas e supervisões' },
  { k: 'atividades', t: 'Atividades' },
  { k: 'reunioes', t: 'Reuniões' },
  { k: 'compras', t: 'Compras' },
]

// Check-in da supervisão da agenda — igual ao da aba Supervisão (07/12/2026).
// Serve ao calendário e à lista de visitas e supervisões.
function useCheckIn(uid: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('supervision_visits')
        .update({ status: 'realizada', checked_in_at: new Date().toISOString(), checked_in_by: uid, motivo_nao_realizada: null }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Check-in feito')
      qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['supervisoes'] }); qc.invalidateQueries({ queryKey: ['avisos-sino'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
}

function PerfilEquipe({ uid, periodo, controles, proprio, voltar, chefia }: { uid: string; periodo: Periodo; controles: React.ReactNode; proprio: boolean; voltar?: () => void; chefia: boolean }) {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { data, isLoading, error } = useQuery({ queryKey: ['equipe', periodo.ini, periodo.fim, uid], queryFn: () => carregar(periodo, uid) })
  const { data: clientes = [] } = useQuery({
    queryKey: ['clientes-lista-simples'],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('id, name').order('name')
      if (error) throw error
      return (data || []) as { id: string; name: string }[]
    },
    staleTime: 5 * 60_000,
  })
  const nomeCliente = (id?: string | null) => (id && clientes.find(c => c.id === id)?.name) || ''
  const [lancando, setLancando] = useState(false)
  const [registrandoVisita, setRegistrandoVisita] = useState<InicialVisita | null>(null)
  const [recusando, setRecusando] = useState<{ id: string; motivo: string } | null>(null)
  const [comFotos, setComFotos] = useState(true)
  const [gerando, setGerando] = useState(false)
  // Uma área por vez (repaginação 12/2026): o calendário abre primeiro; o resto fica nas abas
  const [aba, setAba] = useState<Aba>('calendario')

  // Cadastro de colaborador para o pagamento sair com nome, PIX e banco (só a chefia liga)
  const { data: colaboradores = [] } = useQuery({
    queryKey: ['colaboradores-lista-simples'],
    enabled: chefia,
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, full_name, status').order('full_name')
      if (error) throw error
      return (data || []) as { id: string; full_name: string; status?: string }[]
    },
    staleTime: 5 * 60_000,
  })
  const ligarCadastro = useMutation({
    mutationFn: async (employeeId: string) => {
      const { error } = await supabase.from('user_profiles').update({ employee_id: employeeId || null }).eq('id', uid)
      if (error) throw new Error(/employee_id/.test(error.message) ? 'Falta rodar a migração 076 no Supabase.' : error.message)
    },
    onSuccess: () => { toast.success('Cadastro ligado'); qc.invalidateQueries({ queryKey: ['equipe'] }) },
    onError: (e: Error) => toast.error(e.message),
  })
  const decidirVisita = useMutation({
    mutationFn: async ({ id, aprovar, motivo }: { id: string; aprovar: boolean; motivo?: string }) => {
      const { error } = aprovar
        ? await supabase.rpc('aprovar_visita_equipe', { p_id: id })
        : await supabase.rpc('recusar_visita_equipe', { p_id: id, p_motivo: motivo || null })
      if (error) throw error
    },
    onSuccess: (_d, v) => {
      toast.success(v.aprovar ? 'Visita aprovada — já está em Pagamentos' : 'Visita recusada')
      setRecusando(null)
      qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['payments'] }); qc.invalidateQueries({ queryKey: ['avisos-sino'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const apagarVisita = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('equipe_visitas').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Apagado'); qc.invalidateQueries({ queryKey: ['equipe'] }) },
    onError: (e: Error) => toast.error(e.message),
  })
  const pedirApagar = async (v: VisitaEquipe) => {
    if (await confirmar({ titulo: `Apagar esta ${ROTULO_TIPO_VISITA[tipoDaVisita(v)].toLowerCase()}?`, texto: `${formatDate(v.data)} · ${v.client?.name || nomeCliente(v.client_id) || 'Cliente'}`, confirmar: 'Apagar', perigo: true }))
      apagarVisita.mutate(v.id)
  }

  // Atividade: marcar feita / não feita aqui mesmo (tocar de novo desmarca)
  const marcarAtividade = useMutation({
    mutationFn: async ({ id, v }: { id: string; v: boolean | null }) => {
      const { error } = await supabase.from('activity_logs').update({ done: v }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['activity-logs-day'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const checkIn = useCheckIn(uid)

  const apagar = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('equipe_caixa').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => { toast.success('Lançamento apagado'); qc.invalidateQueries({ queryKey: ['equipe'] }) },
    onError: (e: Error) => toast.error(e.message),
  })

  const voltarBtn = voltar
    ? <button onClick={voltar} className="btn-ghost btn-sm -ml-2.5 max-md:h-10"><ChevronLeft size={16} strokeWidth={1.75} />Equipe</button>
    : undefined
  if (error) return <><PageHeader title={proprio ? 'Meu trabalho' : 'Equipe'} voltar={voltarBtn} /><div className="notice notice-late">Não carregou: {(error as Error).message}</div></>
  if (isLoading || !data) return <><PageHeader title={proprio ? 'Meu trabalho' : 'Equipe'} voltar={voltarBtn} /><div className="toolbar">{controles}</div><SkeletonRows count={4} /></>

  const perfil = data.perfis.find(p => p.id === uid)
  const nome = perfil?.full_name || 'Pessoa'
  const papel = ROTULO_PAPEL[perfil?.role || ''] || 'Equipe'
  const r = resumoDe(data, uid, periodo)
  const atividadesPorDia = new Map<string, Atividade[]>()
  for (const a of [...r.atividades].sort((x, z) => x.activity_date.localeCompare(z.activity_date))) atividadesPorDia.set(a.activity_date, [...(atividadesPorDia.get(a.activity_date) || []), a])
  const podeRegistrar = proprio && !data.visitasErro

  const baixar = async () => {
    setGerando(true)
    try {
      // Fotos dos comprovantes das compras do período (PDF de comprovante fica só no sistema)
      const comprovantes: { titulo: string; dataUrl: string; w: number; h: number }[] = []
      let semFoto = 0
      if (comFotos) {
        for (const c of r.caixaPeriodo.filter(x => x.comprovante)) {
          const url = await getSignedUrl(c.comprovante!, 'arquivos')
          const img = url ? await miniaturaJpeg(url) : null
          if (img) comprovantes.push({ titulo: `${formatDate(c.data)} · ${c.descricao} · ${formatCurrency(Number(c.valor) || 0)}`, ...img })
          else semFoto++
        }
      }
      const { gerarRelatorioEquipe } = await import('../../lib/relatorioEquipePdf')
      const blob = await gerarRelatorioEquipe({
        nome, papel, periodo,
        atividades: r.atividades.map(a => ({ data: a.activity_date, nome: a.activity_name, notas: a.notes, feito: a.done })),
        compromissos: r.compromissos.map(c => ({ inicio: c.scheduled_at, categoria: c.category || 'Compromisso', titulo: c.title, cliente: c.client?.name, situacao: c.status || 'Agendada', notas: c.notes })),
        supervisoes: r.supervisoes.map(s => ({
          data: s.visit_date, cliente: s.client?.name || 'Cliente', unidade: s.unit_name, situacao: situacaoSup(s),
          detalhe: [s.checked_in_at ? `check-in às ${horaReal(s.checked_in_at)}` : null, s.motivo_nao_realizada ? `motivo: ${s.motivo_nao_realizada}` : null, s.observations].filter(Boolean).join(' · ') || null,
        })),
        visitas: r.visitas.map(v => ({
          data: v.data, tipo: ROTULO_TIPO_VISITA[tipoDaVisita(v)], cliente: v.client?.name || nomeCliente(v.client_id) || 'Cliente', unidade: v.unidade,
          horario: v.entrada && v.saida ? `${v.entrada.slice(0, 5)}–${v.saida.slice(0, 5)}` : null, minutos: minutosDaVisita(v.entrada, v.saida),
          paga: ehPaga(v), valor: Number(v.valor) || 0, situacao: ROTULO_SITUACAO_VISITA[situacao(v)],
          temRelatorio: !!v.relatorio, obs: [v.observacoes, v.motivo_recusa ? `recusada: ${v.motivo_recusa}` : null].filter(Boolean).join(' · ') || null,
        })),
        caixa: r.caixaPeriodo.map(c => ({ data: c.data, tipo: c.tipo, descricao: c.descricao, cliente: nomeCliente(c.client_id), valor: Number(c.valor) || 0, temComprovante: !!c.comprovante })),
        saldoPeriodo: r.movPeriodo, saldoFinal: r.saldoFim,
        comprovantes, comprovantesSemFoto: semFoto,
        geradoPor: profile?.full_name,
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url
      a.download = `relatorio_${nome.split(' ')[0].toLowerCase()}_${periodo.tipo === 'mes' ? periodo.ini.slice(0, 7) : periodo.ini}.pdf`
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) {
      toast.error('Não consegui gerar o relatório: ' + (e as Error).message)
    } finally { setGerando(false) }
  }

  const naoFeitas = r.atividades.filter(a => a.done === false).length
  const saldo = r.saldoAgora.saldo
  const temCaixa = r.movPeriodo.gasto > 0 || Math.abs(saldo) > 0.004
  const temFatos = r.atividades.length > 0 || r.compromissos.length > 0 || r.visitas.length > 0 || r.supervisoes.length > 0 || temCaixa
  // Visitas registradas e supervisões da agenda numa lista só, por data
  const linhasVS: { data: string; v?: VisitaEquipe; s?: Supervisao }[] = [
    ...r.visitas.map(v => ({ data: v.data, v })),
    ...r.supervisoes.map(s => ({ data: s.visit_date, s })),
  ].sort((x, z) => x.data.localeCompare(z.data))
  // Coluna Valor só quando existe visita paga; a opção das fotos só quando há comprovante no período
  const temPaga = r.visitas.some(v => ehPaga(v))
  const temComprovante = r.caixaPeriodo.some(c => c.comprovante)
  const hoje = hojeISO()

  return (
    <div className="space-y-5">
      <PageHeader
        voltar={voltarBtn}
        title={proprio ? 'Meu trabalho' : nome}
        subtitle={proprio ? undefined : papel}
        actions={<>
          {podeRegistrar && <button className="btn-secondary" onClick={() => setRegistrandoVisita({})}><Plus size={16} strokeWidth={1.75} />Registrar</button>}
          {temComprovante && (
            <label className="inline-flex items-center gap-2 h-9 max-md:h-11 px-1 text-[13px] text-ink-600 cursor-pointer select-none">
              <input type="checkbox" className="w-4 h-4 accent-primary-700" checked={comFotos} onChange={e => setComFotos(e.target.checked)} />
              fotos dos comprovantes
            </label>
          )}
          <button className="btn-primary" disabled={gerando} onClick={baixar}><FileDown size={16} strokeWidth={1.75} />{gerando ? 'Gerando…' : 'Baixar relatório'}</button>
        </>}
      />
      <div className="toolbar">{controles}</div>

      {/* Resumo do período: só o que tem número; tocar abre a aba */}
      {temFatos && (
        <Fatos>
          {r.atividades.length > 0 && (
            <Fato rotulo="Atividades" valor={`${r.feitas} de ${r.atividades.length}`} dica="feitas" onClick={() => setAba('atividades')} />
          )}
          {r.compromissos.length > 0 && (
            <Fato rotulo="Reuniões" valor={r.compromissos.length} dica="no período" onClick={() => setAba('reunioes')} />
          )}
          {linhasVS.length > 0 && (
            <Fato rotulo="Visitas e supervisões" valor={linhasVS.length} tom={r.visitasPendentes ? 'attention' : undefined}
              dica={[r.minutosVisitas ? `${horasTexto(r.minutosVisitas)} registradas` : null, r.visitasPendentes ? `${r.visitasPendentes} aguardando aprovação` : null].filter(Boolean).join(' · ') || 'no período'}
              onClick={() => setAba('visitas')} />
          )}
          {temCaixa && (
            <Fato rotulo="Compras" valor={formatCurrency(r.movPeriodo.gasto)}
              dica={<span className={saldo < -0.004 ? 'font-medium text-amber-700' : undefined}>{textoDoSaldo(saldo, formatCurrency)}</span>}
              onClick={() => setAba('compras')} />
          )}
        </Fatos>
      )}

      <div className="tabbar" role="tablist" aria-label="Seções">
        {ABAS.map(a => (
          <button key={a.k} type="button" role="tab" aria-selected={aba === a.k} onClick={() => setAba(a.k)}
            className={`tab ${aba === a.k ? 'tab-on' : ''}`}>{a.t}</button>
        ))}
      </div>

      {/* Calendário grande do mês: tudo da pessoa */}
      {aba === 'calendario' && (
        <MeuCalendario uid={uid} periodo={periodo} nomeCliente={nomeCliente}
          registrar={podeRegistrar ? ini => setRegistrandoVisita(ini) : undefined}
          apagar={proprio ? pedirApagar : undefined} marcar={proprio ? (id, v) => marcarAtividade.mutate({ id, v }) : undefined} />
      )}

      {/* Visitas e supervisões registradas — não pagas (099) e pagas (076) */}
      {aba === 'visitas' && (
        <div className="card overflow-hidden">
          {((chefia && !data.visitasErro) || r.valorVisitas > 0) && (
            <div className="card-head">
              <p className="text-[13px] text-ink-500">{r.valorVisitas > 0 ? <>Pagas <Stamp>{formatCurrency(r.valorVisitas)}</Stamp></> : null}</p>
              {chefia && !data.visitasErro && (
                <select className="input w-auto min-h-0 h-9 py-0 text-[13px]" title="Cadastro de colaborador para o pagamento das visitas pagas (nome, PIX e banco)"
                  value={perfil?.employee_id || ''} onChange={e => ligarCadastro.mutate(e.target.value)} disabled={ligarCadastro.isPending}>
                  <option value="">Recebe como: (sem cadastro ligado)</option>
                  {colaboradores.filter(c => c.status === 'Ativo' || c.id === perfil?.employee_id).map(c => <option key={c.id} value={c.id}>Recebe como: {c.full_name}</option>)}
                </select>
              )}
            </div>
          )}
          {data.visitasErro && <div className="p-4 md:p-5"><p className="notice">Para registrar visita, rode a migração 076 no Supabase.</p></div>}
          {linhasVS.length === 0 ? (data.visitasErro ? null : <Vazio texto={proprio ? 'Nada registrado neste período. Toque em Registrar ou num dia do calendário.' : 'Nada registrado neste período.'} />)
            : (
              <table className="rtable">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Tipo</th>
                    <th>Cliente</th>
                    <th>Horário</th>
                    <th>Situação</th>
                    {temPaga && <th className="num">Valor</th>}
                    <th><span className="sr-only">Ações</span></th>
                  </tr>
                </thead>
                <tbody>
                  {linhasVS.map(({ v, s }) => {
                    if (s) {
                      const detalhe = [s.motivo_nao_realizada ? `motivo: ${s.motivo_nao_realizada}` : null, s.observations].filter(Boolean).join(' · ')
                      return (
                        <tr key={'s' + s.id}>
                          <td data-label="Data"><span className="tnum font-medium">{formatDate(s.visit_date).slice(0, 5)}</span></td>
                          <td data-label="Tipo">Supervisão</td>
                          <td data-label="Cliente">
                            <div className="min-w-0">
                              <p>{s.client?.name || 'Cliente'}{s.unit_name ? ` · ${s.unit_name}` : ''}</p>
                              {detalhe && <p className="text-[13px] text-ink-500">{detalhe}</p>}
                            </div>
                          </td>
                          <td data-label="Horário" className="whitespace-nowrap">{s.checked_in_at ? `check-in às ${horaReal(s.checked_in_at)}` : <span className="text-ink-400">—</span>}</td>
                          <td data-label="Situação"><Pill tom={tomSup(s)}>{situacaoSup(s)}</Pill></td>
                          {temPaga && <td data-label="Valor" className="num"><span className="text-[13px] text-ink-500">não paga</span></td>}
                          <td data-label="" className="actions max-md:!justify-end">
                            {proprio && s.status === 'agendada' && s.visit_date <= hoje && (
                              <button className="btn-secondary btn-sm" disabled={checkIn.isPending} onClick={() => checkIn.mutate(s.id)}><Check size={14} strokeWidth={2} />Check-in</button>
                            )}
                          </td>
                        </tr>
                      )
                    }
                    if (!v) return null
                    const sit = situacao(v), tp = tipoDaVisita(v), paga = ehPaga(v)
                    const podeDecidir = chefia && paga && v.status === 'pendente' && sit !== 'programada'
                    return (
                      <tr key={v.id} className={sit === 'recusada' ? 'row-muted' : undefined}>
                        <td data-label="Data"><span className="tnum font-medium">{formatDate(v.data).slice(0, 5)}</span></td>
                        <td data-label="Tipo">{ROTULO_TIPO_VISITA[tp]}</td>
                        <td data-label="Cliente">
                          <div className="min-w-0">
                            <p>{v.client?.name || nomeCliente(v.client_id) || 'Cliente'}{v.unidade ? ` · ${v.unidade}` : ''}</p>
                            {v.observacoes && <p className="text-[13px] text-ink-500">{v.observacoes}</p>}
                            {v.motivo_recusa && <p className="text-[13px] text-ink-600">Recusada: {v.motivo_recusa}</p>}
                            {v.relatorio && (
                              <SignedLink value={v.relatorio} bucket="arquivos" className="inline-flex items-center gap-1 py-1 max-md:py-2 text-[13px] text-ink-600 underline decoration-line-strong underline-offset-2 hover:text-ink-900">
                                <FileText size={14} strokeWidth={1.75} className="text-ink-400" />relatório
                              </SignedLink>
                            )}
                          </div>
                        </td>
                        <td data-label="Horário" className="whitespace-nowrap">{horarioDaVisita(v) || <span className="text-ink-400">—</span>}</td>
                        <td data-label="Situação"><Pill tom={TOM_SITUACAO[sit]}>{ROTULO_SITUACAO_VISITA[sit]}</Pill></td>
                        {temPaga && <td data-label="Valor" className="num">{paga ? <Stamp>{formatCurrency(Number(v.valor) || 0)}</Stamp> : <span className="text-[13px] text-ink-500">não paga</span>}</td>}
                        <td data-label="" className="actions max-md:!justify-end">
                          <div className="inline-flex items-center justify-end gap-1 flex-wrap md:flex-nowrap">
                            {podeDecidir && (
                              <>
                                <button className="btn-primary btn-sm" disabled={decidirVisita.isPending}
                                  onClick={async () => { if (await confirmar({ titulo: `Aprovar a visita de ${formatCurrency(Number(v.valor) || 0)}?`, texto: 'Ela vira um lançamento em Pagamentos (dia 20 para visita até o dia 15; dia 8 do mês seguinte depois disso).', confirmar: 'Aprovar' })) decidirVisita.mutate({ id: v.id, aprovar: true }) }}>Aprovar</button>
                                <button className="btn-secondary btn-sm" disabled={decidirVisita.isPending} onClick={() => setRecusando({ id: v.id, motivo: '' })}>Recusar</button>
                              </>
                            )}
                            {proprio && editavel(v) && (
                              <button className={ICONE} aria-label="Editar" title="Editar" onClick={() => setRegistrandoVisita(paraEditar(v))}><Pencil size={16} strokeWidth={1.75} /></button>
                            )}
                            {proprio && (
                              <button className={ICONE} aria-label="Repetir" title="Registrar de novo em outro dia com os mesmos dados" onClick={() => setRegistrandoVisita(paraRepetir(v))}><Repeat size={16} strokeWidth={1.75} /></button>
                            )}
                            {proprio && editavel(v) && (
                              <button className={`${ICONE} hover:!text-red-700`} aria-label="Apagar" title="Apagar" disabled={apagarVisita.isPending} onClick={() => pedirApagar(v)}><Trash2 size={16} strokeWidth={1.75} /></button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
        </div>
      )}

      {/* Atividades por dia */}
      {aba === 'atividades' && (
        <div className="card overflow-hidden">
          {(naoFeitas > 0 || proprio) && (
            <div className="card-head">
              <p className="text-[13px] text-ink-500">{naoFeitas > 0 ? `${naoFeitas} não feita(s)` : ''}</p>
              {proprio && <button className="btn-secondary btn-sm" onClick={() => setRegistrandoVisita({ qual: 'atividade' })}><Plus size={14} strokeWidth={1.75} />Atividade</button>}
            </div>
          )}
          {r.atividades.length === 0 ? <Vazio texto="Nenhuma atividade no período." /> : (
            <div className="divide-y divide-line-soft">
              {[...atividadesPorDia].map(([dia, lista]) => (
                <div key={dia} className="px-4 md:px-5 py-3">
                  <p className="lbl mb-1">{diaLongo(dia)}</p>
                  {lista.map(a => <LinhaAtividade key={a.id} a={a} marcar={proprio ? v => marcarAtividade.mutate({ id: a.id, v }) : undefined} />)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reuniões e compromissos */}
      {aba === 'reunioes' && (
        <div className="card overflow-hidden">
          {proprio && (
            <div className="card-head">
              <span />
              <button className="btn-secondary btn-sm" onClick={() => setRegistrandoVisita({ qual: 'reuniao' })}><Plus size={14} strokeWidth={1.75} />Reunião</button>
            </div>
          )}
          {r.compromissos.length === 0 ? <Vazio texto="Nenhuma reunião ou compromisso no período." /> : (
            <table className="rtable">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Hora</th>
                  <th>Tipo</th>
                  <th>Assunto</th>
                  <th>Cliente</th>
                  <th>Situação</th>
                  {proprio && <th><span className="sr-only">Ações</span></th>}
                </tr>
              </thead>
              <tbody>
                {[...r.compromissos].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)).map(c => (
                  <tr key={c.id}>
                    <td data-label="Data"><span className="tnum font-medium">{formatDate(c.scheduled_at.slice(0, 10))}</span></td>
                    <td data-label="Hora" className="tnum">{hora(c.scheduled_at)}</td>
                    <td data-label="Tipo">{c.category || 'Compromisso'}</td>
                    <td data-label="Assunto">{c.title}</td>
                    <td data-label="Cliente">{c.client?.name || <span className="text-ink-400">—</span>}</td>
                    <td data-label="Situação"><Pill tom={tomCompromisso(c.status)}>{c.status || 'Agendada'}</Pill></td>
                    {proprio && (
                      <td data-label="" className="actions max-md:!justify-end">
                        <button className={ICONE} aria-label="Editar" title="Editar" onClick={() => navigate(`/agenda/${c.id}/editar`)}><Pencil size={16} strokeWidth={1.75} /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Caixa de compras */}
      {aba === 'compras' && (
        <div className="card overflow-hidden">
          {proprio && !data.caixaErro && (
            <div className="card-head">
              <span />
              <button className="btn-primary btn-sm" onClick={() => setLancando(true)}><Plus size={14} strokeWidth={2} />Lançar</button>
            </div>
          )}
          {data.caixaErro ? <div className="p-4 md:p-5"><p className="notice">Para usar o caixa, rode a migração 075 no Supabase.</p></div>
            : r.caixaPeriodo.length === 0 ? <Vazio texto={proprio ? 'Nada lançado neste período. Recebeu dinheiro para compras ou comprou algo? Toque em Lançar.' : 'Nada lançado neste período.'} />
            : (
              <>
                <table className="rtable">
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Tipo</th>
                      <th>Descrição</th>
                      <th>Cliente</th>
                      <th>Nota</th>
                      <th className="num">Valor</th>
                      {proprio && <th><span className="sr-only">Ações</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {r.caixaPeriodo.map(c => (
                      <tr key={c.id}>
                        <td data-label="Data"><span className="tnum font-medium">{formatDate(c.data).slice(0, 5)}</span></td>
                        <td data-label="Tipo">{ROTULO_TIPO_CAIXA[c.tipo]}</td>
                        <td data-label="Descrição">{c.descricao}</td>
                        <td data-label="Cliente">{c.client_id ? nomeCliente(c.client_id) : <span className="text-ink-400">—</span>}</td>
                        <td data-label="Nota">
                          {c.comprovante
                            ? <SignedLink value={c.comprovante} bucket="arquivos" className="inline-flex items-center gap-1 py-1 max-md:py-2 text-[13px] text-ink-600 underline decoration-line-strong underline-offset-2 hover:text-ink-900"><FileText size={14} strokeWidth={1.75} className="text-ink-400" />nota</SignedLink>
                            : <span className="text-ink-400">—</span>}
                        </td>
                        <td data-label="Valor" className="num"><Stamp>{c.tipo === 'recebido' ? '+' : '−'} {formatCurrency(Number(c.valor) || 0)}</Stamp></td>
                        {proprio && (
                          <td data-label="" className="actions max-md:!justify-end">
                            <button className={`${ICONE} hover:!text-red-700`} aria-label="Apagar" title="Apagar" disabled={apagar.isPending}
                              onClick={async () => { if (await confirmar({ titulo: 'Apagar este lançamento?', texto: `${c.descricao} · ${formatCurrency(Number(c.valor) || 0)}`, confirmar: 'Apagar', perigo: true })) apagar.mutate(c.id) }}>
                              <Trash2 size={16} strokeWidth={1.75} />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="card-foot justify-start gap-x-6">
                  <span>Recebido <Stamp>{formatCurrency(r.movPeriodo.recebido)}</Stamp></span>
                  <span>Compras <Stamp>{formatCurrency(r.movPeriodo.gasto)}</Stamp></span>
                  {r.movPeriodo.devolvido > 0 && <span>Devolvido <Stamp>{formatCurrency(r.movPeriodo.devolvido)}</Stamp></span>}
                </div>
              </>
            )}
        </div>
      )}

      {lancando && <LancarCaixa uid={uid} clientes={clientes} fechar={() => setLancando(false)} />}
      {registrandoVisita && <Registrar uid={uid} clientes={clientes} inicial={registrandoVisita} fechar={() => setRegistrandoVisita(null)} />}
      {recusando && (
        <div className="modal-overlay" onClick={() => setRecusando(null)}>
          <div className="modal-box max-w-sm space-y-3" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-ink-900">Recusar visita</h3>
            <textarea className="input" rows={3} placeholder="Motivo (ela vê no relatório)" value={recusando.motivo}
              onChange={e => setRecusando(p => p ? { ...p, motivo: e.target.value } : p)} />
            <div className="flex gap-2">
              <button className="btn-secondary flex-1" onClick={() => setRecusando(null)}>Cancelar</button>
              <button className="btn-danger flex-1" disabled={decidirVisita.isPending} onClick={() => decidirVisita.mutate({ id: recusando.id, aprovar: false, motivo: recusando.motivo })}>Recusar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function LinhaAtividade({ a, marcar }: { a: Atividade; marcar?: (v: boolean | null) => void }) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <span className={`mt-px w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 ${a.done === true ? 'bg-primary-700' : a.done === false ? 'bg-red-600' : 'border border-ink-300 bg-white'}`}>
        {a.done === true && <Check size={11} className="text-white" strokeWidth={3} />}
        {a.done === false && <X size={11} className="text-white" strokeWidth={3} />}
      </span>
      <div className="flex-1 min-w-0">
        <p className={`text-sm ${a.done === false ? 'text-ink-500' : 'text-ink-800'}`}>{a.activity_name}</p>
        {a.notes && <p className="text-xs text-ink-500">{a.notes}</p>}
      </div>
      {marcar && (
        <div className="segmented shrink-0 max-md:[&>button]:h-10" role="group" aria-label="Situação da atividade">
          <button type="button" aria-pressed={a.done === true} title="Feita" onClick={() => marcar(a.done === true ? null : true)}
            className={a.done === true ? '!text-primary-700' : undefined}><Check size={14} strokeWidth={2} />Feita</button>
          <button type="button" aria-pressed={a.done === false} title="Não feita" onClick={() => marcar(a.done === false ? null : false)}
            className={a.done === false ? '!text-red-700' : undefined}><X size={14} strokeWidth={2} />Não</button>
        </div>
      )}
    </div>
  )
}

const Vazio = ({ texto }: { texto: string }) => <p className="px-4 md:px-5 py-8 text-center text-sm text-ink-500">{texto}</p>

// ── Lançar no caixa (a própria pessoa) ────────────────────────────────────
function LancarCaixa({ uid, clientes, fechar }: { uid: string; clientes: { id: string; name: string }[]; fechar: () => void }) {
  const qc = useQueryClient()
  const [tipo, setTipo] = useState<LancamentoCaixa['tipo']>('compra')
  const [valor, setValor] = useState('')
  const [data, setData] = useState(hojeISO())
  const [descricao, setDescricao] = useState('')
  const [cliente, setCliente] = useState('')
  const [arquivo, setArquivo] = useState<File | null>(null)

  const salvar = useMutation({
    mutationFn: async () => {
      const v = Number(valor.replace(/\./g, '').replace(',', '.'))
      if (!(v > 0)) throw new Error('Informe o valor')
      if (!descricao.trim()) throw new Error(tipo === 'compra' ? 'Diga o que foi comprado' : 'Escreva uma descrição')
      if (tipo === 'compra' && !arquivo) throw new Error('A compra precisa do comprovante (foto ou PDF da nota)')
      let comprovante: string | null = null
      if (arquivo) {
        // Foto diminuída antes de subir: economiza o espaço do plano gratuito
        const f = await comprimirImagem(arquivo)
        const ext = (f.name.split('.').pop() || 'jpg').toLowerCase()
        const caminho = `caixa/${uid}/${Date.now()}.${ext}`
        const { error: upErr } = await supabase.storage.from('arquivos').upload(caminho, f, { upsert: false, contentType: f.type || undefined })
        if (upErr) throw new Error('O comprovante não subiu: ' + upErr.message)
        comprovante = caminho
      }
      const { error } = await supabase.from('equipe_caixa').insert({
        user_id: uid, tipo, valor: Math.round(v * 100) / 100, data, descricao: descricao.trim(),
        client_id: cliente || null, comprovante,
      })
      if (error) throw new Error(/equipe_caixa/.test(error.message) ? 'Falta rodar a migração 075 no Supabase.' : error.message)
    },
    onSuccess: () => { toast.success('Lançado!'); qc.invalidateQueries({ queryKey: ['equipe'] }); fechar() },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="modal-overlay" onClick={fechar}>
      <div className="modal-box max-w-md space-y-4" onClick={e => e.stopPropagation()}>
        <h3 className="text-lg font-semibold text-ink-900">Lançar no caixa</h3>
        <div className={`${GRADE_ESCOLHA} grid-cols-3`} role="group" aria-label="Tipo de lançamento">
          {([['recebido', 'Recebi dinheiro'], ['compra', 'Fiz uma compra'], ['devolvido', 'Devolvi a sobra']] as const).map(([k, t]) => (
            <button key={k} type="button" aria-pressed={tipo === k} onClick={() => setTipo(k)} className={opcaoEscolha(tipo === k)}>{t}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Valor *</label>
            <input className="input tnum" inputMode="decimal" placeholder="0,00" value={valor} onChange={e => setValor(e.target.value)} />
          </div>
          <div>
            <label className="label">Data *</label>
            <input className="input" type="date" value={data} max={hojeISO()} onChange={e => setData(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="label">{tipo === 'compra' ? 'O que foi comprado *' : tipo === 'recebido' ? 'Para quê *' : 'Descrição *'}</label>
          <input className="input" value={descricao} onChange={e => setDescricao(e.target.value)}
            placeholder={tipo === 'compra' ? 'Ex.: Material de limpeza para o cliente' : tipo === 'recebido' ? 'Ex.: Compras do mês pedidas pela chefe' : 'Ex.: Sobra das compras de setembro'} />
        </div>
        {tipo === 'compra' && (
          <div>
            <label className="label">Cliente <span className="text-ink-400 font-normal">— opcional</span></label>
            <select className="input" value={cliente} onChange={e => setCliente(e.target.value)}>
              <option value="">Nenhum</option>
              {clientes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        <div>
          <label className="label">Comprovante {tipo === 'compra' ? '*' : <span className="text-ink-400 font-normal">— opcional</span>}</label>
          <input type="file" accept="image/*,application/pdf" className="input" onChange={e => setArquivo(e.target.files?.[0] || null)} />
          <p className="text-[11px] text-ink-400 mt-1">Foto da nota ou PDF. A foto é diminuída antes de subir.</p>
        </div>
        <div className="flex flex-col-reverse sm:flex-row gap-2">
          <button className="btn-secondary flex-1" onClick={fechar}>Cancelar</button>
          <button className="btn-primary flex-1" disabled={salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Lançar'}</button>
        </div>
      </div>
    </div>
  )
}

// ── Registrar visita (= vistoria) ou supervisão (a própria pessoa) ────────
// Como no portal: cliente, unidade, dia, entrada e saída, relatório. Não paga
// por padrão (099): não calcula nada, entra no relatório e no calendário.
function FormVisita({ uid, clientes, inicial, tipo, mudarTipo, fechar }: {
  uid: string; clientes: { id: string; name: string }[]; inicial: InicialVisita
  tipo: TipoVisitaEquipe; mudarTipo: (t: TipoVisitaEquipe) => void; fechar: () => void
}) {
  const qc = useQueryClient()
  const editando = !!inicial.id
  const [paga, setPaga] = useState(inicial.paga ?? false)
  const [cliente, setCliente] = useState(inicial.cliente || '')
  const [unidade, setUnidade] = useState(inicial.unidade || '')
  const [data, setData] = useState(inicial.data || hojeISO())
  const [entrada, setEntrada] = useState(inicial.entrada || '')
  const [saida, setSaida] = useState(inicial.saida || '')
  const [valor, setValor] = useState(inicial.valor || '')
  const [obs, setObs] = useState(inicial.obs || '')
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [guardarModelo, setGuardarModelo] = useState(false)
  // 23/12/2026: relatório, visita paga e modelo ficam recolhidos; quem já é paga abre direto
  const [mais, setMais] = useState(inicial.paga === true)

  // Unidades do cliente (como no portal); cliente sem unidade: escreve à mão
  const { data: unidades = [] } = useQuery({
    queryKey: ['unidades-do-cliente', cliente],
    enabled: !!cliente,
    queryFn: async () => {
      const { data, error } = await supabase.from('client_units').select('id, name').eq('client_id', cliente).order('name')
      if (error) throw error
      return (data || []) as { id: string; name: string }[]
    },
  })
  // Modelos (078): cliente, unidade, tipo e horário prontos para repetir
  const { data: modelos = [], error: modelosErro } = useQuery({
    queryKey: ['equipe-modelos', uid],
    queryFn: async () => {
      const { data, error } = await supabase.from('equipe_modelos_visita').select('*').eq('user_id', uid).order('criado_em')
      if (error) throw error
      return (data || []) as ModeloVisita[]
    },
    retry: false,
  })
  const nomeCli = (id?: string | null) => clientes.find(c => c.id === id)?.name || 'Cliente'
  const usarModelo = (m: ModeloVisita) => {
    setCliente(m.client_id || ''); setUnidade(m.unidade || ''); mudarTipo(tipoDaVisita(m)); setPaga(ehPaga(m)); if (ehPaga(m)) setMais(true)
    setValor(m.valor != null ? String(m.valor).replace('.', ',') : '')
    setEntrada((m.entrada || '').slice(0, 5)); setSaida((m.saida || '').slice(0, 5)); setObs(m.observacoes || '')
    setGuardarModelo(false)
  }
  const apagarModelo = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('equipe_modelos_visita').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['equipe-modelos', uid] }),
    onError: (e: Error) => toast.error(e.message),
  })
  const futura = data > hojeISO()
  const minutos = minutosDaVisita(entrada, saida)
  const nomeTipo = ROTULO_TIPO_VISITA[tipo]
  // Supervisão nova (não paga) vai para a agenda da aba Supervisão, sem horário:
  // lá (ou no Meu dia) se dá o check-in. Pedido de 07/12/2026 — antes ela
  // virava "visita" com entrada/saída e não aparecia na aba Supervisão.
  const naAgenda = tipo === 'supervisao' && !paga && !editando
  const [jaFeita, setJaFeita] = useState<boolean | null>(null)
  const feita = jaFeita ?? data < hojeISO()

  const salvarNaAgenda = async () => {
    if (unidades.length > 0 && !unidade) throw new Error('Escolha a unidade')
    const u = unidades.find(x => x.name === unidade)
    const agora = new Date().toISOString()
    const { error } = await supabase.from('supervision_visits').insert({
      client_id: cliente, ...(u ? { unit_id: u.id, unit_name: u.name } : {}), visit_date: data, supervisor_id: uid,
      observations: obs.trim() || null, created_by: uid,
      ...(feita && !futura ? { status: 'realizada', checked_in_at: agora, checked_in_by: uid } : { status: 'agendada' }),
    })
    if (error) {
      if (/unit_id|unit_name/i.test(error.message)) throw new Error('Falta rodar a migração 063 no Supabase (unidade na supervisão).')
      if (/status|checked_in|created_by|column/i.test(error.message)) throw new Error('Falta rodar a migração 059 no Supabase.')
      throw error
    }
  }

  const salvar = useMutation({
    mutationFn: async () => {
      if (!cliente) throw new Error('Escolha o cliente')
      if (naAgenda) {
        await salvarNaAgenda()
        if (guardarModelo && !modelosErro) {
          const { error: eM } = await supabase.from('equipe_modelos_visita').insert({
            user_id: uid, client_id: cliente, unidade: unidade.trim() || null, valor: null,
            entrada: null, saida: null, observacoes: obs.trim() || null, paga: false, tipo: 'supervisao',
          })
          if (eM) toast.error('O modelo não foi guardado: ' + eM.message)
          qc.invalidateQueries({ queryKey: ['equipe-modelos', uid] })
        }
        return
      }
      if (!!entrada !== !!saida) throw new Error('Informe a entrada e a saída, ou deixe as duas em branco')
      // Já aconteceu e não é paga: o registro é das horas, como no portal
      if (!paga && !futura && !entrada) throw new Error('Coloque o horário em que você entrou e saiu')
      let v: number | null = null
      if (paga) {
        v = Number(valor.replace(/\./g, '').replace(',', '.'))
        if (!(v > 0)) throw new Error('Informe o valor da visita paga')
        v = Math.round(v * 100) / 100
      }
      let relatorio: string | null = null
      if (arquivo) {
        // Foto diminuída antes de subir (continua legível). PDF vai igual.
        const f = await comprimirImagem(arquivo)
        const ext = (f.name.split('.').pop() || 'jpg').toLowerCase()
        const caminho = `visitas-equipe/${uid}/${Date.now()}.${ext}`
        const { error: upErr } = await supabase.storage.from('arquivos').upload(caminho, f, { upsert: false, contentType: f.type || undefined })
        if (upErr) throw new Error('O relatório não subiu: ' + upErr.message)
        relatorio = caminho
      }
      // Sem a migração 099 só existe a visita paga: os campos novos vão só quando precisam
      const novos = { ...(!paga || inicial.paga === false ? { paga } : {}), ...(tipo !== 'visita' || (inicial.tipo && inicial.tipo !== 'visita') ? { tipo } : {}) }
      const registro = {
        client_id: cliente, unidade: unidade.trim() || null, data, entrada: entrada || null, saida: saida || null,
        valor: v, observacoes: obs.trim() || null, status: paga ? 'pendente' : 'registrada', ...novos,
        ...(relatorio ? { relatorio } : {}),
      }
      const { error } = editando
        ? await supabase.from('equipe_visitas').update(registro).eq('id', inicial.id!)
        : await supabase.from('equipe_visitas').insert({ user_id: uid, ...registro })
      if (error) {
        if (/paga|tipo|registrada|status_ok|valor_ok|tipo_ok|null value in column "valor"/i.test(error.message))
          throw new Error('Falta rodar a migração 099 no Supabase (visita sem pagamento).')
        throw new Error(/equipe_visitas/.test(error.message) ? 'Falta rodar a migração 076 no Supabase.' : error.message)
      }
      if (guardarModelo && !modelosErro) {
        const { error: eM } = await supabase.from('equipe_modelos_visita').insert({
          user_id: uid, client_id: cliente, unidade: unidade.trim() || null, valor: v,
          entrada: entrada || null, saida: saida || null, observacoes: obs.trim() || null, ...novos,
        })
        if (eM) toast.error('O modelo não foi guardado: ' + eM.message)
        qc.invalidateQueries({ queryKey: ['equipe-modelos', uid] })
      }
    },
    onSuccess: () => {
      if (naAgenda) {
        toast.success(feita && !futura ? 'Supervisão registrada como realizada' : 'Supervisão agendada — no dia, dê o check-in aqui ou na aba Supervisão')
        qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['supervisoes'] }); qc.invalidateQueries({ queryKey: ['avisos-sino'] })
        fechar()
        return
      }
      toast.success(editando ? 'Alterado' : futura ? `${nomeTipo} programada` : paga ? 'Visita registrada — aguardando aprovação da contabilidade' : `${nomeTipo} registrada — já está no relatório e no calendário`)
      qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['avisos-sino'] }); qc.invalidateQueries({ queryKey: ['cal-equipe-visitas'] })
      fechar()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
        <div>
          <h3 className="text-lg font-semibold text-ink-900">{editando ? `Editar ${nomeTipo.toLowerCase()}` : futura ? `Programar ${nomeTipo.toLowerCase()}` : `Registrar ${nomeTipo.toLowerCase()}`}</h3>
          {(paga || naAgenda) && <p className="text-xs text-ink-500">{paga ? 'Paga: depois do dia, a contabilidade aprova e ela entra em Pagamentos.' : 'Entra na aba Supervisão. No dia, é só dar o check-in.'}</p>}
        </div>
        {modelos.length > 0 && !editando && (
          <div>
            <label className="label">Usar um modelo</label>
            <div className="flex flex-wrap gap-1.5">
              {modelos.map(m => (
                <span key={m.id} className="inline-flex items-center rounded-full border border-ink-200 bg-white text-xs">
                  <button type="button" className="pl-3 pr-1.5 py-1.5 max-sm:py-2.5 text-ink-800" onClick={() => usarModelo(m)}>
                    {ROTULO_TIPO_VISITA[tipoDaVisita(m)]} · {nomeCli(m.client_id)}{m.unidade ? ` · ${m.unidade}` : ''}{ehPaga(m) && m.valor ? ` · ${formatCurrency(Number(m.valor) || 0)}` : ''}{m.entrada && m.saida ? ` · ${m.entrada.slice(0, 5)}–${m.saida.slice(0, 5)}` : ''}
                  </button>
                  <button type="button" className="pr-2.5 pl-1.5 py-1.5 max-sm:py-2.5 text-ink-400 hover:text-red-700" aria-label="Apagar modelo"
                    onClick={async () => { if (await confirmar({ titulo: 'Apagar este modelo?', texto: 'O que já foi registrado continua.', confirmar: 'Apagar' })) apagarModelo.mutate(m.id) }}>
                    <X size={14} strokeWidth={1.75} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className="label">Cliente *</label>
          <select className="input" value={cliente} onChange={e => { setCliente(e.target.value); setUnidade('') }}>
            <option value="">Escolha…</option>
            {clientes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Unidade {naAgenda && unidades.length > 0 ? '*' : <span className="text-ink-400 font-normal">— opcional</span>}</label>
          {unidades.length > 0 ? (
            <select className="input" value={unidade} onChange={e => setUnidade(e.target.value)}>
              <option value="">{naAgenda ? 'Escolha…' : 'Nenhuma / todas'}</option>
              {unidades.map(u => <option key={u.id} value={u.name}>{u.name}</option>)}
              {unidade && !unidades.some(u => u.name === unidade) && <option value={unidade}>{unidade}</option>}
            </select>
          ) : <input className="input" value={unidade} onChange={e => setUnidade(e.target.value)} placeholder="Ex.: Unidade Centro" />}
        </div>
        {naAgenda ? (
          <>
            <div><label className="label">Dia *</label><input className="input" type="date" value={data} onChange={e => setData(e.target.value)} /></div>
            {!futura && (
              <label className="flex items-center gap-2 text-sm text-ink-800 -mt-1">
                <input type="checkbox" checked={feita} onChange={e => setJaFeita(e.target.checked)} />
                Já foi feita (dar o check-in agora)
              </label>
            )}
          </>
        ) : (<>
        <div className="grid grid-cols-3 gap-2">
          <div><label className="label">Dia *</label><input className="input" type="date" value={data} onChange={e => setData(e.target.value)} /></div>
          <div><label className="label">Entrada {!paga && !futura ? '*' : <span className="text-ink-400 font-normal">opc.</span>}</label><input className="input" type="time" value={entrada} onChange={e => setEntrada(e.target.value)} /></div>
          <div><label className="label">Saída {!paga && !futura ? '*' : <span className="text-ink-400 font-normal">opc.</span>}</label><input className="input" type="time" value={saida} onChange={e => setSaida(e.target.value)} /></div>
        </div>
        {minutos != null && <p className="text-xs text-ink-500 -mt-2">{horasTexto(minutos)} no cliente</p>}
        </>)}
        <div>
          <label className="label">Observações <span className="text-ink-400 font-normal">— opcional</span></label>
          <textarea className="input" rows={2} value={obs} onChange={e => setObs(e.target.value)} placeholder="O que foi feito, pendências do cliente…" />
        </div>
        {!mais && <button type="button" className="link-action text-[13px] self-start py-1.5 -my-1.5" onClick={() => setMais(true)}>Mais opções</button>}
        {mais && !naAgenda && (
          <div>
            <label className="label">Relatório <span className="text-ink-400 font-normal">— opcional, foto ou PDF{editando ? ' (só se for trocar)' : ''}</span></label>
            <input type="file" accept="image/*,application/pdf" className="input" onChange={e => setArquivo(e.target.files?.[0] || null)} />
          </div>
        )}
        {mais && <div className="rounded-xl border border-ink-200 p-3 space-y-2">
          <label className="flex items-center gap-2 text-sm text-ink-800">
            <input type="checkbox" checked={paga} onChange={e => setPaga(e.target.checked)} disabled={editando && inicial.paga === true} />
            Esta visita é paga
            <span className="text-xs text-ink-400">— vai para aprovação da contabilidade</span>
          </label>
          {paga && (
            <div>
              <label className="label">Valor da visita *</label>
              <input className="input tnum" inputMode="decimal" placeholder="0,00" value={valor} onChange={e => setValor(e.target.value)} />
            </div>
          )}
        </div>}
        {mais && !modelosErro && !editando && (
          <label className="flex items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" checked={guardarModelo} onChange={e => setGuardarModelo(e.target.checked)} />
            Guardar como modelo para registrar de novo
          </label>
        )}
        <div className="flex flex-col-reverse sm:flex-row gap-2">
          <button className="btn-secondary flex-1" onClick={fechar}>Cancelar</button>
          <button className="btn-primary flex-1" disabled={salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : editando ? 'Salvar' : naAgenda ? (feita && !futura ? 'Registrar' : 'Agendar') : futura ? 'Programar' : 'Registrar'}</button>
        </div>
    </>
  )
}

// ── Registrar: tudo num lugar só (pedido de 19/10/2026: "tem que facilitar,
// direto ao ponto") — visita/vistoria, supervisão, reunião/compromisso e atividade
type Qual = 'visita' | 'supervisao' | 'reuniao' | 'atividade'
const ROTULO_QUAL: Record<Qual, string> = { visita: 'Visita / vistoria', supervisao: 'Supervisão', reuniao: 'Reunião', atividade: 'Atividade' }

function Registrar({ uid, clientes, inicial, fechar }: { uid: string; clientes: { id: string; name: string }[]; inicial: InicialVisita; fechar: () => void }) {
  const editando = !!inicial.id
  const [qual, setQual] = useState<Qual>(inicial.qual || inicial.tipo || 'visita')
  // Editando uma visita, só dá para trocar entre visita e supervisão
  const opcoes: Qual[] = editando ? ['visita', 'supervisao'] : ['visita', 'supervisao', 'reuniao', 'atividade']
  return (
    <div className="modal-overlay" onClick={fechar}>
      <div className="modal-box max-w-md space-y-4 max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className={`${GRADE_ESCOLHA} ${opcoes.length === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2'}`} role="group" aria-label="O que registrar">
          {opcoes.map(k => (
            <button key={k} type="button" aria-pressed={qual === k} onClick={() => setQual(k)} className={opcaoEscolha(qual === k)}>{ROTULO_QUAL[k]}</button>
          ))}
        </div>
        {qual === 'reuniao' ? <FormReuniao uid={uid} clientes={clientes} dia={inicial.data} fechar={fechar} />
          : qual === 'atividade' ? <FormAtividade uid={uid} dia={inicial.data} fechar={fechar} />
          : <FormVisita uid={uid} clientes={clientes} inicial={inicial} tipo={qual} mudarTipo={setQual} fechar={fechar} />}
      </div>
    </div>
  )
}

// Reunião ou compromisso — o mesmo que a tela de Reuniões grava (interviews),
// com você já como participante
const TIPOS_REUNIAO = ['Reunião', 'Compromisso', 'Treinamento', 'Ligação', 'Outro'] as const
function FormReuniao({ uid, clientes, dia, fechar }: { uid: string; clientes: { id: string; name: string }[]; dia?: string; fechar: () => void }) {
  const qc = useQueryClient()
  const [categoria, setCategoria] = useState<typeof TIPOS_REUNIAO[number]>('Reunião')
  const [titulo, setTitulo] = useState('')
  const [data, setData] = useState(dia || hojeISO())
  const [horaIni, setHoraIni] = useState('')
  const [duracao, setDuracao] = useState('60')
  const [modalidade, setModalidade] = useState('Online')
  const [link, setLink] = useState('')
  const [cliente, setCliente] = useState('')
  const [outros, setOutros] = useState<string[]>([])
  const [notas, setNotas] = useState('')
  const jaFoi = data < hojeISO()
  const [situacao, setSituacao] = useState<'Agendada' | 'Realizada' | null>(null)
  const status = situacao || (jaFoi ? 'Realizada' : 'Agendada')
  const ehCompromisso = categoria === 'Compromisso'
  const { data: pessoas = [] } = useQuery({
    queryKey: ['user-profiles-nomes'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id, full_name').order('full_name')
      if (error) throw error
      return (data || []) as { id: string; full_name: string }[]
    },
    staleTime: 5 * 60_000,
  })

  const salvar = useMutation({
    mutationFn: async () => {
      if (!titulo.trim()) throw new Error(ehCompromisso ? 'Escreva o que é o compromisso' : 'Escreva o assunto')
      if (!data || !horaIni) throw new Error('Escolha o dia e a hora')
      // Hora de parede (sem fuso), como a tela de Reuniões grava
      const { error } = await supabase.from('interviews').insert({
        title: titulo.trim(), category: categoria, client_id: cliente || null,
        recruiter_id: uid, participant_ids: [uid, ...outros.filter(p => p !== uid)],
        scheduled_at: `${data}T${horaIni}`, duration_min: ehCompromisso ? 60 : Number(duracao),
        modality: ehCompromisso ? 'Presencial' : modalidade, link_or_address: ehCompromisso ? null : (link.trim() || null),
        notes: notas.trim() || null, status,
      })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success(`${categoria} ${status === 'Realizada' ? 'registrada' : 'agendada'} — já está no seu calendário`)
      qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['interviews'] })
      fechar()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <div>
        <h3 className="text-lg font-semibold text-ink-900">{ehCompromisso ? 'Compromisso' : 'Reunião'}</h3>
        <p className="text-xs text-ink-500">Entra no seu calendário, no relatório e na tela de Reuniões.</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {TIPOS_REUNIAO.map(c => (
          <button key={c} type="button" onClick={() => { setCategoria(c); if (c === 'Ligação') setModalidade('Telefone') }}
            aria-pressed={categoria === c}
            className={`px-3 h-9 max-sm:h-10 rounded-lg text-sm font-medium border transition-colors ${categoria === c ? 'border-primary-700 bg-primary-50 text-primary-800' : 'border-line text-ink-600 hover:border-line-strong'}`}>{c}</button>
        ))}
      </div>
      <div>
        <label className="label">{ehCompromisso ? 'O que é *' : 'Assunto *'}</label>
        <input className="input" value={titulo} onChange={e => setTitulo(e.target.value)} placeholder={ehCompromisso ? 'Ex.: Consulta médica, viagem para o cliente…' : 'Ex.: Alinhamento com o cliente, reunião de equipe…'} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label">Dia *</label><input className="input" type="date" value={data} onChange={e => setData(e.target.value)} /></div>
        <div><label className="label">Hora *</label><input className="input" type="time" value={horaIni} onChange={e => setHoraIni(e.target.value)} /></div>
      </div>
      {!ehCompromisso && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label">Duração</label>
              <select className="input" value={duracao} onChange={e => setDuracao(e.target.value)}>
                {['30', '45', '60', '90', '120'].map(m => <option key={m} value={m}>{Number(m) >= 60 ? `${Number(m) / 60}h`.replace('.5h', 'h30') : `${m} min`}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Como</label>
              <select className="input" value={modalidade} onChange={e => setModalidade(e.target.value)}>
                <option>Online</option><option>Presencial</option><option>Telefone</option>
              </select>
            </div>
          </div>
          <div>
            <label className="label">Link ou endereço <span className="text-ink-400 font-normal">— opcional</span></label>
            <input className="input" value={link} onChange={e => setLink(e.target.value)} placeholder="Link do Meet/Teams/Zoom ou o endereço" />
          </div>
          <div>
            <label className="label">Quem mais vai <span className="text-ink-400 font-normal">— você já está</span></label>
            <div className="flex flex-wrap gap-1.5">
              {pessoas.filter(p => p.id !== uid).map(p => {
                const on = outros.includes(p.id)
                return (
                  <button key={p.id} type="button" onClick={() => setOutros(o => on ? o.filter(x => x !== p.id) : [...o, p.id])}
                    aria-pressed={on} className={`px-3 h-8 max-sm:h-10 rounded-full text-xs font-medium border transition-colors ${on ? 'border-primary-700 bg-primary-50 text-primary-800' : 'border-line text-ink-600'}`}>{p.full_name.split(' ')[0]}</button>
                )
              })}
            </div>
          </div>
        </>
      )}
      <div>
        <label className="label">Cliente <span className="text-ink-400 font-normal">— opcional</span></label>
        <select className="input" value={cliente} onChange={e => setCliente(e.target.value)}>
          <option value="">Nenhum</option>
          {clientes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Notas <span className="text-ink-400 font-normal">— opcional</span></label>
        <textarea className="input" rows={2} value={notas} onChange={e => setNotas(e.target.value)} placeholder="Pauta, o que foi decidido…" />
      </div>
      <div className="segmented max-sm:[&>button]:h-10" role="group" aria-label="Situação">
        {(['Agendada', 'Realizada'] as const).map(s => (
          <button key={s} type="button" aria-pressed={status === s} onClick={() => setSituacao(s)}>{s === 'Agendada' ? 'Vai acontecer' : 'Já aconteceu'}</button>
        ))}
      </div>
      <div className="flex flex-col-reverse sm:flex-row gap-2">
        <button className="btn-secondary flex-1" onClick={fechar}>Cancelar</button>
        <button className="btn-primary flex-1" disabled={salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : status === 'Realizada' ? 'Registrar' : 'Agendar'}</button>
      </div>
    </>
  )
}

// Atividade — o mesmo checklist da tela de Atividades (activity_logs), com a
// sua lista pronta; "Outro" entra na lista para a próxima vez
function FormAtividade({ uid, dia, fechar }: { uid: string; dia?: string; fechar: () => void }) {
  const qc = useQueryClient()
  const [data, setData] = useState(dia || hojeISO())
  const [escolhida, setEscolhida] = useState('')
  const [outro, setOutro] = useState(false)
  const [texto, setTexto] = useState('')
  const [notas, setNotas] = useState('')
  const [feitaEscolha, setFeitaEscolha] = useState<boolean | null | undefined>(undefined)
  // Padrão: o que já passou (ou é hoje) entra como feito; dia futuro, a fazer
  const feita = feitaEscolha === undefined ? (data <= hojeISO() ? true : null) : feitaEscolha
  const { data: tipos = [] } = useQuery({
    queryKey: ['activity-types', uid],
    queryFn: async () => {
      const { data, error } = await supabase.from('activity_types').select('id, name').eq('user_id', uid).order('name')
      if (error) throw error
      return (data || []) as { id: string; name: string }[]
    },
  })
  const salvar = useMutation({
    mutationFn: async () => {
      const nome = (outro ? texto : escolhida).trim()
      if (!nome) throw new Error('Escolha ou escreva a atividade')
      const { error } = await supabase.from('activity_logs').insert({
        user_id: uid, activity_date: data, activity_name: nome, notes: notas.trim() || null, done: feita, assigned_by: uid,
      })
      if (error) throw error
      if (outro && !tipos.some(t => t.name.toLowerCase() === nome.toLowerCase())) {
        await supabase.from('activity_types').insert({ name: nome, user_id: uid })
      }
    },
    onSuccess: () => {
      toast.success('Atividade registrada')
      qc.invalidateQueries({ queryKey: ['equipe'] }); qc.invalidateQueries({ queryKey: ['activity-types', uid] }); qc.invalidateQueries({ queryKey: ['activity-logs-day'] })
      fechar()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <>
      <div>
        <h3 className="text-lg font-semibold text-ink-900">Atividade</h3>
        <p className="text-xs text-ink-500">Entra no seu checklist do dia, no calendário e no relatório.</p>
      </div>
      <div><label className="label">Dia *</label><input className="input" type="date" value={data} onChange={e => setData(e.target.value)} /></div>
      <div>
        <label className="label">Qual atividade *</label>
        <div className="flex flex-wrap gap-1.5">
          {tipos.map(t => (
            <button key={t.id} type="button" aria-pressed={!outro && escolhida === t.name} onClick={() => { setEscolhida(t.name); setOutro(false) }}
              className={`px-3 h-9 max-sm:h-10 rounded-full text-sm font-medium border transition-colors ${!outro && escolhida === t.name ? 'bg-primary-700 text-white border-primary-700' : 'bg-white border-line text-ink-600 hover:border-line-strong'}`}>{t.name}</button>
          ))}
          <button type="button" aria-pressed={outro} onClick={() => { setOutro(true); setEscolhida('') }}
            className={`px-3 h-9 max-sm:h-10 rounded-full text-sm font-medium border transition-colors ${outro ? 'bg-primary-700 text-white border-primary-700' : 'bg-white border-dashed border-ink-300 text-ink-500'}`}>+ Outra</button>
        </div>
        {outro && <input className="input mt-2" value={texto} onChange={e => setTexto(e.target.value)} placeholder="Descreva (fica salva na sua lista)" autoFocus />}
      </div>
      <div>
        <label className="label">Observação <span className="text-ink-400 font-normal">— opcional</span></label>
        <textarea className="input" rows={2} value={notas} onChange={e => setNotas(e.target.value)} />
      </div>
      <div className="segmented max-sm:[&>button]:h-10" role="group" aria-label="Situação">
        {([[true, 'Feita'], [null, 'A fazer']] as const).map(([v, t]) => (
          <button key={t} type="button" aria-pressed={feita === v} onClick={() => setFeitaEscolha(v)}>{t}</button>
        ))}
      </div>
      <div className="flex flex-col-reverse sm:flex-row gap-2">
        <button className="btn-secondary flex-1" onClick={fechar}>Cancelar</button>
        <button className="btn-primary flex-1" disabled={salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Registrar'}</button>
      </div>
    </>
  )
}

// ── Calendário grande do mês (pedido de 19/10/2026) ───────────────────────
// Tudo da pessoa: visitas e supervisões registradas, supervisões da
// agenda da Supervisão, reuniões e compromissos, e as atividades do dia.
// 12/2026 (repaginação): a cor do item diz a SITUAÇÃO (feito, agendado, falta o
// horário, não aconteceu); o tipo já vem escrito no texto ("Visita · Cliente").
// Antes eram 7 cores por tipo — arco-íris que não dizia o que pede ação.
type TomCal = 'feito' | 'agendado' | 'atencao' | 'atraso'
type ItemDia = { chave: string; ordem: string; tom: TomCal; texto: string }
const COR_CAL: Record<TomCal, { cor: string; ponto: string; rotulo: string }> = {
  feito: { cor: 'bg-primary-50 text-primary-800', ponto: 'bg-primary-700', rotulo: 'Feito' },
  agendado: { cor: 'bg-ink-100 text-ink-700', ponto: 'bg-ink-400', rotulo: 'Agendado' },
  atencao: { cor: 'bg-amber-50 text-amber-800', ponto: 'bg-amber-400', rotulo: 'Falta o horário' },
  atraso: { cor: 'bg-red-50 text-red-700 line-through', ponto: 'bg-red-600', rotulo: 'Recusada ou não realizada' },
}
const ORDEM_TOM: TomCal[] = ['feito', 'agendado', 'atencao', 'atraso']

function MeuCalendario({ uid, periodo, nomeCliente, registrar, apagar, marcar }: {
  uid: string; periodo: Periodo; nomeCliente: (id?: string | null) => string
  registrar?: (inicial: InicialVisita) => void; apagar?: (v: VisitaEquipe) => void
  marcar?: (atividadeId: string, v: boolean | null) => void
}) {
  const navigate = useNavigate()
  const [mes, setMes] = useState(() => mesDoPeriodo(periodo))
  // Andou o período lá em cima: o calendário acompanha
  useEffect(() => { setMes(mesDoPeriodo(periodo)) }, [periodo.ini, periodo.tipo]) // eslint-disable-line react-hooks/exhaustive-deps
  const grade = useMemo(() => gradeDoMes(mes), [mes])
  const { data, isLoading } = useQuery({ queryKey: ['equipe', grade.ini, grade.fim, uid], queryFn: () => carregar(grade, uid) })
  const [aberto, setAberto] = useState<string | null>(null)
  const hoje = hojeISO()
  const checkIn = useCheckIn(uid)
  const [a, m] = mes.split('-').map(Number)
  const nomeMes = new Date(a, m - 1, 15).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  const andar = (n: number) => { const d = new Date(a, m - 1 + n, 15); setMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) }

  const doDia = useMemo(() => {
    const out = new Map<string, { itens: ItemDia[]; visitas: VisitaEquipe[]; supervisoes: Supervisao[]; compromissos: Compromisso[]; atividades: Atividade[] }>()
    const de = (d: string) => {
      if (!out.has(d)) out.set(d, { itens: [], visitas: [], supervisoes: [], compromissos: [], atividades: [] })
      return out.get(d)!
    }
    if (!data) return out
    for (const v of data.visitas.filter(x => x.user_id === uid)) {
      const sit = situacao(v), tp = tipoDaVisita(v)
      const tom: TomCal = sit === 'recusada' ? 'atraso' : sit === 'programada' ? 'agendado' : sit === 'sem_horario' ? 'atencao' : 'feito'
      const d = de(v.data)
      d.visitas.push(v)
      d.itens.push({ chave: 'v' + v.id, ordem: (v.entrada || '99').slice(0, 5), tom, texto: `${v.entrada ? v.entrada.slice(0, 5) + ' ' : ''}${ROTULO_TIPO_VISITA[tp]} · ${v.client?.name || nomeCliente(v.client_id) || 'Cliente'}` })
    }
    for (const s of data.supervisoes.filter(x => x.supervisor_id === uid)) {
      const d = de(s.visit_date)
      d.supervisoes.push(s)
      const tom: TomCal = s.status === 'nao_realizada' ? 'atraso' : situacaoSup(s) === 'Realizada' ? 'feito' : 'agendado'
      d.itens.push({ chave: 's' + s.id, ordem: '98', tom, texto: `Supervisão · ${s.client?.name || 'Cliente'}` })
    }
    for (const c of data.compromissos.filter(x => doUsuario(x, uid))) {
      const d = de(c.scheduled_at.slice(0, 10))
      d.compromissos.push(c)
      const t = tomCompromisso(c.status)
      const tom: TomCal = t === 'done' ? 'feito' : t === 'late' || t === 'muted' ? 'atraso' : 'agendado'
      d.itens.push({ chave: 'c' + c.id, ordem: hora(c.scheduled_at), tom, texto: `${hora(c.scheduled_at)} ${c.title}` })
    }
    for (const at of data.atividades.filter(x => x.user_id === uid)) de(at.activity_date).atividades.push(at)
    for (const [, d] of out) {
      d.itens.sort((x, y) => x.ordem.localeCompare(y.ordem))
      if (d.atividades.length) {
        const feitas = d.atividades.filter(x => x.done === true).length
        d.itens.push({ chave: 'atv', ordem: '99', tom: feitas === d.atividades.length ? 'feito' : 'agendado', texto: `Atividades ${feitas}/${d.atividades.length}` })
      }
    }
    return out
  }, [data, uid, nomeCliente])

  // Legenda só com o que aparece neste mês
  const legenda = useMemo(() => {
    const usados = new Set<TomCal>()
    for (const [d, x] of doDia) if (d.slice(0, 7) === mes) x.itens.forEach(i => usados.add(i.tom))
    return ORDEM_TOM.filter(t => usados.has(t))
  }, [doDia, mes])

  const dia = aberto ? doDia.get(aberto) : undefined
  // Com o período em "Mês", o mês e as setas já estão na barra de cima (23/12/2026)
  const navProprio = periodo.tipo === 'semana'
  return (
    <div className="card overflow-hidden">
      {(navProprio || legenda.length > 0 || isLoading) && (
        <div className="card-head">
          {navProprio ? (
            <div className="flex items-center gap-1 -ml-2">
              <button className={ICONE} aria-label="Mês anterior" onClick={() => andar(-1)}><ChevronLeft size={16} strokeWidth={1.75} /></button>
              <h2 className="section-title min-w-[10rem] justify-center">{maiuscula(nomeMes)}</h2>
              <button className={ICONE} aria-label="Próximo mês" onClick={() => andar(1)}><ChevronRight size={16} strokeWidth={1.75} /></button>
              {isLoading && <span className="text-xs text-ink-500 ml-1">carregando…</span>}
            </div>
          ) : <span className="text-xs text-ink-500">{isLoading ? 'carregando…' : ''}</span>}
          {legenda.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-500">
              {legenda.map(k => (
                <span key={k} className="inline-flex items-center gap-1.5"><i className={`w-2 h-2 rounded-full ${COR_CAL[k].ponto}`} />{COR_CAL[k].rotulo}</span>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="grid grid-cols-7">
        {['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map(d => <div key={d} className="th px-0 flex items-center justify-center">{d}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {grade.dias.map(d => {
          const fora = d.slice(0, 7) !== mes
          const noPeriodo = periodo.tipo === 'semana' && d >= periodo.ini && d <= periodo.fim
          const itens = doDia.get(d)?.itens || []
          return (
            <button key={d} type="button" onClick={() => setAberto(d)}
              title={itens.length ? itens.map(i => i.texto).join('\n') : registrar ? 'Registrar ou programar neste dia' : undefined}
              className={`flex flex-col items-stretch justify-start min-h-[4.5rem] sm:min-h-[7.5rem] border-b border-r border-line-soft [&:nth-child(7n)]:border-r-0 p-1 sm:p-1.5 text-left transition-colors hover:bg-ink-50
                ${fora ? 'bg-ink-50 text-ink-400' : noPeriodo ? 'bg-primary-50/60' : ''}`}>
              <span className={`self-start text-xs font-semibold tnum ${d === hoje ? 'inline-flex w-6 h-6 items-center justify-center rounded-full bg-primary-700 text-white' : 'inline-block px-1 leading-6'}`}>{Number(d.slice(8))}</span>
              {/* Celular: só as bolinhas; tocando no dia abre tudo */}
              <div className="sm:hidden mt-1 flex flex-wrap gap-0.5 px-0.5">
                {itens.slice(0, 6).map(i => <i key={i.chave} className={`w-1.5 h-1.5 rounded-full ${COR_CAL[i.tom].ponto}`} />)}
              </div>
              <div className="hidden sm:block mt-1 space-y-0.5">
                {itens.slice(0, 5).map(i => <p key={i.chave} className={`truncate rounded px-1 text-[11px] leading-4 ${COR_CAL[i.tom].cor} ${fora ? 'opacity-60' : ''}`}>{i.texto}</p>)}
                {itens.length > 5 && <p className="text-[11px] text-ink-500 px-1">+{itens.length - 5}</p>}
              </div>
            </button>
          )
        })}
      </div>
      <div className="card-foot">
        <span>Toque num dia para ver tudo{registrar ? ' e registrar' : ''}.</span>
      </div>

      {aberto && (
        <div className="modal-overlay" onClick={() => setAberto(null)}>
          <div className="modal-box max-w-lg space-y-4 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-lg font-semibold text-ink-900">{maiuscula(diaLongo(aberto))}</h3>
              <button className={`${ICONE} -mr-2`} onClick={() => setAberto(null)} aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
            </div>
            {registrar && (
              <div className="grid grid-cols-2 gap-2">
                {(['visita', 'supervisao', 'reuniao', 'atividade'] as const).map(k => (
                  <button key={k} className="btn-secondary justify-center" onClick={() => { setAberto(null); registrar({ data: aberto, qual: k }) }}>
                    <Plus size={16} strokeWidth={1.75} className="text-ink-500" />{ROTULO_QUAL[k]}
                  </button>
                ))}
              </div>
            )}
            {!dia || (!dia.visitas.length && !dia.supervisoes.length && !dia.compromissos.length && !dia.atividades.length)
              ? <p className="text-sm text-ink-500">Nada neste dia.</p>
              : (
                <div className="space-y-5">
                  {dia.visitas.length > 0 && (
                    <BlocoDia titulo="Visitas e supervisões">
                      {dia.visitas.map(v => {
                        const sit = situacao(v), tp = tipoDaVisita(v)
                        return (
                          <div key={v.id} className="py-2.5 flex items-start gap-3">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm text-ink-900">
                                <span className="text-ink-500">{ROTULO_TIPO_VISITA[tp]} · </span>
                                {v.client?.name || nomeCliente(v.client_id) || 'Cliente'}{v.unidade ? ` · ${v.unidade}` : ''}
                              </p>
                              <p className="text-xs text-ink-500">{[horarioDaVisita(v), ehPaga(v) ? `paga · ${formatCurrency(Number(v.valor) || 0)}` : 'não paga', v.observacoes].filter(Boolean).join(' · ')}</p>
                              <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                                <Pill tom={TOM_SITUACAO[sit]}>{ROTULO_SITUACAO_VISITA[sit]}</Pill>
                                {v.relatorio && (
                                  <SignedLink value={v.relatorio} bucket="arquivos" className="inline-flex items-center gap-1 py-1 text-[13px] text-ink-600 underline decoration-line-strong underline-offset-2 hover:text-ink-900">
                                    <FileText size={14} strokeWidth={1.75} className="text-ink-400" />relatório
                                  </SignedLink>
                                )}
                              </div>
                            </div>
                            {registrar && editavel(v) && (
                              <div className="flex items-center gap-1 shrink-0">
                                <button className="btn-ghost btn-sm max-md:h-10" onClick={() => { setAberto(null); registrar(paraEditar(v)) }}><Pencil size={14} strokeWidth={1.75} />{sit === 'sem_horario' || sit === 'programada' ? 'Pôr horário' : 'Editar'}</button>
                                {apagar && <button className={`${ICONE} hover:!text-red-700`} aria-label="Apagar" title="Apagar" onClick={() => apagar(v)}><Trash2 size={16} strokeWidth={1.75} /></button>}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </BlocoDia>
                  )}
                  {dia.supervisoes.length > 0 && (
                    <BlocoDia titulo="Supervisões da agenda" acao={{ rotulo: 'Abrir Supervisão', ir: () => navigate('/supervisao') }}>
                      {dia.supervisoes.map(s => (
                        <div key={s.id} className="py-2.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm text-ink-900">{s.client?.name || 'Cliente'}{s.unit_name ? ` · ${s.unit_name}` : ''}</p>
                            {(s.checked_in_at || s.observations) && <p className="text-xs text-ink-500">{[s.checked_in_at ? `check-in às ${horaReal(s.checked_in_at)}` : null, s.observations].filter(Boolean).join(' · ')}</p>}
                          </div>
                          {s.status === 'agendada' && s.visit_date <= hoje ? (
                            <button className="btn-secondary btn-sm shrink-0" disabled={checkIn.isPending} onClick={() => checkIn.mutate(s.id)}>
                              <Check size={14} strokeWidth={2} />Check-in
                            </button>
                          ) : <Pill tom={tomSup(s)} className="shrink-0">{situacaoSup(s)}</Pill>}
                        </div>
                      ))}
                    </BlocoDia>
                  )}
                  {dia.compromissos.length > 0 && (
                    <BlocoDia titulo="Reuniões e compromissos" acao={{ rotulo: 'Abrir Reuniões', ir: () => navigate('/agenda') }}>
                      {[...dia.compromissos].sort((x, y) => x.scheduled_at.localeCompare(y.scheduled_at)).map(c => (
                        <div key={c.id} className="py-2.5 flex items-start gap-3">
                          <p className="w-12 shrink-0 text-sm font-medium text-ink-700 tnum">{hora(c.scheduled_at)}</p>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-ink-900"><span className="text-ink-500">{c.category || 'Compromisso'} · </span>{c.title}</p>
                            {c.client?.name && <p className="text-xs text-ink-500">{c.client.name}</p>}
                          </div>
                        </div>
                      ))}
                    </BlocoDia>
                  )}
                  {dia.atividades.length > 0 && (
                    <BlocoDia titulo={`Atividades · ${dia.atividades.filter(x => x.done === true).length} de ${dia.atividades.length} feitas`} acao={{ rotulo: 'Abrir Atividades', ir: () => navigate('/atividades') }}>
                      <div className="py-1">{dia.atividades.map(x => <LinhaAtividade key={x.id} a={x} marcar={marcar ? v => marcar(x.id, v) : undefined} />)}</div>
                    </BlocoDia>
                  )}
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  )
}

function BlocoDia({ titulo, acao, children }: { titulo: string; acao?: { rotulo: string; ir: () => void }; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2 border-b border-line pb-1.5">
        <p className="lbl">{titulo}</p>
        {acao && <button className="link-action text-xs py-1.5 -my-1.5" onClick={acao.ir}>{acao.rotulo}</button>}
      </div>
      <div className="divide-y divide-line-soft">{children}</div>
    </div>
  )
}
