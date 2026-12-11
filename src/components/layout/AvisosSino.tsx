import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Bell, Receipt, Clock3, FileWarning, FileSignature, MessageSquare, AlertTriangle, ChevronRight, ShieldAlert, Repeat, Timer, HardDrive, Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { hojeISO } from '../../lib/utils'
import { contaVinculosSemContrato } from '../../lib/vinculo'
import type { AvisoContrato } from '../../lib/vinculo'
import { buscarForaDaJornada } from '../../lib/jornada'
import { porcento, LIMITE_ARQUIVOS, LIMITE_BANCO } from '../ui/MedidorEspaco'
import type { UsoDoSistema } from '../ui/MedidorEspaco'

type Aviso = { chave: string; rotulo: string; n: number; caminho: string; icone: LucideIcon; urgente?: boolean }

/**
 * Sino de avisos no topo: tudo que espera alguém do RH, visível de qualquer
 * tela. Antes essas contagens ficavam espalhadas (Dashboard, Pagamentos,
 * Visitas) e só apareciam para quem abrisse a tela certa.
 */
export default function AvisosSino() {
  const { role, isContabilidade } = useAuth()
  const chefe = role === 'chefe'
  const navigate = useNavigate()
  const [aberto, setAberto] = useState(false)

  const { data: avisos = [] } = useQuery({
    queryKey: ['avisos-sino', chefe, isContabilidade],
    refetchInterval: 60_000,
    queryFn: async (): Promise<Aviso[]> => {
      const conta = async (q: PromiseLike<{ count: number | null; error: unknown }>) => {
        const { count, error } = await q
        return error ? 0 : count ?? 0
      }
      const [reembolsos, extras, atrasados, docs, perguntas, contratos, supervisoes, trocas, horasAcima, jornada, uso, visitasEquipe] = await Promise.all([
        chefe ? conta(supabase.from('employee_expenses').select('id', { count: 'exact', head: true }).eq('status', 'pendente')) : 0,
        chefe ? conta(supabase.from('nutritionist_visits').select('id', { count: 'exact', head: true }).eq('extra_approval', 'pendente')) : 0,
        chefe ? conta(supabase.from('payments').select('id', { count: 'exact', head: true }).eq('status', 'Pendente').lt('due_date', hojeISO())) : 0,
        chefe ? conta(supabase.from('employee_documents').select('id', { count: 'exact', head: true }).eq('status', 'Pendente').is('file_url', null)) : 0,
        conta(supabase.from('employee_questions').select('id', { count: 'exact', head: true }).is('answer', null)),
        // Contrato faltando só conta para quem está ativo e cujo vínculo não acabou
        (async () => {
          const { data } = await supabase.from('employee_client_links')
            .select('id, contract_required, created_at, contract_end_date, ended_at, contract_file_url, service_type, employee:employees(status)')
            .in('service_type', ['Fixo', 'Consultoria'])
            .is('contract_file_url', null)
          return contaVinculosSemContrato((data || []) as AvisoContrato[])
        })(),
        // Supervisão agendada cujo dia passou sem check-in (migração 059)
        conta(supabase.from('supervision_visits').select('id', { count: 'exact', head: true }).eq('status', 'agendada').lt('visit_date', hojeISO())),
        // Visita da agenda trocada pela pessoa no portal e ainda não vista (migração 060)
        conta(supabase.from('nutritionist_agenda').select('id', { count: 'exact', head: true }).eq('changed_by_portal', true).is('change_seen_at', null)),
        // Visita que passou das horas combinadas: decidir a hora extra em Pagamentos (migração 062)
        chefe ? conta(supabase.from('nutritionist_visits').select('id', { count: 'exact', head: true }).eq('excesso_status', 'pendente')) : 0,
        // Fixo / consultoria com salário: dia a menos ou a mais que a jornada, não visto (migração 067)
        buscarForaDaJornada().then(l => l.length).catch(() => 0),
        // Espaço do plano gratuito (migração 074): só o chefe
        chefe ? Promise.resolve(supabase.rpc('uso_do_sistema')).then(r => (r.error ? null : (r.data as UsoDoSistema))).catch(() => null) : null,
        // Visita paga da equipe esperando aprovação (migração 076)
        // Só a contabilidade aprova (migração 078); visita programada para o futuro não conta
        isContabilidade ? conta(supabase.from('equipe_visitas').select('id', { count: 'exact', head: true }).eq('status', 'pendente').lte('data', hojeISO())) : 0,
      ])
      const espaco = uso ? Math.max(porcento(uso.arquivos_bytes, LIMITE_ARQUIVOS), porcento(uso.banco_bytes, LIMITE_BANCO)) : 0
      return ([
        { chave: 'espaco', rotulo: `Espaço do sistema quase cheio (${Math.round(espaco)}%)`, n: espaco >= 90 ? 1 : 0, caminho: '/', icone: HardDrive, urgente: true },
        { chave: 'atrasados', rotulo: 'Pagamentos atrasados', n: atrasados, caminho: '/pagamentos', icone: AlertTriangle, urgente: true },
        { chave: 'visitasEquipe', rotulo: 'Visitas da equipe para aprovar', n: visitasEquipe, caminho: '/equipe', icone: Users },
        { chave: 'reembolsos', rotulo: 'Reembolsos para analisar', n: reembolsos, caminho: '/pagamentos', icone: Receipt },
        { chave: 'horasAcima', rotulo: 'Horas acima do combinado', n: horasAcima, caminho: '/pagamentos', icone: Clock3 },
        { chave: 'jornada', rotulo: 'Jornada fora do combinado', n: jornada, caminho: '/jornada?aba=avisos', icone: Timer },
        { chave: 'extras', rotulo: 'Extras para aprovar', n: extras, caminho: '/visitas', icone: Clock3 },
        { chave: 'trocas', rotulo: 'Visitas trocadas no portal', n: trocas, caminho: '/jornada?filtro=trocas', icone: Repeat },
        { chave: 'supervisoes', rotulo: 'Supervisões sem check-in', n: supervisoes, caminho: '/supervisao', icone: ShieldAlert },
        { chave: 'perguntas', rotulo: 'Perguntas no chat', n: perguntas, caminho: '/chat', icone: MessageSquare },
        { chave: 'docs', rotulo: 'Documentos pendentes', n: docs, caminho: '/colaboradores', icone: FileWarning },
        { chave: 'contratos', rotulo: 'Vínculos sem contrato', n: contratos, caminho: '/colaboradores', icone: FileSignature },
      ] as Aviso[]).filter(a => a.n > 0)
    },
  })

  const total = avisos.reduce((s, a) => s + a.n, 0)
  const temUrgente = avisos.some(a => a.urgente)

  return (
    // Repaginação 12/2026: botão do mesmo tamanho da busca ao lado (44px no
    // celular, 36 no computador); lista com contagens alinhadas à direita.
    <div className="relative" onKeyDown={e => { if (e.key === 'Escape') setAberto(false) }}>
      <button
        onClick={() => setAberto(v => !v)}
        className={`relative inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 rounded-lg border transition-colors ${aberto ? 'bg-ink-100 border-line-strong' : 'bg-white border-line hover:border-line-strong hover:bg-ink-50'}`}
        aria-label={total ? `${total} avisos` : 'Avisos'}
        aria-expanded={aberto}
        aria-haspopup="true"
        title="Avisos"
      >
        <Bell size={18} className="text-ink-700" strokeWidth={1.75} />
        {total > 0 && (
          <span className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-semibold flex items-center justify-center tnum ring-2 ring-ground ${temUrgente ? 'bg-red-600 text-white' : 'bg-amber-400 text-amber-900'}`}>
            {total > 99 ? '99+' : total}
          </span>
        )}
      </button>

      {aberto && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setAberto(false)} />
          <div className="absolute right-0 top-full mt-2 z-50 w-[min(21rem,calc(100vw-1.5rem))] bg-white rounded-xl border border-line shadow-lift overflow-hidden animate-fade-in"
            role="menu" aria-label="Avisos">
            <div className="flex items-baseline justify-between gap-3 px-4 py-3 border-b border-line">
              <span className="section-title">Avisos</span>
              <span className="text-xs text-ink-500">{total ? `${total} pendente${total > 1 ? 's' : ''}` : 'nada pendente'}</span>
            </div>
            {avisos.length === 0 ? (
              <p className="px-4 py-8 text-sm text-ink-500 text-center">Tudo em dia.</p>
            ) : (
              <div className="divide-y divide-line-soft max-h-[min(28rem,70vh)] overflow-y-auto overscroll-contain">
                {avisos.map(a => (
                  <button key={a.chave}
                    role="menuitem"
                    onClick={() => { setAberto(false); navigate(a.caminho) }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-4 py-2.5 text-left hover:bg-ink-50 transition-colors focus-visible:outline-offset-[-2px]">
                    <a.icone size={16} className="text-ink-400 shrink-0" strokeWidth={1.75} />
                    <span className="flex-1 min-w-0 text-sm text-ink-800">{a.rotulo}</span>
                    <span className={`font-mono text-[13px] font-medium tnum ${a.urgente ? 'text-red-600' : 'text-amber-700'}`}>{a.n}</span>
                    <ChevronRight size={14} className="text-ink-300 shrink-0" strokeWidth={1.75} />
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
