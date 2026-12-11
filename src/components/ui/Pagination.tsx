import { ChevronLeft, ChevronRight } from 'lucide-react'

interface Props {
  page: number
  total: number
  pageSize: number
  onChange: (page: number) => void
}

// Repaginação 12/2026: cores do sistema, contagem em carimbo e botões com
// alvo de toque de 40px no celular.
export default function Pagination({ page, total, pageSize, onChange }: Props) {
  const totalPages = Math.ceil(total / pageSize)
  if (totalPages <= 1) return null
  const start = (page - 1) * pageSize + 1
  const end = Math.min(page * pageSize, total)

  const botao = 'inline-flex items-center justify-center h-9 min-w-9 max-sm:h-10 max-sm:min-w-10 px-1 rounded-lg text-sm transition-colors'

  return (
    <nav className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-line first:border-t-0" aria-label="Paginação">
      <p className="text-[13px] text-ink-500 tnum">
        Mostrando {start}–{end} de {total}
      </p>
      <div className="flex items-center gap-1">
        <button
          onClick={() => onChange(page - 1)}
          disabled={page === 1}
          className={`${botao} text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-40 disabled:hover:bg-transparent`}
          aria-label="Página anterior"
        >
          <ChevronLeft size={18} strokeWidth={1.75} />
        </button>
        {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
          let p = i + 1
          if (totalPages > 5) {
            if (page <= 3) p = i + 1
            else if (page >= totalPages - 2) p = totalPages - 4 + i
            else p = page - 2 + i
          }
          return (
            <button
              key={p}
              onClick={() => onChange(p)}
              aria-current={p === page ? 'page' : undefined}
              className={`${botao} tnum ${p === page ? 'bg-primary-700 text-white font-semibold' : 'text-ink-700 hover:bg-ink-100'}`}
            >
              {p}
            </button>
          )
        })}
        <button
          onClick={() => onChange(page + 1)}
          disabled={page === totalPages}
          className={`${botao} text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-40 disabled:hover:bg-transparent`}
          aria-label="Próxima página"
        >
          <ChevronRight size={18} strokeWidth={1.75} />
        </button>
      </div>
    </nav>
  )
}
