export function PaletteIcon({ d }: { d: string }) {
  return (
    <span className="n8n-palette-ico" aria-hidden>
      <svg viewBox="0 0 24 24" width="18" height="18">
        <path fill="currentColor" d={d} />
      </svg>
    </span>
  )
}