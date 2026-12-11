import { useEffect, useState } from 'react'
import { Smartphone, X, Share, PlusSquare, MoreVertical, ChevronRight } from 'lucide-react'

type Convite = { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

// Já está aberto como app (atalho na tela de início)?
export const abertoComoApp = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

/**
 * "Instalar no celular": coloca o portal na tela de início como um app.
 * Android (Chrome) instala direto pelo convite do navegador; no iPhone não
 * existe esse convite, então mostra o passo a passo do Safari.
 */
export default function InstalarPortal({ variante = 'link' }: { variante?: 'link' | 'cartao' }) {
  const [ajuda, setAjuda] = useState(false)
  // Garante o atalho do PORTAL mesmo quando chegou aqui navegando de outra tela
  useEffect(() => {
    document.querySelector('link[rel=manifest]')?.setAttribute('href', '/manifest-portal.webmanifest')
    document.querySelector('meta[name=apple-mobile-web-app-title]')?.setAttribute('content', 'Portal TIN')
  }, [])
  if (abertoComoApp()) return null
  const iphone = /iphone|ipad|ipod/i.test(navigator.userAgent)

  const instalar = async () => {
    const convite = (window as { __convitePortal?: Convite }).__convitePortal
    if (convite) {
      await convite.prompt()
      await convite.userChoice.catch(() => null)
      ;(window as { __convitePortal?: Convite }).__convitePortal = undefined
      return
    }
    setAjuda(true)
  }

  return (
    <>
      {variante === 'cartao' ? (
        <button type="button" onClick={instalar}
          className="card card-interactive w-full min-h-[60px] px-4 py-3 flex items-center gap-3 text-left">
          <Smartphone size={18} strokeWidth={1.75} className="text-ink-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink-900">Instalar no celular</span>
            <span className="block text-[13px] text-ink-500">Deixe o portal na tela de início, como um app.</span>
          </span>
          <ChevronRight size={16} strokeWidth={1.75} className="text-ink-400 shrink-0" />
        </button>
      ) : (
        <button type="button" onClick={instalar}
          className="btn-ghost w-full h-11 text-primary-700 hover:text-primary-800">
          <Smartphone size={16} strokeWidth={1.75} /> Instalar no celular
        </button>
      )}

      {ajuda && (
        <div className="modal-overlay" onClick={() => setAjuda(false)}>
          <div className="modal-box max-w-sm space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <h3 className="section-title">Instalar no celular</h3>
              <button type="button" onClick={() => setAjuda(false)} aria-label="Fechar" className="btn-icon w-11 h-11 -mr-2.5 -mt-2.5 shrink-0"><X size={20} strokeWidth={1.75} /></button>
            </div>
            {iphone ? (
              <ol className="space-y-3 text-sm text-ink-700">
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">1</span><span>Abra o portal no <strong>Safari</strong>.</span></li>
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">2</span><span className="flex items-center gap-1 flex-wrap">Toque em <Share size={16} strokeWidth={1.75} className="text-ink-900" /> <strong>Compartilhar</strong> (na barra de baixo).</span></li>
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">3</span><span className="flex items-center gap-1 flex-wrap">Escolha <PlusSquare size={16} strokeWidth={1.75} className="text-ink-900" /> <strong>Adicionar à Tela de Início</strong> e toque em <strong>Adicionar</strong>.</span></li>
              </ol>
            ) : (
              <ol className="space-y-3 text-sm text-ink-700">
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">1</span><span>Abra o portal no <strong>Chrome</strong>.</span></li>
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">2</span><span className="flex items-center gap-1 flex-wrap">Toque em <MoreVertical size={16} strokeWidth={1.75} className="text-ink-900" /> (canto de cima).</span></li>
                <li className="flex gap-3"><span className="stamp stamp-plain text-ink-900">3</span><span>Escolha <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.</span></li>
              </ol>
            )}
            <p className="text-[13px] text-ink-500">Pronto: o ícone <strong>Portal TIN</strong> fica na tela de início e abre direto no portal.</p>
            <button type="button" className="btn-primary w-full h-12" onClick={() => setAjuda(false)}>Entendi</button>
          </div>
        </div>
      )}
    </>
  )
}
