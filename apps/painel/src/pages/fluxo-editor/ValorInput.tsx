import { useEffect, useState } from 'react'
import { centavosFromReaisInput, reaisFromCentavos } from './parse'

/** Digitação livre; só grava centavos no blur (evita toFixed a cada tecla). */
export function ValorInput({
  valorCentavos,
  onCommit,
}: {
  valorCentavos: number | null
  onCommit: (centavos: number | null) => void
}) {
  const [text, setText] = useState(() => reaisFromCentavos(valorCentavos))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setText(reaisFromCentavos(valorCentavos))
  }, [valorCentavos, focused])

  return (
    <input
      type="text"
      inputMode="decimal"
      placeholder="0,00"
      value={text}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        // só dígitos, vírgula ou ponto
        const next = e.target.value.replace(/[^\d.,]/g, '')
        setText(next)
      }}
      onBlur={() => {
        setFocused(false)
        const c = centavosFromReaisInput(text)
        onCommit(c)
        setText(reaisFromCentavos(c))
      }}
    />
  )
}