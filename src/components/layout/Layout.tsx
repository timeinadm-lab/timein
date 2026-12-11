import { useState, useEffect } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { Menu, Search } from 'lucide-react'
import Sidebar from './Sidebar'
import GlobalSearch from '../ui/GlobalSearch'
import AvisosSino from './AvisosSino'
import { TelaComErro } from '../TelaComErro'
import { useRelatoriosAutomaticos } from './useRelatoriosAutomaticos'

export default function Layout() {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const location = useLocation()
  useRelatoriosAutomaticos()

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      }
      if (e.key === 'Escape') setSearchOpen(false)
    }
    // Qualquer tela pode abrir a busca (ex.: o campo do Dashboard)
    const abrirBusca = () => setSearchOpen(true)
    window.addEventListener('keydown', handler)
    window.addEventListener('tin:buscar', abrirBusca)
    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('tin:buscar', abrirBusca)
    }
  }, [])

  // Fecha o drawer ao navegar
  useEffect(() => { setMobileOpen(false) }, [location.pathname])

  // No celular a PÁGINA rola (mantém a inércia natural do dedo no iOS).
  // No desktop, o container interno rola e o menu fica fixo.
  return (
    <div className="flex min-h-screen md:h-screen md:overflow-hidden">
      <Sidebar
        collapsed={collapsed}
        onCollapse={setCollapsed}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
      />
      <div className="flex-1 flex flex-col min-w-0 md:overflow-hidden">
        {/* Topo no celular: menu, busca sempre à vista e o sino */}
        <div className="flex md:hidden items-center gap-2 px-3 py-2.5 bg-ground/95 backdrop-blur border-b border-line flex-shrink-0 sticky top-0 z-20"
          style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}>
          <button onClick={() => setMobileOpen(true)}
            className="p-2.5 rounded-lg bg-primary-800 text-white shrink-0"
            aria-label="Abrir menu">
            <Menu size={20} />
          </button>
          {/* Busca sempre à vista: antes era um ícone pequeno no canto, e achar
              uma pessoa exigia abrir o menu e rolar a lista inteira */}
          <button
            onClick={() => setSearchOpen(true)}
            className="flex-1 min-w-0 flex items-center gap-2 px-3 h-11 rounded-lg bg-white border border-line text-ink-400 text-sm"
            aria-label="Buscar"
          >
            <Search size={16} className="shrink-0" />
            <span className="truncate">Buscar pessoa, cliente…</span>
          </button>
          <AvisosSino />
        </div>

        {/* Topo no computador: busca + sino */}
        <div className="hidden md:flex items-center gap-3 px-6 h-14 bg-ground/95 backdrop-blur border-b border-line flex-shrink-0 sticky top-0 z-20">
          <button
            onClick={() => setSearchOpen(true)}
            className="flex items-center gap-2 px-3 h-9 rounded-lg bg-white border border-line text-sm text-ink-400 hover:border-line-strong transition-colors w-80"
          >
            <Search size={14} />
            <span>Buscar pessoa, CPF, cliente…</span>
            <kbd className="ml-auto text-[11px] text-ink-400 px-1.5 py-0.5 rounded border border-line font-mono">Ctrl K</kbd>
          </button>
          <div className="ml-auto">
            <AvisosSino />
          </div>
        </div>

        {/* Sem barra inferior: menu único no topo. Rodapé só respeita a área
            segura do iPhone (a faixa de gestos), sem roubar espaço da tela. */}
        <main className="flex-1 md:overflow-y-auto overflow-x-hidden px-4 pt-5 md:px-8 md:pt-7"
          style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
          <div className="min-w-0 w-full max-w-7xl mx-auto">
            <TelaComErro chave={location.pathname}><Outlet /></TelaComErro>
          </div>
        </main>
      </div>

      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  )
}
