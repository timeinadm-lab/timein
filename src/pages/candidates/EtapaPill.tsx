import { Pill } from '../../components/ui/kit'
import type { Tom } from '../../components/ui/kit'

// Etapa do processo com a cor da situação (repaginação 12/2026, DESIGN.md: cor
// só com significado). Aguardando avaliação/resposta pede atenção; entrevista e
// contratação estão em andamento; aprovado/contratado está feito; quem saiu do
// processo fica apagado. "Banco" (ninguém mexeu ainda) fica sem cor.
const TOM_DA_ETAPA: Record<string, Tom | undefined> = {
  'Em Avaliação': 'attention',
  'Contato Feito': 'attention',
  'Entrevista Agendada': 'today',
  'Em Processo de Contratação': 'today',
  'Aprovado': 'done',
  'Contratado': 'done',
  'Não tem interesse': 'muted',
  'Está trabalhando': 'muted',
  'Reprovado': 'muted',
  'Inativo': 'muted',
}

export default function EtapaPill({ etapa, className }: { etapa: string; className?: string }) {
  return <Pill tom={TOM_DA_ETAPA[etapa]} className={className}>{etapa}</Pill>
}
