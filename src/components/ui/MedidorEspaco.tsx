import { useQuery } from '@tanstack/react-query'
import { HardDrive } from 'lucide-react'
import { supabase } from '../../lib/supabase'

/**
 * Medidor de espaço do plano gratuito do Supabase (pedido do Gabriel, 01/10/2026).
 * Arquivos: 1 GB · Banco: 500 MB. Passando do limite o Supabase pode restringir
 * o projeto inteiro (sistema e portal param), então avisa antes: laranja a
 * partir de 70%, vermelho a partir de 90%. Dados da migração 074.
 */

// Conta em GB "decimal" (o menor dos dois jeitos): avisa um pouco antes, nunca depois
export const LIMITE_ARQUIVOS = 1_000_000_000
export const LIMITE_BANCO = 500_000_000

export type UsoDoSistema = {
  banco_bytes: number
  arquivos_bytes: number
  arquivos_qtd: number
  ultimos_30_dias_bytes: number
  por_pasta: { pasta: string; bytes: number; qtd: number }[]
}

export function useUsoDoSistema(ativo = true) {
  return useQuery({
    queryKey: ['uso-sistema'],
    enabled: ativo,
    staleTime: 10 * 60_000,
    retry: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('uso_do_sistema')
      if (error) throw error
      return data as UsoDoSistema
    },
  })
}

export const porcento = (usado: number, limite: number) => Math.min(100, Math.round((usado / limite) * 1000) / 10)
export function tamanho(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(0, Math.round(bytes / 1000))} KB`
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: bytes < 10_000_000 ? 1 : 0 })} MB`
  return `${(bytes / 1_000_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} GB`
}
// Repaginação 12/2026: barra no verde do sistema enquanto há folga; âmbar e
// vermelho só quando pede atenção (uma cor = um significado).
const cor = (p: number) => (p >= 90 ? 'bg-red-600' : p >= 70 ? 'bg-amber-400' : 'bg-primary-700')
const corTexto = (p: number) => (p >= 90 ? 'text-red-600' : p >= 70 ? 'text-amber-700' : 'text-ink-900')

const NOMES_PASTA: Record<string, string> = {
  'arquivos/relatorios': 'Relatórios das visitas',
  'arquivos/receipts': 'Comprovantes de reembolso',
  'arquivos/atestados': 'Atestados',
  'arquivos/jornadas': 'PDFs da Jornada',
  'arquivos/contratos': 'Contratos',
  'arquivos/documentos': 'Documentos',
}
const nomeDaPasta = (p: string) => NOMES_PASTA[p]
  || (p.startsWith('fotos de funcionários/') ? 'Fotos dos colaboradores' : p.replace('/', ' › ').replace('(raiz)', 'outros'))

function Barra({ rotulo, usado, limite }: { rotulo: string; usado: number; limite: number }) {
  const p = porcento(usado, limite)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-sm text-ink-700">{rotulo}</span>
        <span className="text-sm tnum whitespace-nowrap">
          <strong className="font-semibold text-ink-900">{tamanho(usado)}</strong>
          <span className="text-ink-400"> de {tamanho(limite)} · </span>
          <strong className={`font-semibold ${corTexto(p)}`}>{p.toLocaleString('pt-BR')}%</strong>
        </span>
      </div>
      <div className="h-2 rounded-full bg-ink-100 overflow-hidden">
        <div className={`h-2 rounded-full ${cor(p)}`} style={{ width: `${Math.max(p, p > 0 ? 1 : 0)}%` }} />
      </div>
    </div>
  )
}

export default function MedidorEspaco() {
  const { data, isLoading, error } = useUsoDoSistema()

  return (
    <section className="card min-w-0">
      <div className="card-head">
        <h2 className="section-title"><HardDrive size={16} strokeWidth={1.75} className="text-ink-400" />Espaço do sistema</h2>
        <span className="text-xs text-ink-400">plano gratuito do Supabase</span>
      </div>
      <div className="p-4 md:p-5 space-y-4">
        {error ? (
          <p className="text-sm text-amber-700">Para ver o medidor, rode a migração 074 no Supabase.</p>
        ) : isLoading || !data ? (
          <p className="text-sm text-ink-500">Medindo…</p>
        ) : (() => {
          const livre = Math.max(0, LIMITE_ARQUIVOS - data.arquivos_bytes)
          const ritmo = data.ultimos_30_dias_bytes
          const meses = ritmo > 0 ? livre / ritmo : null
          const pArq = porcento(data.arquivos_bytes, LIMITE_ARQUIVOS)
          return (
            <>
              <Barra rotulo="Arquivos (relatórios, comprovantes, contratos, fotos)" usado={data.arquivos_bytes} limite={LIMITE_ARQUIVOS} />
              <Barra rotulo="Banco de dados (registros)" usado={data.banco_bytes} limite={LIMITE_BANCO} />

              <p className={pArq >= 90 ? 'notice notice-late' : pArq >= 70 ? 'notice' : 'text-[13px] text-ink-500'}>
                <span>
                  {ritmo > 0 ? (
                    <>Nos últimos 30 dias entraram <strong>{tamanho(ritmo)}</strong> de arquivos.{' '}
                      {meses != null && meses < 1
                        ? <strong>Nesse ritmo, o espaço acaba em menos de 1 mês.</strong>
                        : meses != null && <>Nesse ritmo, o espaço de arquivos acaba em <strong>~{Math.floor(meses)} {Math.floor(meses) === 1 ? 'mês' : 'meses'}</strong>.</>}
                    </>
                  ) : <>Nenhum arquivo novo nos últimos 30 dias.</>}
                  {pArq >= 90 && <> Passando de 100% o Supabase pode parar o sistema e o portal.</>}
                </span>
              </p>

              {data.por_pasta.length > 0 && (
                <div>
                  <p className="lbl mb-1">O que mais ocupa · {data.arquivos_qtd} arquivo{data.arquivos_qtd !== 1 ? 's' : ''}</p>
                  {data.por_pasta.slice(0, 5).map(p => (
                    <div key={p.pasta} className="leader text-[13px] py-2 min-w-0">
                      <span className="text-ink-700 truncate min-w-0">{nomeDaPasta(p.pasta)} <span className="text-ink-400 tnum">· {p.qtd}</span></span>
                      <i />
                      <b className="text-ink-900 shrink-0">{tamanho(p.bytes)}</b>
                    </div>
                  ))}
                </div>
              )}
            </>
          )
        })()}
      </div>
    </section>
  )
}
