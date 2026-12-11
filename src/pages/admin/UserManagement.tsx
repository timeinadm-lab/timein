import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Edit, Key, Plus, Check, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { getInitials } from '../../lib/utils'
import { SkeletonRows } from '../../components/ui/Skeleton'
import { PageHeader, Secao, Pill } from '../../components/ui/kit'
import toast from 'react-hot-toast'
import { confirmar } from '../../components/ui/ConfirmDialog'
import SenhaPadraoPortal from './SenhaPadraoPortal'

export default function UserManagement() {
  const { user: currentUser, role } = useAuth()
  const qc = useQueryClient()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editRole, setEditRole] = useState<'chefe' | 'recrutador' | 'contabilidade'>('recrutador')
  const [showNewForm, setShowNewForm] = useState(false)
  const [pinValue, setPinValue] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')

  const { data: hasDeletePin } = useQuery({
    queryKey: ['has-delete-pin'],
    queryFn: async () => {
      const { data } = await supabase.rpc('has_delete_pin')
      return !!data
    },
    enabled: role === 'chefe',
  })

  const setDeletePin = useMutation({
    mutationFn: async () => {
      if (pinValue.length < 4) throw new Error('O PIN precisa de pelo menos 4 dígitos')
      if (pinValue !== pinConfirm) throw new Error('Os PINs não coincidem')
      const { error } = await supabase.rpc('set_delete_pin', { p_pin: pinValue })
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('PIN de exclusão definido!')
      qc.invalidateQueries({ queryKey: ['has-delete-pin'] })
      setPinValue(''); setPinConfirm('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const { data: users, isLoading } = useQuery({
    queryKey: ['user-profiles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('*').order('full_name')
      if (error) throw error
      return data || []
    },
  })

  const updateRole = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: 'chefe' | 'recrutador' | 'contabilidade' }) => {
      const { error } = await supabase.from('user_profiles').update({ role }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      toast.success('Role atualizado!')
      qc.invalidateQueries({ queryKey: ['user-profiles'] })
      setEditingId(null)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // Liberar/bloquear o acesso de uma conta (migração 077)
  const mudarAcesso = useMutation({
    mutationFn: async ({ id, liberar }: { id: string; liberar: boolean }) => {
      const { error } = await supabase.from('user_profiles').update({ acesso_liberado: liberar }).eq('id', id)
      if (error) throw error
    },
    onSuccess: (_d, v) => {
      toast.success(v.liberar ? 'Acesso liberado' : 'Acesso bloqueado')
      qc.invalidateQueries({ queryKey: ['user-profiles'] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const resetPassword = async (email: string) => {
    if (!(await confirmar({ titulo: 'Enviar link de redefinição de senha?', texto: `Vai para ${email}.`, confirmar: 'Enviar' }))) return
    const { error } = await supabase.auth.resetPasswordForEmail(email)
    if (error) toast.error(error.message)
    else toast.success('Link enviado!')
  }

  const nomePapel = (r: string) => (r === 'contabilidade' ? 'Contabilidade' : r === 'chefe' ? 'Chefe' : 'Recrutador')

  // Repaginação 12/2026: a lista de pessoas é a área principal (tabela que
  // vira cartões no celular). PIN e senha do portal são configurações de vez em
  // quando: ficam recolhidas embaixo e só abrem sozinhas se faltar definir.
  return (
    <div className="space-y-5">
      <PageHeader
        title="Usuários"
        actions={<button onClick={() => setShowNewForm(true)} className="btn-primary"><Plus size={16} strokeWidth={1.75} />Novo usuário</button>}
      />

      {showNewForm && (
        <section className="card">
          <div className="card-head">
            <h2 className="section-title">Novo usuário</h2>
            <button className="btn-icon -my-1 -mr-2" onClick={() => setShowNewForm(false)} aria-label="Fechar"><X size={16} strokeWidth={1.75} /></button>
          </div>
          <div className="p-4 md:p-5 space-y-3">
            <p className="text-sm text-ink-600">Por segurança, o cadastro aberto do site fica desligado. Para criar uma conta da equipe:</p>
            <ol className="text-sm text-ink-700 list-decimal pl-5 space-y-1.5">
              <li>No Supabase, abra <b>Authentication → Users</b> e clique em <b>Add user → Create new user</b>.</li>
              <li>Coloque o e-mail e a senha e marque <b>Auto Confirm User</b>.</li>
              <li>Volte aqui: a pessoa aparece como <b>Bloqueada</b>. Escolha o papel e toque em <b>Liberar</b>.</li>
            </ol>
          </div>
        </section>
      )}

      {isLoading ? (
        <SkeletonRows count={4} />
      ) : (
        <div className="card overflow-hidden">
          <table className="rtable">
            <thead>
              <tr>
                <th>Pessoa</th>
                <th>Papel</th>
                <th className="actions"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {users?.map(u => {
                const isCurrent = u.id === currentUser?.id
                const bloqueado = u.acesso_liberado === false
                return (
                  <tr key={u.id} className={isCurrent ? 'row-muted' : undefined}>
                    <td>
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-9 h-9 rounded-full bg-ink-100 flex items-center justify-center text-[13px] font-semibold text-ink-600 shrink-0">
                          {getInitials(u.full_name)}
                        </span>
                        <span className="min-w-0 text-left">
                          <span className="block font-semibold text-ink-900 truncate">
                            {u.full_name} {isCurrent && <span className="text-xs font-normal text-ink-400">(você)</span>}
                          </span>
                          <span className="block text-[13px] font-normal text-ink-500 truncate">{u.email}</span>
                        </span>
                      </div>
                    </td>
                    <td data-label="Papel">
                      {editingId === u.id ? (
                        <div className="flex items-center gap-1">
                          <select className="input text-sm w-40" aria-label="Papel" value={editRole} onChange={e => setEditRole(e.target.value as 'chefe' | 'recrutador' | 'contabilidade')}>
                            <option value="recrutador">Recrutador</option>
                            <option value="chefe">Chefe</option>
                            <option value="contabilidade">Contabilidade</option>
                          </select>
                          <button onClick={() => updateRole.mutate({ id: u.id, role: editRole })} className="btn-icon text-primary-700" aria-label="Salvar papel"><Check size={16} strokeWidth={1.75} /></button>
                          <button onClick={() => setEditingId(null)} className="btn-icon" aria-label="Cancelar"><X size={16} strokeWidth={1.75} /></button>
                        </div>
                      ) : (
                        <span className="inline-flex flex-wrap items-center justify-end md:justify-start gap-x-3 gap-y-1">
                          <span className="text-ink-700">{nomePapel(u.role)}</span>
                          {bloqueado && <Pill tom="attention">Bloqueado</Pill>}
                        </span>
                      )}
                    </td>
                    <td className="actions">
                      {editingId !== u.id && !isCurrent && (
                        <div className="flex items-center justify-end gap-1 ml-auto">
                          {u.acesso_liberado !== undefined && (
                            <button onClick={async () => {
                              const liberar = u.acesso_liberado === false
                              if (!liberar && !(await confirmar({ titulo: `Bloquear o acesso de ${u.full_name}?`, texto: 'A pessoa não verá mais nada no sistema até ser liberada de novo.', confirmar: 'Bloquear' }))) return
                              mudarAcesso.mutate({ id: u.id, liberar })
                            }} className={bloqueado ? 'btn-primary btn-sm' : 'btn-ghost btn-sm'}>
                              {bloqueado ? 'Liberar' : 'Bloquear'}
                            </button>
                          )}
                          <button onClick={() => { setEditingId(u.id); setEditRole(u.role) }} className="btn-icon" aria-label="Mudar papel" title="Mudar papel"><Edit size={16} strokeWidth={1.75} /></button>
                          <button onClick={() => resetPassword(u.email)} className="btn-icon" aria-label="Enviar link de redefinição de senha" title="Enviar link de redefinição de senha"><Key size={16} strokeWidth={1.75} /></button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* PIN de exclusão — só o chefe define */}
      {role === 'chefe' && (
        <Secao
          titulo={<span className="inline-flex items-center gap-2"><Key size={16} strokeWidth={1.75} className="text-ink-400" />PIN de exclusão</span>}
          resumo={hasDeletePin === undefined ? null : hasDeletePin ? <Pill tom="done">Ativo</Pill> : <Pill tom="attention">Não definido</Pill>}
          aberta={hasDeletePin === false}
        >
          <div className="space-y-4">
            <p className="text-[13px] text-ink-500">
              {hasDeletePin
                ? 'Um PIN já está configurado. Defina abaixo para trocá-lo.'
                : 'Nenhum PIN definido ainda. Apagar colaborador ou cliente exige este PIN.'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="pin-novo">Novo PIN (mín. 4 dígitos)</label>
                <input id="pin-novo" type="password" inputMode="numeric" className="input" placeholder="••••" value={pinValue} onChange={e => setPinValue(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="pin-confirma">Confirmar PIN</label>
                <input id="pin-confirma" type="password" inputMode="numeric" className="input" placeholder="••••" value={pinConfirm} onChange={e => setPinConfirm(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-xs text-ink-500">Só você (chefe) consegue definir. Os recrutadores precisam dele para apagar registros.</p>
              <button className="btn-primary shrink-0" disabled={setDeletePin.isPending || !pinValue || !pinConfirm} onClick={() => setDeletePin.mutate()}>
                {setDeletePin.isPending ? 'Salvando…' : hasDeletePin ? 'Trocar PIN' : 'Definir PIN'}
              </button>
            </div>
          </div>
        </Secao>
      )}

      {/* Senha padrão do portal da nutricionista — só o chefe */}
      {role === 'chefe' && <SenhaPadraoPortal />}
    </div>
  )
}
