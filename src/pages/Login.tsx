import { useState, FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { isConfigured } from '../lib/supabase'
import toast from 'react-hot-toast'

export default function Login() {
  const { signIn } = useAuth()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setLoading(true)
    const { error } = await signIn(email, password)
    setLoading(false)
    if (error) {
      toast.error('E-mail ou senha incorretos. Confira e tente novamente.')
    } else {
      navigate('/')
    }
  }

  return (
    // Repaginação 12/2026: tela inteira no verde da marca, com o cartão de
    // entrada no meio. Antes eram duas metades e, no celular, a metade de baixo
    // sobrava vazia. Agora computador e celular têm a mesma cara: marca em cima,
    // formulário num cartão branco, acesso ao portal logo abaixo.
    <div className="min-h-[100dvh] bg-primary-800 flex flex-col items-center justify-center px-4 py-8 sm:py-12"
      style={{
        paddingTop: 'max(2rem, env(safe-area-inset-top))',
        paddingBottom: 'max(2rem, env(safe-area-inset-bottom))',
      }}>
      <main className="w-full max-w-[380px]">
        <div className="flex flex-col items-center text-center mb-7">
          <img src="/logo.svg" alt="" className="w-14 h-14" />
          <h1 className="mt-4 text-[26px] leading-8 font-semibold tracking-tight text-white">TIN</h1>
          <p className="mt-1 text-sm text-primary-300">Gestão de pessoas para nutrição</p>
        </div>

        <div className="bg-white rounded-xl p-6 sm:p-7">
          <h2 className="section-title text-[17px] leading-6">Entrar</h2>
          <p className="mt-0.5 text-[13px] text-ink-500">Use o e-mail e a senha do sistema.</p>

          {!isConfigured && (
            <div className="notice mt-5">
              <span>
                <strong>Atenção:</strong> As variáveis de ambiente <code>VITE_SUPABASE_URL</code> e{' '}
                <code>VITE_SUPABASE_ANON_KEY</code> não estão configuradas. Copie{' '}
                <code>.env.example</code> para <code>.env</code> e preencha com suas credenciais do Supabase.
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label className="label" htmlFor="login-email">E-mail</label>
              <input
                id="login-email"
                type="email"
                className="input !text-base h-11"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
                autoFocus
                autoComplete="email"
                placeholder="seu@email.com"
              />
            </div>
            <div>
              <label className="label" htmlFor="login-senha">Senha</label>
              <div className="relative">
                <input
                  id="login-senha"
                  type={showPassword ? 'text' : 'password'}
                  className="input !text-base h-11 pr-12"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(p => !p)}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 inline-flex items-center justify-center rounded-lg text-ink-400 hover:text-ink-700 transition-colors"
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={18} strokeWidth={1.75} /> : <Eye size={18} strokeWidth={1.75} />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              className="btn-primary w-full !h-11 !text-[15px]"
              disabled={loading}
            >
              {loading ? 'Entrando...' : 'Entrar'}
            </button>
          </form>
        </div>

        {/* Recarrega a página de propósito: assim o atalho do celular passa a ser o do portal */}
        <button type="button" onClick={() => window.location.assign('/portal')}
          className="mt-4 w-full h-11 rounded-lg border border-white/15 text-sm font-medium text-primary-100 hover:bg-white/5 hover:border-white/25 transition-colors focus-visible:outline-white">
          Sou nutricionista — entrar no portal
        </button>

        <p className="mt-8 text-center text-xs text-primary-300">Time IN</p>
      </main>
    </div>
  )
}
