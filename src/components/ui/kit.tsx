import type { ReactNode } from 'react'

// Peças comuns de todas as telas (visual "Cartão de ponto", ver DESIGN.md).
// Mesma forma em todo lugar: se o "salvar" parece diferente em duas telas,
// uma delas está errada.

const juntar = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/** Topo de toda tela: título, uma linha curta (opcional) e as ações à direita */
export function PageHeader({ title, subtitle, actions, voltar }: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  /** Link/botão "voltar" acima do título (telas de detalhe) */
  voltar?: ReactNode
}) {
  return (
    <header className="page-head">
      <div className="min-w-0">
        {voltar && <div className="mb-2">{voltar}</div>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  )
}

export type Tom = 'late' | 'attention' | 'today' | 'done' | 'muted' | 'info'

/** Faixa de destaques: os poucos números que importam, numa linha só.
 *  Use no lugar de uma grade de cartões de métrica. */
export function Fatos({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={juntar('fatos', className)}>{children}</dl>
}

export function Fato({ rotulo, valor, dica, tom, onClick }: {
  rotulo: ReactNode
  valor: ReactNode
  dica?: ReactNode
  tom?: Tom
  /** Destaque clicável (ex.: filtra a lista) */
  onClick?: () => void
}) {
  const corpo = (
    <>
      <dt>{rotulo}</dt>
      <dd>{valor}</dd>
      {dica && <p className="fato-dica">{dica}</p>}
    </>
  )
  return onClick
    ? <button type="button" onClick={onClick} className={juntar('text-left hover:bg-ink-50 transition-colors', tom && `fact-${tom}`)}>{corpo}</button>
    : <div className={juntar(tom && `fact-${tom}`)}>{corpo}</div>
}

/** Seção que recolhe: comprime o que não é do dia a dia.
 *  `resumo` aparece ao lado do título mesmo fechada (ex.: "3 itens"). */
export function Secao({ titulo, resumo, aberta, children, className, semPadding }: {
  titulo: ReactNode
  resumo?: ReactNode
  aberta?: boolean
  children: ReactNode
  className?: string
  /** Conteúdo encosta na borda (tabelas, listas com divisória) */
  semPadding?: boolean
}) {
  return (
    <details className={juntar('secao', className)} open={aberta}>
      <summary>
        <span>{titulo}</span>
        {resumo != null && resumo !== false && <span className="secao-resumo">{resumo}</span>}
      </summary>
      <div className={semPadding ? undefined : 'secao-corpo'}>{children}</div>
    </details>
  )
}

/** Situação: cada tom significa uma coisa só, no sistema todo.
 *  late = atrasado (carimbo vermelho) · attention = precisa de atenção ·
 *  today = hoje/agora · done = feito/pago · muted = cancelado/sem efeito · info = registrado */
export function Pill({ tom, children, className }: { tom?: Tom; children: ReactNode; className?: string }) {
  return <span className={juntar('pill', tom && `pill-${tom}`, className)}>{children}</span>
}

/** Valor ou data registrada (carimbo) */
export function Stamp({ children, className, atrasado }: { children: ReactNode; className?: string; atrasado?: boolean }) {
  return <span className={juntar('stamp', atrasado && 'stamp-late', className)}>{children}</span>
}

/** Cartão com cabeçalho (título à esquerda, ação à direita) */
export function Cartao({ titulo, acao, children, rodape, className, semPadding }: {
  titulo?: ReactNode
  acao?: ReactNode
  children: ReactNode
  rodape?: ReactNode
  className?: string
  semPadding?: boolean
}) {
  return (
    <section className={juntar('card', className)}>
      {(titulo || acao) && (
        <div className="card-head">
          {titulo ? <h2 className="section-title">{titulo}</h2> : <span />}
          {acao}
        </div>
      )}
      <div className={semPadding ? undefined : 'p-4 md:p-5'}>{children}</div>
      {rodape && <div className="card-foot">{rodape}</div>}
    </section>
  )
}

/** Filtros em botões (com contagem opcional) */
export function Segmentos<T extends string>({ valor, opcoes, onChange, rotulo }: {
  valor: T
  opcoes: { valor: T; rotulo: ReactNode; contagem?: number }[]
  onChange: (v: T) => void
  rotulo?: string
}) {
  return (
    <div className="segmented" role="group" aria-label={rotulo}>
      {opcoes.map(o => (
        <button key={o.valor} type="button" aria-pressed={o.valor === valor} onClick={() => onChange(o.valor)}>
          {o.rotulo}
          {o.contagem != null && <span className="seg-count">{o.contagem}</span>}
        </button>
      ))}
    </div>
  )
}
