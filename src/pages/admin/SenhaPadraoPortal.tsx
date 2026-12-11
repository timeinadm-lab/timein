import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Eye, EyeOff } from 'lucide-react'
import toast from 'react-hot-toast'
import { supabase } from '../../lib/supabase'
import { formatDate } from '../../lib/utils'
import { confirmar } from '../../components/ui/ConfirmDialog'
import { Secao, Pill } from '../../components/ui/kit'

/**
 * Senha padrão do portal da nutricionista (migração 054). Quem não tem senha
 * própria entra com ela. Guardada só como hash no banco — por isso a tela não
 * consegue mostrar a senha atual, só se ela está definida.
 */
export default function SenhaPadraoPortal() {
  const qc = useQueryClient()
  const [senha, setSenha] = useState('')
  const [confirma, setConfirma] = useState('')
  const [ver, setVer] = useState(false)
  const [aplicarATodos, setAplicarATodos] = useState(false) // desmarcado: as nutris trocam a própria senha (069)

  const { data: status, error: erroStatus } = useQuery({
    queryKey: ['senha-padrao-portal'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('rh_senha_padrao_status')
      if (error) throw error
      return data as { definida: boolean; atualizada_em: string | null; com_senha_propria: number } | null
    },
    retry: false,
  })

  const salvar = useMutation({
    mutationFn: async () => {
      const s = senha.trim()
      if (s.length < 6) throw new Error('A senha precisa de pelo menos 6 caracteres')
      if (s !== confirma.trim()) throw new Error('As duas senhas não são iguais')
      const ok = await confirmar({
        titulo: status?.definida ? 'Trocar a senha padrão do portal?' : 'Definir a senha padrão do portal?',
        texto: aplicarATodos
          ? `Todas as nutricionistas vão entrar com a senha nova.${(status?.com_senha_propria ?? 0) > 0 ? ` As ${status!.com_senha_propria} senhas próprias existentes deixam de valer.` : ''} Quem estiver com o portal aberto vai precisar entrar de novo.`
          : 'Vale para quem não tem senha própria. Quem tem senha própria continua com ela.',
        confirmar: 'Salvar senha',
      })
      if (!ok) return false
      const { data, error } = await supabase.rpc('rh_definir_senha_padrao', { p_pin: s, p_aplicar_a_todos: aplicarATodos })
      if (error) throw error
      return data
    },
    onSuccess: (res) => {
      if (res === false) return
      toast.success('Senha padrão do portal salva')
      setSenha(''); setConfirma('')
      qc.invalidateQueries({ queryKey: ['senha-padrao-portal'] })
      qc.invalidateQueries({ queryKey: ['portal-tem-senha'] })
      qc.invalidateQueries({ queryKey: ['portal-tipo-senha'] })
    },
    onError: (e: Error) => toast.error(/rh_definir_senha_padrao|function/i.test(e.message)
      ? 'Falta rodar a migração 054 no Supabase.'
      : e.message),
  })

  // Repaginação 12/2026: configuração de vez em quando, então fica recolhida
  // (abre sozinha só se a senha padrão ainda não existe ou falta a migração).
  return (
    <Secao
      titulo={<span className="inline-flex items-center gap-2"><KeyRound size={16} strokeWidth={1.75} className="text-ink-400" />Senha padrão do portal</span>}
      resumo={status?.definida ? <Pill tom="done">Definida</Pill> : status ? <Pill tom="attention">Não definida</Pill> : null}
      aberta={!!erroStatus || status?.definida === false}
    >
      <div className="space-y-4">
        <p className="text-[13px] text-ink-500">
          A senha que as nutricionistas usam para entrar no portal (CPF + senha).
          Para dar uma senha diferente a uma pessoa, use a ficha dela, aba Portal.
        </p>

        {erroStatus ? (
          <p className="notice">Falta rodar a migração 054 no Supabase para usar a senha padrão.</p>
        ) : status && (
          <p className="text-[13px] text-ink-700">
            {status.definida
              ? <>Última troca em <span className="stamp">{status.atualizada_em ? formatDate(status.atualizada_em.slice(0, 10)) : '—'}</span>. </>
              : <>Ainda não há senha padrão. </>}
            {status.com_senha_propria > 0
              ? `${status.com_senha_propria} pessoa${status.com_senha_propria > 1 ? 's têm' : ' tem'} senha própria.`
              : 'Ninguém tem senha própria: todas usam a padrão.'}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="senha-padrao">{status?.definida ? 'Nova senha padrão' : 'Senha padrão'}</label>
            <div className="relative">
              <input id="senha-padrao" type={ver ? 'text' : 'password'} className="input pr-11" autoComplete="new-password"
                value={senha} onChange={e => setSenha(e.target.value)} placeholder="Mínimo 6 caracteres" />
              <button type="button" onClick={() => setVer(v => !v)}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 inline-flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-700"
                aria-label={ver ? 'Esconder senha' : 'Mostrar senha'} tabIndex={-1}>
                {ver ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
              </button>
            </div>
          </div>
          <div>
            <label className="label" htmlFor="senha-padrao-repete">Repita a senha</label>
            <input id="senha-padrao-repete" type={ver ? 'text' : 'password'} className="input" autoComplete="new-password"
              value={confirma} onChange={e => setConfirma(e.target.value)} />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <label className="flex items-start gap-2 text-sm text-ink-700 cursor-pointer select-none">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-ink-300 text-primary-700 focus:ring-primary-600"
              checked={aplicarATodos} onChange={e => setAplicarATodos(e.target.checked)} />
            <span>
              Aplicar a todas
              <span className="block text-xs text-ink-500">Quem tinha senha própria passa a usar a padrão.</span>
            </span>
          </label>
          <button className="btn-primary shrink-0" disabled={salvar.isPending || !senha || !confirma} onClick={() => salvar.mutate()}>
            {salvar.isPending ? 'Salvando…' : status?.definida ? 'Trocar senha padrão' : 'Definir senha padrão'}
          </button>
        </div>
      </div>
    </Secao>
  )
}
