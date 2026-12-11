import { useEffect, useMemo, useState, useRef } from 'react'
import { Search, X, UserCheck, UserPlus, Building2, CreditCard, ClipboardList, Clock, ChevronRight } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { hojeISO, semAcento } from '../../lib/utils'
import { vinculoEncerrado } from '../../lib/vinculo'

interface Result {
  id: string
  label: string
  sub?: string
  type: 'Colaborador' | 'Candidato' | 'Cliente'
  path: string
}

interface Props {
  open: boolean
  onClose: () => void
}

const soDigitos = (s: string) => s.replace(/\D/g, '')

const RECENTES_KEY = 'tin_busca_recentes'
const lerRecentes = (): Result[] => {
  try { return JSON.parse(localStorage.getItem(RECENTES_KEY) || '[]') } catch { return [] }
}
const guardarRecente = (r: Result) => {
  try {
    const lista = [r, ...lerRecentes().filter(x => !(x.type === r.type && x.id === r.id))].slice(0, 6)
    localStorage.setItem(RECENTES_KEY, JSON.stringify(lista))
  } catch { /* navegador sem armazenamento: só não lembra */ }
}

// Repaginação 12/2026: o tipo é dito por escrito na linha; o ícone fica cinza
// (antes cada tipo tinha um quadradinho de cor, que não dizia nada a mais).
const ICONES = { Colaborador: UserCheck, Candidato: UserPlus, Cliente: Building2 }

const ATALHOS = [
  { label: 'Colaboradores', path: '/colaboradores', icon: UserCheck },
  { label: 'Pagamentos', path: '/pagamentos', icon: CreditCard },
  { label: 'Visitas', path: '/visitas', icon: ClipboardList },
  { label: 'Clientes', path: '/clientes', icon: Building2 },
  { label: 'Candidatos', path: '/candidatos', icon: UserPlus },
]

