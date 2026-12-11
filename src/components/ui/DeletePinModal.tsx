import { useState } from 'react'
import { ShieldAlert, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import toast from 'react-hot-toast'

/**
 * Modal de confirmação por PIN para ações destrutivas (apagar vaga/colaborador/cliente).
 * O PIN é definido pelo chefe em Usuários e validado no servidor (verify_delete_pin).
 * Só chama onConfirmed() quando o PIN está correto.
 */
export default function DeletePinModal({
  open,
  title,
  description,
  confirmLabel = 'Excluir',
  onConfirmed,
  onClose,
}: {
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  onConfirmed: () => void | Promise<void>
  onClose: () => void
}) {
  const [pin, setPin] = useState('')
  const [checking, setChecking] = useState(false)
  if (!open) return null

  const submit = async () => {
    if (!pin.trim() || checking) return
    setChecking(true)
    try {
      const { data, error } = await supabase.rpc('verify_delete_pin', { p_pin: pin })
      if (error) { toast.error(error.message); return }
      if (!data) { toast.error('PIN incorreto. Solicite o PIN ao chefe.'); return }
      setPin('')
      await onConfirmed()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setChecking(false)
    }
  }

  return (
    // Repaginação 12/2026: mesma forma da janela de confirmação (título, campo,
    // botões à direita); sem quadrado colorido atrás do ícone.
    <div className="modal-overlay z-[60]">
      <div className="modal-box max-w-sm space-y-5" role="dialog" aria-modal="true" aria-labelledby="pin-titulo">
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0 space-y-1.5">
            <h3 id="pin-titulo" className="flex items-start gap-2 text-base font-semibold leading-snug text-ink-900">
              <ShieldAlert size={18} strokeWidth={1.75} className="text-red-600 shrink-0 mt-0.5" aria-hidden />
              <span>{title}</span>
            </h3>
            {description && <p className="text-sm text-ink-500">{description}</p>}
          </div>
          <button onClick={onClose} className="btn-icon -mr-2 -mt-2 shrink-0" aria-label="Fechar"><X size={18} strokeWidth={1.75} /></button>
        </div>
        <div>
          <label className="label" htmlFor="pin-exclusao">PIN de exclusão</label>
          <input
            id="pin-exclusao"
            type="password"
            inputMode="numeric"
            autoFocus
            className="input text-center text-lg tracking-widest"
            placeholder="••••"
            value={pin}
            onChange={e => setPin(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') submit() }}
          />
          <p className="hint">Esta ação não pode ser desfeita. O PIN é definido pelo chefe em Usuários.</p>
        </div>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Cancelar</button>
          <button className="btn-danger" disabled={!pin.trim() || checking} onClick={submit}>
            {checking ? 'Verificando…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
