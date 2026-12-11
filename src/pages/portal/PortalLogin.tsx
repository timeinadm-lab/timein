import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import toast from 'react-hot-toast'
import InstalarPortal from './InstalarPortal'

export default function PortalLogin() {
  const navigate = useNavigate()
  const [cpf, setCpf] = useState('')
  const [pin, setPin] = useState('')
  const [loading, setLoading] = useState(false)

  // Abriu pelo ícone e ainda está logada (sessão de 8h): vai direto pro Início
  useEffect(() => {
    const ts = Number(localStorage.getItem('portal_session_ts') || '0')
    if (localStorage.getItem('portal_token') && Date.now() - ts < 8 * 60 * 60 * 1000) navigate('/portal/home', { replace: true })
  }, [navigate])

  const handleLogin = async () => {
    if (!cpf.trim() || !pin.trim()) { toast.error('Preencha CPF e senha'); return }
    setLoading(true)
    try {
      // A senha é validada no servidor (função portal_login). O navegador nunca
      // lê a tabela de colaboradores nem recebe o PIN de ninguém.
      const { data, error } = await supabase.rpc('portal_login', { p_cpf: cpf.trim(), p_pin: pin })
      if (error) {
        // Bloqueio por tentativas vem como exceção do banco. Mostrar "Erro ao
        // acessar o portal" fazia a pessoa tentar de novo e prender ainda mais —
        // ela precisa saber que é só esperar, e o RH precisa saber que é isso.
        const travado = /tentativas/i.test(error.message || '')
        toast.error(
          travado
            ? 'Muitas tentativas erradas. Aguarde 15 minutos, ou peça ao RH para redefinir sua senha.'
            : 'Erro ao acessar o portal',
          { duration: travado ? 10000 : 4000 }
        )
        return
      }
      if (!data) { toast.error('CPF ou senha incorretos, ou colaborador inativo'); return }
      // Acesso existe, mas falta o contrato assinado. Mostra o motivo — antes
      // caía no "senha incorreta" e a pessoa ligava pro RH achando que errou.
      if ((data as { blocked?: boolean }).blocked) {
        toast.error((data as { reason?: string }).reason || 'Acesso ainda não liberado.', { duration: 9000 })
        return
      }

      localStorage.setItem('portal_token', data.token)
      localStorage.setItem('portal_employee_id', data.employee_id)
      localStorage.setItem('portal_employee_name', data.full_name)
      localStorage.setItem('portal_session_ts', String(Date.now()))
      navigate('/portal/home')
    } catch {
      toast.error('Erro ao acessar o portal')
    } finally {
      setLoading(false)
    }
  }

  return (
    // Mesma identidade do login do escritório (repaginação 12/2026): a marca no
    // verde-escuro, liso, e o formulário no fundo claro. No celular a marca fica
    // em cima e o formulário embaixo, onde o polegar alcança.
    <div className="min-h-screen grid grid-rows-[auto_1fr] md:grid-rows-none md:grid-cols-2 bg-ground">
      <div className="bg-primary-800 text-white px-6 pt-10 pb-9 md:p-12 flex flex-col justify-between"
        style={{ paddingTop: 'max(2.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-2.5">
          <img src="/logo.svg" alt="TIN" className="w-9 h-9 rounded-lg" />
          <div className="leading-none">
            <span className="block text-xl font-semibold tracking-tight leading-none text-white" style={{ fontStretch: '85%' }}>TIN</span>
            <span className="block text-[11.5px] text-primary-300 mt-1">Time IN</span>
          </div>
        </div>
        <h1 className="mt-10 md:mt-0 text-[32px] md:text-5xl font-semibold leading-[1.1] tracking-tight !text-white">
          Portal do<br />Nutricionista
        </h1>
        <span className="hidden md:block" />
      </div>

      <div className="flex items-start md:items-center justify-center px-6 pt-8 pb-6 md:p-12"
        style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
        <div className="w-full max-w-sm">
          <h2 className="text-xl font-semibold text-ink-900 mb-6">Entrar</h2>
          <div className="space-y-4">
            <div>
              <label className="label" htmlFor="portal-cpf">CPF</label>
              <input
                id="portal-cpf"
                className="input !text-base h-12"
                placeholder="Só os números do CPF"
                value={cpf}
                autoComplete="off"
                inputMode="numeric"
                // Só números: se ela digitar ou colar com ponto e traço, eles somem
                onChange={e => setCpf(e.target.value.replace(/\D/g, ''))}
                onKeyDown={e => e.key === 'Enter' && handleLogin()}
              />
            </div>
            <div>
              <label className="label" htmlFor="portal-senha">Senha</label>
              <input
                id="portal-senha"
                className="input !text-base h-12"
                type="password"
                placeholder="Senha do portal"
                value={pin}
                autoComplete="new-password"
                onChange={e => setPin(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleLogin()}
              />
            </div>
            <button className="btn-primary w-full h-12 mt-2 text-base" onClick={handleLogin} disabled={loading || !cpf || !pin}>
              {loading ? 'Entrando...' : 'Entrar'}
            </button>
          </div>
          <div className="mt-6"><InstalarPortal /></div>
        </div>
      </div>
    </div>
  )
}