export default function GlobalSearch({ open, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [remotos, setRemotos] = useState<Result[]>([])
  const [loading, setLoading] = useState(false)
  const [ativo, setAtivo] = useState(0)
  const [recentes, setRecentes] = useState<Result[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  // Colaboradores e clientes são poucos: vêm todos e a busca é feita aqui,
  // sem acento e por nome, CPF, telefone, e-mail ou cliente onde trabalha.
  // (A busca antiga era só pelo nome exato, com acento.)
  const { data: equipe } = useQuery({
    queryKey: ['busca-equipe'],
    enabled: open,
    staleTime: 60_000,
    queryFn: async () => {
      const hoje = hojeISO()
      const [emp, links, cli] = await Promise.all([
        supabase.from('employees').select('id,full_name,role,status,cpf,whatsapp,phone,email'),
        supabase.from('employee_client_links').select('employee_id,contract_end_date,ended_at,client:clients(name)'),
        supabase.from('clients').select('id,name,contact_email'),
      ])
      const clientesDe = new Map<string, string[]>()
      for (const l of (links.data || []) as { employee_id: string; contract_end_date?: string | null; ended_at?: string | null; client?: { name?: string } | { name?: string }[] }[]) {
        if (vinculoEncerrado(l, hoje)) continue
        const c = Array.isArray(l.client) ? l.client[0] : l.client
        if (!c?.name) continue
        clientesDe.set(l.employee_id, [...(clientesDe.get(l.employee_id) || []), c.name])
      }
      return {
        pessoas: (emp.data || []).map(e => ({ ...e, clientes: clientesDe.get(e.id) || [] })),
        clientes: cli.data || [],
      }
    },
  })

  useEffect(() => {
    if (open) {
      setQuery(''); setRemotos([]); setAtivo(0); setRecentes(lerRecentes())
      setTimeout(() => inputRef.current?.focus(), 80)
    }
  }, [open])

  const locais = useMemo<Result[]>(() => {
    const q = semAcento(query.trim())
    if (!q || !equipe) return []
    const dig = soDigitos(query)
    const pessoas = equipe.pessoas
      .filter(e => {
        const campos = [e.full_name, e.role, e.email, ...e.clientes].filter(Boolean).map(v => semAcento(String(v)))
        if (campos.some(c => c.includes(q))) return true
        return dig.length >= 3 && [e.cpf, e.whatsapp, e.phone].some(v => soDigitos(String(v || '')).includes(dig))
      })
      // Ativos primeiro, depois quem o nome COMEÇA com o que foi digitado
      .sort((a, b) =>
        Number(b.status === 'Ativo') - Number(a.status === 'Ativo')
        || Number(semAcento(b.full_name).startsWith(q)) - Number(semAcento(a.full_name).startsWith(q))
        || a.full_name.localeCompare(b.full_name))
      .slice(0, 8)
      .map(e => ({
        id: e.id,
        label: e.full_name,
        sub: [e.status !== 'Ativo' ? e.status : null, e.role, e.clientes.join(', ')].filter(Boolean).join(' · '),
        type: 'Colaborador' as const,
        path: `/colaboradores/${e.id}`,
      }))
    const clientes = equipe.clientes
      .filter(c => semAcento(c.name || '').includes(q))
      .slice(0, 5)
      .map(c => ({ id: c.id, label: c.name, sub: c.contact_email || '', type: 'Cliente' as const, path: `/clientes/${c.id}` }))
    return [...pessoas, ...clientes]
  }, [query, equipe])

  // Candidatos são muitos: continuam buscando no servidor
  useEffect(() => {
    if (!query.trim() || query.trim().length < 2) { setRemotos([]); return }
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const q = `%${query.trim()}%`
        const can = await supabase.from('candidates').select('id,full_name,city').ilike('full_name', q).limit(8)
        setRemotos((can.data || []).map(c => ({ id: c.id, label: c.full_name, sub: c.city || '', type: 'Candidato' as const, path: `/candidatos/${c.id}` })))
      } finally {
        setLoading(false)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [query])

  const results = [...locais, ...remotos]
  useEffect(() => { setAtivo(0) }, [query])

  if (!open) return null

  const abrir = (r: Result) => {
    guardarRecente(r)
    navigate(r.path)
    onClose()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAtivo(a => Math.min(a + 1, results.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setAtivo(a => Math.max(a - 1, 0)) }
    if (e.key === 'Enter' && results[ativo]) abrir(results[ativo])
  }

  const Linha = ({ r, i }: { r: Result; i: number }) => {
    const Icone = ICONES[r.type]
    return (
      <button
        className={`w-full min-h-[52px] flex items-center gap-3 px-4 py-2.5 text-left transition-colors focus-visible:outline-offset-[-2px] ${i === ativo ? 'bg-primary-50' : 'hover:bg-ink-50'}`}
        onMouseEnter={() => setAtivo(i)}
        onClick={() => abrir(r)}
      >
        <span className="w-8 h-8 rounded-lg border border-line bg-white flex items-center justify-center shrink-0">
          <Icone size={16} strokeWidth={1.75} className="text-ink-500" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-ink-900 truncate">{r.label}</span>
          <span className="block text-xs text-ink-500 truncate">{r.type}{r.sub ? ` · ${r.sub}` : ''}</span>
        </span>
        <ChevronRight size={16} strokeWidth={1.75} className={`shrink-0 ${i === ativo ? 'text-ink-500' : 'text-ink-300'}`} />
      </button>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-stretch sm:items-start justify-center sm:pt-20 bg-[rgba(16,32,29,.45)] animate-fade-in" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-xl sm:mx-4 sm:rounded-xl sm:border sm:border-line shadow-lift flex flex-col max-h-full sm:max-h-[75vh] overflow-hidden"
        role="dialog" aria-modal="true" aria-label="Buscar"
        onClick={e => e.stopPropagation()}
        style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="flex items-center gap-2 pl-4 pr-2 h-14 border-b border-line">
          <Search size={18} strokeWidth={1.75} className="text-ink-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Nome, CPF, telefone ou cliente…"
            className="flex-1 min-w-0 h-full outline-none text-base bg-transparent text-ink-900 placeholder:text-ink-400"
            aria-label="Buscar pessoa, CPF, telefone ou cliente"
            autoComplete="off"
            enterKeyHint="search"
          />
          {query && (
            <button onClick={() => { setQuery(''); inputRef.current?.focus() }} className="btn-icon shrink-0" aria-label="Limpar">
              <X size={16} strokeWidth={1.75} />
            </button>
          )}
          <button onClick={onClose} className="sm:hidden btn-ghost h-10 text-primary-700 font-semibold">Fechar</button>
          <kbd className="hidden sm:inline-flex items-center h-6 px-1.5 mr-2 rounded border border-line text-[11px] font-mono text-ink-400">Esc</kbd>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain">
          {!query.trim() ? (
            <div className="py-4 space-y-5">
              {recentes.length > 0 && (
                <div>
                  <p className="lbl px-4 mb-1 flex items-center gap-1.5"><Clock size={12} strokeWidth={1.75} />Abertos recentemente</p>
                  <div>
                    {recentes.map((r, i) => <Linha key={`${r.type}-${r.id}`} r={r} i={i} />)}
                  </div>
                </div>
              )}
              <div className="px-4">
                <p className="lbl mb-2">Ir para</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {ATALHOS.map(a => (
                    <button key={a.path} onClick={() => { navigate(a.path); onClose() }}
                      className="flex items-center gap-2 h-11 px-3 rounded-lg border border-line bg-white text-sm font-medium text-ink-800 hover:border-line-strong hover:bg-ink-50 transition-colors">
                      <a.icon size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" /><span className="truncate">{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <p className="hidden sm:block px-4 text-xs text-ink-400 text-center">
                <kbd className="px-1.5 py-0.5 rounded border border-line font-mono text-[11px]">Ctrl K</kbd> abre esta busca de qualquer tela
              </p>
            </div>
          ) : (
            <div className="py-1">
              {results.map((r, i) => <Linha key={`${r.type}-${r.id}`} r={r} i={i} />)}
              {loading && <div className="px-4 py-3 text-sm text-ink-400">Buscando candidatos…</div>}
              {!loading && results.length === 0 && (
                <div className="empty-state">
                  <p className="empty-title">Nada encontrado</p>
                  <p className="empty-text">Tente parte do nome, o CPF ou o nome do cliente.</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
