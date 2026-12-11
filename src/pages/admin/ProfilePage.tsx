import { useState, useRef, useEffect } from 'react'
import { User, Lock, Eye, EyeOff, Camera } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { SignedImage } from '../../components/ui/SignedFile'
import { PageHeader, Cartao } from '../../components/ui/kit'
import toast from 'react-hot-toast'

export default function ProfilePage() {
  const { profile, role, isContabilidade, refreshProfile } = useAuth()
  const [showPass, setShowPass] = useState(false)
  const [form, setForm] = useState({ newPass: '', confirm: '' })
  const [saving, setSaving] = useState(false)

  const [name, setName] = useState('')
  const [savingName, setSavingName] = useState(false)
  const [uploading, setUploading] = useState(false)
  const photoRef = useRef<HTMLInputElement>(null)

  // O perfil chega depois do primeiro render — só então dá pra preencher o campo
  useEffect(() => { setName(profile?.full_name || '') }, [profile?.full_name])

  const nameChanged = name.trim() !== (profile?.full_name || '') && !!name.trim()

  const handleSaveName = async () => {
    if (!profile?.id || !nameChanged) return
    setSavingName(true)
    const { error } = await supabase.from('user_profiles')
      .update({ full_name: name.trim() }).eq('id', profile.id)
    setSavingName(false)
    if (error) { toast.error(error.message); return }
    await refreshProfile()
    toast.success('Nome atualizado!')
  }

  const handlePhoto = async (file: File) => {
    if (!profile?.id) return
    if (!file.type.startsWith('image/')) { toast.error('Apenas imagens'); return }
    if (file.size > 5_000_000) { toast.error('Máximo 5MB'); return }
    setUploading(true)
    const ext = file.name.split('.').pop()
    // Mesmo bucket e padrão de caminho usado na foto do colaborador
    const path = `perfil-${profile.id}-${Date.now()}.${ext}`
    const { error: upErr } = await supabase.storage
      .from('fotos de funcionários').upload(path, file, { upsert: true })
    if (upErr) { toast.error('Erro no upload da foto'); setUploading(false); return }
    const { error } = await supabase.from('user_profiles')
      .update({ photo_url: path }).eq('id', profile.id)
    setUploading(false)
    if (error) { toast.error(error.message); return }
    await refreshProfile()
    toast.success('Foto atualizada!')
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (form.newPass.length < 6) { toast.error('A senha deve ter no mínimo 6 caracteres.'); return }
    if (form.newPass !== form.confirm) { toast.error('As senhas não coincidem.'); return }
    setSaving(true)
    try {
      const { error } = await supabase.auth.updateUser({ password: form.newPass })
      if (error) throw error
      toast.success('Senha alterada com sucesso!')
      setForm({ newPass: '', confirm: '' })
    } catch (err: unknown) {
      toast.error((err as Error).message || 'Erro ao alterar senha.')
    } finally {
      setSaving(false)
    }
  }

  const photo = profile?.photo_url

  // Repaginação 12/2026: PageHeader, foto + nome num cartão e a troca de senha
  // em outro, com o botão à direita como no resto do sistema.
  return (
    <div className="space-y-5 max-w-xl">
      <PageHeader title="Meu perfil" />

      {/* Foto + nome */}
      <Cartao>
        <div className="space-y-5">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => photoRef.current?.click()}
              disabled={uploading}
              className="relative w-16 h-16 rounded-full overflow-hidden flex-shrink-0 group border border-line disabled:opacity-60"
              title="Trocar foto"
              aria-label={photo ? 'Trocar foto' : 'Adicionar foto'}
            >
              {photo ? (
                <SignedImage value={photo} bucket="fotos de funcionários" alt={profile?.full_name || 'foto'}
                  className="w-full h-full object-cover" />
              ) : (
                <span className="w-full h-full bg-ink-100 flex items-center justify-center text-ink-400">
                  <User size={26} strokeWidth={1.75} />
                </span>
              )}
              <span className="absolute inset-0 bg-black/45 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <Camera size={18} strokeWidth={1.75} className="text-white" />
              </span>
            </button>
            <input ref={photoRef} type="file" accept="image/*" className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) handlePhoto(f); e.target.value = '' }} />

            <div className="min-w-0 space-y-0.5">
              <p className="text-sm text-ink-900 truncate">{profile?.email || '—'}</p>
              <p className="text-[13px] text-ink-500">
                {isContabilidade ? 'Contabilidade' : role === 'chefe' ? 'Chefe' : 'Recrutador'}
              </p>
              <button type="button" onClick={() => photoRef.current?.click()} disabled={uploading}
                className="link-action disabled:opacity-60">
                {uploading ? 'Enviando foto...' : photo ? 'Trocar foto' : 'Adicionar foto'}
              </button>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="perfil-nome">Seu nome</label>
            <div className="flex gap-2">
              <input
                id="perfil-nome"
                className="input"
                value={name}
                placeholder="Como você quer aparecer no sistema"
                onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && nameChanged) handleSaveName() }}
              />
              <button
                type="button"
                onClick={handleSaveName}
                disabled={!nameChanged || savingName}
                className="btn-primary flex-shrink-0"
              >
                {savingName ? '...' : 'Salvar'}
              </button>
            </div>
            <p className="hint">
              É este nome que aparece nos compromissos da agenda e como responsável.
            </p>
          </div>
        </div>
      </Cartao>

      {/* Alterar senha */}
      <Cartao titulo={<><Lock size={16} strokeWidth={1.75} className="text-ink-400" />Alterar senha</>}>
        <form onSubmit={handleChangePassword} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="perfil-senha">Nova senha</label>
              <div className="relative">
                <input
                  id="perfil-senha"
                  type={showPass ? 'text' : 'password'}
                  className="input pr-11"
                  placeholder="Mínimo 6 caracteres"
                  value={form.newPass}
                  onChange={e => setForm(f => ({ ...f, newPass: e.target.value }))}
                  required
                  minLength={6}
                  autoComplete="new-password"
                />
                <button type="button" onClick={() => setShowPass(v => !v)}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 inline-flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-700"
                  aria-label={showPass ? 'Esconder senha' : 'Mostrar senha'}>
                  {showPass ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
                </button>
              </div>
            </div>

            <div>
              <label className="label" htmlFor="perfil-senha-confirma">Confirmar nova senha</label>
              <input
                id="perfil-senha-confirma"
                type={showPass ? 'text' : 'password'}
                className="input"
                placeholder="Repita a nova senha"
                value={form.confirm}
                onChange={e => setForm(f => ({ ...f, confirm: e.target.value }))}
                required
                autoComplete="new-password"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" className="btn-primary w-full sm:w-auto" disabled={saving}>
              {saving ? 'Salvando...' : 'Salvar nova senha'}
            </button>
          </div>
        </form>
      </Cartao>
    </div>
  )
}
