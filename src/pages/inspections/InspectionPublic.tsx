import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { formatDate, formatCurrency } from '../../lib/utils'
import toast from 'react-hot-toast'
import { Pill, Stamp, Secao } from '../../components/ui/kit'

interface InspectionData {
  link_id: string
  employee: { id: string; full_name: string; cpf?: string }
  client: { id: string; name: string }
  locations: { id: string; name: string; hourly_rate?: number }[]
}

export default function InspectionPublic() {
  const { token } = useParams<{ token: string }>()
  const [password, setPassword] = useState('')
  const [data, setData] = useState<InspectionData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ location_id: '', check_in: '', check_out: '', notes: '' })
  const [result, setResult] = useState<{ hours_worked: number; amount: number } | null>(null)
  const [history, setHistory] = useState<Record<string, unknown>[]>([])

  const authenticate = async () => {
    setLoading(true)
    setError('')
    try {
      const { data: res, error: err } = await supabase.rpc('get_inspection_data', {
        p_token: token,
        p_password: password,
      })
      if (err) throw err
      if (!res) { setError('Token ou senha inválidos'); return }
      setData(res as InspectionData)
      // Load history
      const { data: hist } = await supabase.rpc('get_my_inspections', { p_token: token, p_password: password })
      if (hist) setHistory(hist as Record<string, unknown>[])
    } catch {
      setError('Token ou senha inválidos. Verifique suas credenciais.')
    } finally {
      setLoading(false)
    }
  }

  const submit = async () => {
    if (!form.location_id || !form.check_in || !form.check_out) {
      toast.error('Preencha todos os campos obrigatórios')
      return
    }
    setLoading(true)
    try {
      const { data: res, error: err } = await supabase.rpc('submit_inspection', {
        p_token: token,
        p_password: password,
        p_location_id: form.location_id,
        p_check_in: form.check_in,
        p_check_out: form.check_out,
        p_notes: form.notes || null,
      })
      if (err) throw err
      setResult(res as { hours_worked: number; amount: number })
      setForm({ location_id: '', check_in: '', check_out: '', notes: '' })
      // Reload history
      const { data: hist } = await supabase.rpc('get_my_inspections', { p_token: token, p_password: password })
      if (hist) setHistory(hist as Record<string, unknown>[])
    } catch (e: unknown) {
      toast.error((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  // Repaginação 12/2026: mesma identidade do portal e do login do escritório
  // (faixa verde-escura da marca com o logo; cartões brancos no fundo claro)
  if (!data) {
    return (
      <div className="min-h-screen bg-ground">
        <div className="bg-primary-800 text-white px-6 pt-10 pb-9" style={{ paddingTop: 'max(2.5rem, env(safe-area-inset-top))' }}>
          <div className="max-w-sm mx-auto">
            <div className="flex items-center gap-2.5">
              <img src="/logo.svg" alt="TIN" className="w-9 h-9 rounded-lg" />
              <span className="text-xl font-semibold tracking-tight leading-none text-white" style={{ fontStretch: '85%' }}>Time IN</span>
            </div>
            <h1 className="mt-8 text-[32px] font-semibold leading-[1.1] tracking-tight !text-white">Vistoria</h1>
          </div>
        </div>
        <div className="px-6 pt-8 pb-6" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
          <div className="w-full max-w-sm mx-auto space-y-4">
            <p className="text-sm text-ink-500">Informe sua senha para continuar</p>
            <div>
              <label className="label" htmlFor="vistoria-senha">Senha</label>
              <input
                id="vistoria-senha"
                className="input !text-base h-12"
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && authenticate()}
                autoFocus
              />
            </div>
            {error && <p className="notice notice-late">{error}</p>}
            <button className="btn-primary w-full h-12 text-base" onClick={authenticate} disabled={loading || !password}>
              {loading ? 'Verificando...' : 'Entrar'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-ground">
      <header className="bg-primary-800 text-white" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="max-w-lg mx-auto px-4 h-16 flex items-center gap-3">
          <img src="/logo.svg" alt="TIN" className="w-8 h-8 rounded-lg shrink-0" />
          <div className="min-w-0">
            <h1 className="text-[17px] font-semibold leading-tight truncate !text-white">{data.employee.full_name}</h1>
            <p className="text-[13px] text-primary-300 truncate">{data.client.name}</p>
          </div>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 pt-5 space-y-5" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
        {result && (
          <section className="card overflow-hidden">
            <div className="px-4 py-3 bg-[#EAF2ED] border-b border-line">
              <Pill tom="done" className="!text-[15px] !font-semibold">Vistoria registrada!</Pill>
            </div>
            <div className="px-4 pb-1.5 text-sm">
              <div className="leader border-t-0"><span className="text-ink-500">Horas trabalhadas</span><i /><b>{result.hours_worked}h</b></div>
              {result.amount > 0 && <div className="leader"><span className="text-ink-500">Valor</span><i /><Stamp>{formatCurrency(result.amount)}</Stamp></div>}
            </div>
          </section>
        )}

        <section className="card overflow-hidden">
          <div className="card-head"><h2 className="section-title">Registrar vistoria</h2></div>
          <div className="p-4 space-y-4">
            <div>
              <label className="label">Local *</label>
              <select className="input" value={form.location_id} onChange={e => setForm(p => ({ ...p, location_id: e.target.value }))}>
                <option value="">Selecionar local...</option>
                {data.locations.map(l => (
                  <option key={l.id} value={l.id}>{l.name}{l.hourly_rate ? ` — ${formatCurrency(l.hourly_rate)}/h` : ''}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div><label className="label">Check-in *</label><input className="input" type="datetime-local" value={form.check_in} onChange={e => setForm(p => ({ ...p, check_in: e.target.value }))} /></div>
              <div><label className="label">Check-out *</label><input className="input" type="datetime-local" value={form.check_out} onChange={e => setForm(p => ({ ...p, check_out: e.target.value }))} /></div>
            </div>
            <div><label className="label">Observações</label><textarea className="input" rows={2} value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} /></div>
            <button className="btn-primary w-full h-12 text-[15px]" onClick={submit} disabled={loading}>{loading ? 'Registrando...' : 'Registrar vistoria'}</button>
          </div>
        </section>

        {/* Histórico: secundário, fica recolhido */}
        {history.length > 0 && (
          <Secao titulo="Últimas vistorias" resumo={history.length} semPadding>
            <table className="rtable">
              <thead><tr><th>Local</th><th>Entrada</th><th>Saída</th><th className="num">Horas</th><th className="num">Valor</th></tr></thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={i}>
                    <td data-label="Local">{String(h.location_name || '-')}</td>
                    <td data-label="Entrada" className="tnum">{formatDate(h.check_in as string, 'dd/MM HH:mm')}</td>
                    <td data-label="Saída" className="tnum">{formatDate(h.check_out as string, 'HH:mm')}</td>
                    <td data-label="Horas" className="num">{String(h.hours_worked || 0)}h</td>
                    <td data-label="Valor" className="num"><Stamp>{formatCurrency(h.amount as number)}</Stamp></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Secao>
        )}
      </main>
    </div>
  )
}
