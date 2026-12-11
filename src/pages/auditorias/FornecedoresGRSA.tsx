import { useNavigate } from 'react-router-dom'
import { ChevronLeft } from 'lucide-react'
import AuditoriaGR from '../planilhas/AuditoriaGR'
import { PageHeader } from '../../components/ui/kit'

/**
 * Auditoria GR pela aba Auditorias (087 → 100). A tela é a mesma de
 * Planilhas → Auditoria GR (pedido de 20/10/2026); aqui fica para quem
 * não é da chefia também conseguir abrir.
 */
export default function FornecedoresGRSA() {
  const navigate = useNavigate()
  return (
    <div className="space-y-5">
      <PageHeader
        voltar={<button onClick={() => navigate('/auditorias')} className="btn-ghost btn-sm -ml-2.5"><ChevronLeft size={16} strokeWidth={1.75} />Auditorias</button>}
        title="Auditoria GR"
        subtitle="Fornecedores da GRSA · uso interno"
      />
      <AuditoriaGR />
    </div>
  )
}
