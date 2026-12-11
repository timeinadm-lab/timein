// ============================================================
// Folha de ponto do mês: uma linha por vínculo, com quem preencheu e o resumo.
// Saiu de dentro de PlanilhasPage (Planilhas → Folha de ponto) em 10/12/2026,
// sem mudar a conta, para o relatório da semana usar exatamente a mesma lista
// que a tela mostra.
// ============================================================
import { tipoDoVinculo, hojeISO } from './utils'
import { resumoDoVinculo } from './jornadaPessoa'
import type { VinculoPerfil, RegistroPerfil, AgendaPerfil, AvisoPerfil } from './jornadaPessoa'
import { pagamentoDoMes, resumoDoPonto, porVisita } from './planilhas'
import type { VinculoPg, RegistroPonto, ResumoPonto } from './planilhas'

export type VinculoFolha = VinculoPg & VinculoPerfil & {
  id: string; employee_id: string; client_id: string; start_date?: string | null; contract_end_date?: string | null
  work_schedule_type?: string | null
  employee?: { full_name: string; status?: string | null; dismissal_date?: string | null } | null
  client?: { name: string } | null
}
export type RegistroFolha = RegistroPonto & { employee_id: string; client_id: string | null }

/** Vínculo dono do registro naquele dia (pessoa + cliente, valendo na data) */
export function vinculoNoDia<V extends VinculoFolha>(vinculos: V[], emp: string, cli: string | null, dia: string): V | null {
  const doPar = vinculos.filter(l => l.employee_id === emp && (!cli || l.client_id === cli))
  return doPar.find(l => (!l.start_date || l.start_date <= dia) && (!l.contract_end_date || l.contract_end_date >= dia)) || doPar[0] || null
}

export const contratoTexto = (l: VinculoFolha | null) => {
  if (!l) return '—'
  const tipo = tipoDoVinculo(l)
  if (tipo === 'Consultoria') return porVisita(l) ? 'Consultoria por visita' : 'Consultoria com salário'
  const esc = l.work_schedule_type
  return `Fixo${esc && esc !== 'cliente' && esc !== 'horas' ? ' ' + esc : esc === 'cliente' ? ' · escala do cliente' : esc === 'horas' ? ' · horas por semana' : ''}${l.pay_mode === 'diaria' ? ' · diária' : ''}`
}

export type LinhaFolha<V extends VinculoFolha = VinculoFolha, R extends RegistroFolha = RegistroFolha> = {
  l: V; rs: R[]; resumo: ResumoPonto; datas: string[]; feriadosSemRegistro: string[]
  pessoa: string; cliente: string; preencheu: boolean
}

/** Uma linha por vínculo valendo no mês (quem preencheu primeiro, depois por nome) */
export function linhasDaFolha<V extends VinculoFolha, R extends RegistroFolha>(p: {
  vinculos: V[]; regs: R[]; agenda: (AgendaPerfil & { employee_id: string })[]; avisos: (AvisoPerfil & { employee_id: string })[]
  mes: string; ini: string; fim: string; hoje?: string
}): LinhaFolha<V, R>[] {
  const { vinculos, regs, agenda, avisos, mes, ini, fim } = p
  const hoje = p.hoje ?? hojeISO()
  // Vínculo valendo no mês e pessoa não desligada antes dele
  const valendo = vinculos.filter(l => (!l.start_date || l.start_date <= fim) && (!l.contract_end_date || l.contract_end_date >= ini)
    && !(l.employee?.status === 'Inativo' && (l.employee.dismissal_date || '0000') < ini))
  const porVinculo = new Map<string, R[]>()
  for (const r of regs) {
    const l = vinculoNoDia(vinculos, r.employee_id, r.client_id, r.visit_date)
    if (!l) continue
    porVinculo.set(l.id, [...(porVinculo.get(l.id) || []), r])
  }
  // Só acesso (098) entra só se registrou algo: sem obrigação, não é "não preencheu"
  const ids = new Set([...valendo.filter(l => !(l as { so_acesso?: boolean | null }).so_acesso).map(l => l.id), ...porVinculo.keys()])
  return [...ids].map(id => {
    const l = vinculos.find(x => x.id === id)!
    const rs = porVinculo.get(id) || []
    const exige = tipoDoVinculo(l) === 'Consultoria' || l.service_type === 'Volante' || l.pay_mode === 'diaria'
    const resumo = resumoDoPonto(rs, l.break_minutes, exige)
    const datas = pagamentoDoMes(l, mes, rs)
    // Feriado num dia de trabalho da escala sem registro: só informação para o RH (não é falta)
    const feriadosSemRegistro = tipoDoVinculo(l) === 'Fixo'
      ? resumoDoVinculo(l, mes, hoje, rs as unknown as RegistroPerfil[], agenda.filter(a => a.employee_id === l.employee_id), avisos.filter(a => a.employee_id === l.employee_id))
          .dias.filter(d => d.status === 'feriado' && d.titulo === 'Não trabalhou no feriado').map(d => d.data)
      : []
    return { l, rs, resumo, datas, feriadosSemRegistro, pessoa: l.employee?.full_name || '—', cliente: l.client?.name || '—', preencheu: rs.length > 0 }
  }).sort((a, b) => Number(b.preencheu) - Number(a.preencheu) || a.pessoa.localeCompare(b.pessoa))
}
