import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

/**
 * Janela de confirmação do próprio sistema. Substitui o window.confirm do
 * navegador — no celular aquela caixinha cinza parecia erro ou golpe, e não
 * dava para dizer o que cada botão fazia.
 *
 *   if (await confirmar({ titulo: 'Excluir registro?', perigo: true })) ...
 */
type Opcoes = {
  titulo: string
  texto?: string
  confirmar?: string
  cancelar?: string
  perigo?: boolean
}

type Pedido = Opcoes & { responder: (ok: boolean) => void }

let abrir: ((p: Pedido) => void) | null = null

export function confirmar(opcoes: Opcoes | string): Promise<boolean> {
  const o = typeof opcoes === 'string' ? { titulo: opcoes } : opcoes
  // Se a janela ainda não estiver montada, não trava a ação: cai no do navegador
  if (!abrir) return Promise.resolve(window.confirm([o.titulo, o.texto].filter(Boolean).join('\n\n')))
  return new Promise(resolve => abrir!({ ...o, responder: resolve }))
}

export function ConfirmHost() {
  const [pedido, setPedido] = useState<Pedido | null>(null)

  useEffect(() => {
    abrir = setPedido
    return () => { abrir = null }
  }, [])

  useEffect(() => {
    if (!pedido) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fechar(false)
      if (e.key === 'Enter') fechar(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!pedido) return null

  function fechar(ok: boolean) {
    pedido?.responder(ok)
    setPedido(null)
  }

  // Repaginação 12/2026: sem quadrado colorido atrás do ícone; o vermelho só
  // aparece quando a ação apaga algo. Botões à direita, o principal por último.
  return (
    <div className="modal-overlay z-[70]" onClick={() => fechar(false)}>
      <div className="modal-box max-w-sm space-y-5" role="alertdialog" aria-modal="true" aria-labelledby="confirmar-titulo"
        onClick={e => e.stopPropagation()}>
        <div className="space-y-1.5">
          <h3 id="confirmar-titulo" className="flex items-start gap-2 text-base font-semibold leading-snug text-ink-900">
            {pedido.perigo && <AlertTriangle size={18} strokeWidth={1.75} className="text-red-600 shrink-0 mt-0.5" aria-hidden />}
            <span>{pedido.titulo}</span>
          </h3>
          {pedido.texto && <p className="text-sm text-ink-500 whitespace-pre-line">{pedido.texto}</p>}
        </div>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button className="btn-secondary" onClick={() => fechar(false)}>{pedido.cancelar || 'Cancelar'}</button>
          <button
            autoFocus
            className={pedido.perigo ? 'btn-danger' : 'btn-primary'}
            onClick={() => fechar(true)}
          >
            {pedido.confirmar || (pedido.perigo ? 'Excluir' : 'Confirmar')}
          </button>
        </div>
      </div>
    </div>
  )
}
