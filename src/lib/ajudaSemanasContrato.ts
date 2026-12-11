// Semanas da ajuda de custo do contrato (migração 085). Saiu de
// pages/payments/AjudaDeCusto.tsx em 10/12/2026, sem mudar nada, para o
// relatório da semana criar as mesmas linhas que a aba cria ao abrir.
import { format, addDays, startOfWeek, parseISO } from 'date-fns'
import { supabase } from './supabase'
import { hojeISO } from './utils'

const iso = (d: Date) => format(d, 'yyyy-MM-dd')
const segunda = (ds: string) => iso(startOfWeek(parseISO(ds), { weekStartsOn: 1 }))

/**
 * Ajuda de custo SEMANAL do contrato (migração 085, pedido de 07/10/2026:
 * "pagamos semanalmente, toda segunda-feira"). Cria uma linha por segunda-feira
 * do mês para cada contrato semanal, para marcar pago aqui. Só cria o que
 * falta: semana editada à mão fica como está. Mudar valor ou voltar a mensal
 * (na ficha do colaborador) ajusta as semanas a pagar dali pra frente.
 */
export async function sincronizarSemanasDoContrato(ini: string, fimMes: string) {
  const { data: links, error } = await supabase.from('employee_client_links')
    .select('id, employee_id, client_id, cost_assistance, cost_assistance_periodo, start_date, contract_end_date, employee:employees(status, dismissal_date)')
    .gt('cost_assistance', 0).eq('cost_assistance_periodo', 'semana')
  if (error || !links?.length) return   // sem a migração 085 ou sem contrato semanal
  const esperadas: { link_id: string; employee_id: string; client_id: string; inicio: string; fim: string; valor: number }[] = []
  for (const l of links || []) {
    // Desligada: nada depois da saída (092). Sem isso a aba recriava as semanas dela toda vez que abria
    const emp = (Array.isArray(l.employee) ? l.employee[0] : l.employee) as { status?: string; dismissal_date?: string | null } | null
    const saida = emp?.status === 'Inativo' ? (emp.dismissal_date || hojeISO()) : null
    for (let d = parseISO(segunda(ini)); iso(d) <= fimMes; d = addDays(d, 7)) {
      const seg = iso(d), dom = iso(addDays(d, 6))
      if (seg < ini) continue                                         // segunda do mês anterior
      if (l.start_date && l.start_date > dom) continue                // contrato ainda não começou
      if (l.contract_end_date && l.contract_end_date < seg) continue  // contrato já acabou
      if (saida && saida < seg) continue                              // pessoa já tinha saído
      esperadas.push({ link_id: l.id, employee_id: l.employee_id, client_id: l.client_id, inicio: seg, fim: dom, valor: Number(l.cost_assistance) })
    }
  }
  if (!esperadas.length) return
  const novas = esperadas.map(x => ({ ...x, periodo: 'semana', tipo: 'Outro', descricao: 'Ajuda de custo do contrato', status: 'Pendente' }))
  // Já existe (link_id, inicio)? Não mexe — índice único da 085
  await supabase.from('ajudas_custo').upsert(novas, { onConflict: 'link_id,inicio', ignoreDuplicates: true })
}
