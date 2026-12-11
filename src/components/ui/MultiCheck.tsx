interface Props {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
  label?: string
}

// Repaginação 12/2026: botões de marcar com o raio dos controles (8px),
// borda do sistema e alvo de toque de 40px no celular.
export default function MultiCheck({ options, value, onChange, label }: Props) {
  const toggle = (opt: string) => {
    onChange(value.includes(opt) ? value.filter(v => v !== opt) : [...value, opt])
  }

  return (
    <div>
      {label && <label className="label">{label}</label>}
      <div className="flex flex-wrap gap-2">
        {options.map(opt => (
          <button
            key={opt}
            type="button"
            onClick={() => toggle(opt)}
            aria-pressed={value.includes(opt)}
            className={`inline-flex items-center h-8 max-sm:h-10 px-3 rounded-lg text-[13px] font-medium border transition-colors ${
              value.includes(opt)
                ? 'bg-primary-700 border-primary-700 text-white'
                : 'bg-white border-line text-ink-700 hover:border-line-strong hover:bg-ink-50'
            }`}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  )
}
