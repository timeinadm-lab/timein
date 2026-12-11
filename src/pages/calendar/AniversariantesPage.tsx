import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, AlertCircle } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { hojeISO, getInitials } from '../../lib/utils'
import { aniversariantesDoMes, proximoAniversario } from '../../lib/aniversario'
import { PageHeader, Cartao, Pill } from '../../components/ui/kit'
import { SkeletonRows } from '../../components/ui/Skeleton'

/**
 * Controle de aniversariantes (pedido de 16/10/2026): quem faz aniversário
 * hoje e nos próximos dias, o ano inteiro mês a mês e quem está sem data de
 * nascimento no cadastro. Só colaboradores ativos. No Calendário os
 * aniversários aparecem com um bolo no canto do dia (era rosa até 12/2026).
 */
type Pessoa = { id: string; full_name: string; birth_date: string | null; role?: string | null }
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

export default function AniversariantesPage() {
  const navigate = useNavigate()
  const hoje = hojeISO()
  const [ano, setAno] = useState(+hoje.slice(0, 4))
  const [verSemData, setVerSemData] = useState(false)

  const { data: pessoas = [], isLoading, error } = useQuery({
    queryKey: ['aniversariantes'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, full_name, birth_date, role').neq('status', 'Inativo').order('full_name')
      if (error) throw new Error(error.message)
      return (data || []) as Pessoa[]
    },
  })
  const comData = pessoas.filter(p => p.birth_date)
  const semData = pessoas.filter(p => !p.birth_date)

  // Hoje e próximos 30 dias
  const proximos = useMemo(() => comData
    .map(p => ({ ...p, prox: proximoAniversario(p.birth_date, hoje)! }))
    .filter(p => p.prox && p.prox.dias <= 30)
    .sort((a, b) => a.prox.dias - b.prox.dias || a.full_name.localeCompare(b.full_name)), [comData, hoje])

  const mesAtual = +hoje.slice(5, 7)

  // Repaginação 12/2026: sem rosa nem avatar colorido. "Hoje" usa o tom de
  // hoje do sistema (fundo verde-claro + ponto); o resto é texto. A pendência
  // (cadastro sem data) fica numa linha âmbar que abre.
  return (
    <div className="space-y-5">
      <PageHeader
        title="Aniversariantes"
        actions={
          <div className="inline-flex items-center rounded-lg border border-line bg-white">
            <button className="btn-icon rounded-r-none" onClick={() => setAno(a => a - 1)} aria-label="Ano anterior"><ChevronLeft size={18} strokeWidth={1.75} /></button>
            <span className="w-14 text-center font-semibold text-ink-900 tnum">{ano}</span>
            <button className="btn-icon rounded-l-none" onClick={() => setAno(a => a + 1)} aria-label="Próximo ano"><ChevronRight size={18} strokeWidth={1.75} /></button>
          </div>
        }
      />

      {error ? <div className="notice notice-late">Não carregou: {(error as Error).message}</div> : isLoading ? <SkeletonRows count={4} /> : (
        <>
          {/* Sem data de nascimento — pendência: fica em cima, agrupada numa linha */}
          {semData.length > 0 && (
            <section className="rounded-xl border border-amber-200 bg-amber-50">
              <button className="w-full min-h-[44px] flex items-center gap-2.5 px-4 py-2.5 text-left" onClick={() => setVerSemData(v => !v)} aria-expanded={verSemData}>
                <AlertCircle size={16} strokeWidth={1.75} className="text-amber-700 shrink-0" />
                <span className="flex-1 text-sm text-amber-900"><b>{semData.length}</b> {semData.length === 1 ? 'colaborador ativo está' : 'colaboradores ativos estão'} sem data de nascimento no cadastro</span>
                <span className="text-[13px] font-semibold text-amber-800 underline decoration-amber-300 underline-offset-[3px] shrink-0">{verSemData ? 'Fechar' : 'Ver quem'}</span>
              </button>
              {verSemData && (
                <div className="px-4 pb-3 flex flex-wrap gap-1.5">
                  {semData.map(p => (
                    <button key={p.id} onClick={() => navigate(`/colaboradores/${p.id}/editar`)}
                      className="inline-flex items-center h-8 max-sm:h-10 px-2.5 rounded-lg bg-white border border-amber-200 text-[13px] text-ink-800 hover:border-amber-400 transition-colors">{p.full_name}</button>
                  ))}
                  <p className="w-full text-xs text-amber-800 mt-1">Toque no nome para abrir o cadastro e preencher a data.</p>
                </div>
              )}
            </section>
          )}

          {/* Próximos 30 dias */}
          <Cartao
            titulo="Próximos 30 dias"
            acao={proximos.length > 0 && <span className="text-[13px] text-ink-500">{proximos.length} {proximos.length === 1 ? 'pessoa' : 'pessoas'}</span>}
            semPadding
          >
            {proximos.length === 0 ? <p className="px-4 py-6 text-sm text-ink-500 text-center">Ninguém faz aniversário nos próximos 30 dias.</p> : (
              <ul className="divide-y divide-line-soft">
                {proximos.map(p => (
                  <li key={p.id}>
                    <button onClick={() => navigate(`/colaboradores/${p.id}`)}
                      className={`w-full flex items-center gap-3 px-4 md:px-5 py-2.5 text-left transition-colors focus-visible:outline-offset-[-2px] ${p.prox.dias === 0 ? 'bg-[#EAF2ED]' : 'hover:bg-ink-50'}`}>
                      <span className="w-9 h-9 rounded-full bg-ink-100 flex items-center justify-center text-xs font-semibold text-ink-600 shrink-0">{getInitials(p.full_name)}</span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-medium text-ink-900 truncate">{p.full_name}</span>
                        <span className="block text-xs text-ink-500 truncate"><span className="tnum">{dm(p.prox.data)}</span>{p.prox.idade ? ` · faz ${p.prox.idade} anos` : ''}{p.role ? ` · ${p.role}` : ''}</span>
                      </span>
                      {p.prox.dias === 0
                        ? <Pill tom="today" className="shrink-0">Hoje</Pill>
                        : <span className={`text-[13px] tnum shrink-0 ${p.prox.dias <= 7 ? 'font-semibold text-ink-900' : 'text-ink-500'}`}>{p.prox.dias === 1 ? 'Amanhã' : `em ${p.prox.dias} dias`}</span>}
                      <ChevronRight size={16} strokeWidth={1.75} className="text-ink-300 shrink-0" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Cartao>

          {/* O ano mês a mês */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {MESES.map((nome, i) => {
              const mes = `${ano}-${String(i + 1).padStart(2, '0')}`
              const lista = aniversariantesDoMes(comData, mes)
              const atual = ano === +hoje.slice(0, 4) && i + 1 === mesAtual
              return (
                <section key={mes} className={`card overflow-hidden ${atual ? 'border-line-strong' : ''}`}>
                  <div className={`px-4 py-2.5 flex items-center justify-between border-b border-line-soft ${atual ? 'bg-[#EAF2ED]' : 'bg-ink-50'}`}>
                    <h3 className="text-sm font-semibold text-ink-900">{nome}</h3>
                    {lista.length > 0 && <span className="font-mono text-xs text-ink-500">{lista.length}</span>}
                  </div>
                  {lista.length === 0 ? <p className="px-4 py-3 text-xs text-ink-400">Nenhum aniversariante.</p> : (
                    <ul className="divide-y divide-line-soft">
                      {lista.map(p => (
                        <li key={p.id}>
                          <button onClick={() => navigate(`/colaboradores/${p.id}`)}
                            className={`w-full min-h-[40px] flex items-center gap-3 px-4 py-2 text-left transition-colors focus-visible:outline-offset-[-2px] ${p.data === hoje ? 'bg-[#EAF2ED]' : 'hover:bg-ink-50'}`}>
                            <span className={`w-7 text-sm font-semibold tnum shrink-0 ${p.data === hoje ? 'text-primary-700' : 'text-ink-700'}`}>{p.data.slice(8, 10)}</span>
                            <span className="flex-1 min-w-0 text-sm text-ink-900 truncate">{p.full_name}</span>
                            {p.idade != null && <span className="text-xs text-ink-500 shrink-0">{p.idade} anos</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
