import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { hojeISO } from '../../lib/utils'
import { useAuth } from '../../contexts/AuthContext'

// Uma tentativa por vez que o sistema abre (o StrictMode roda o efeito duas vezes)
let jaTentou = false

/**
 * Relatórios da semana (10/12/2026): "toda segunda o sistema gera". Sem
 * servidor agendado, quem gera é a primeira entrada do chefe na semana — em
 * segundo plano, só os que ainda faltam. Contabilidade não gera (não lê
 * pagamentos no banco). Sem a migração 118, não faz nada.
 */
export function useRelatoriosAutomaticos() {
  const { user, role, isContabilidade } = useAuth()
  const qc = useQueryClient()
  useEffect(() => {
    if (!user || role !== 'chefe' || isContabilidade || jaTentou) return
    jaTentou = true
    ;(async () => {
      // Carrega só quando precisa: as contas não pesam na abertura do sistema
      const { TIPOS_RELATORIO, segundaDaSemana } = await import('../../lib/relatorioSemana')
      const seg = segundaDaSemana(hojeISO())
      const chave = `tin:relatorios-semana:${seg}`
      try { if (localStorage.getItem(chave) === 'ok') return } catch { /* sem armazenamento */ }
      const { data, error } = await supabase.from('relatorios_semana').select('tipo').eq('semana', seg).eq('publico', 'chefia')
      if (error) return
      const feitos = new Set((data || []).map(r => r.tipo as string))
      const faltam = TIPOS_RELATORIO.map(t => t.tipo).filter(t => !feitos.has(t))
      if (faltam.length) {
        const { gerarRelatoriosDaSemana } = await import('../../lib/relatorioSemanaDados')
        const r = await gerarRelatoriosDaSemana({ seg, userId: user.id, tipos: faltam })
        qc.invalidateQueries({ queryKey: ['relatorios-semana'] })
        if (r.erros.length || r.semMigracao) return
      }
      try { localStorage.setItem(chave, 'ok') } catch { /* sem armazenamento */ }
    })().catch(() => { /* tenta de novo na próxima vez que abrir */ })
  }, [user, role, isContabilidade, qc])
}
