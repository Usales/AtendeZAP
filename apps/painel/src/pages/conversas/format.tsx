import type { Conversa } from './types'
import { IconVerifiedMeta } from './icons'

export function dayKey(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export function dayLabel(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const yest = new Date()
  yest.setDate(today.getDate() - 1)
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Hoje'
  if (dayKey(iso) === dayKey(yest.toISOString())) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
}

export function iniciais(nome: string) {
  return nome
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
}

/** LID WhatsApp ≠ celular (mesma heurística do backend). */
export function isLidDigits(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}

export function formatTelBr(digits: string) {
  const d = digits.replace(/\D/g, '')
  if (!d || isLidDigits(d)) return ''
  if (d.length >= 12 && d.startsWith('55')) {
    const rest = d.slice(2)
    if (rest.length === 11) return `+55 ${rest.slice(0, 2)} ${rest.slice(2, 7)}-${rest.slice(7)}`
    if (rest.length === 10) return `+55 ${rest.slice(0, 2)} ${rest.slice(2, 6)}-${rest.slice(6)}`
  }
  return d ? `+${d}` : ''
}

export function NomeComVerificado({ c }: { c: Conversa }) {
  const nome = c.isWhatsAppOficial
    ? 'WhatsApp'
    : c.nomeExibicao || c.cliente.nome || c.telefoneFmt || c.telefone
  if (!c.isWhatsAppOficial) return <>{nome}</>
  return (
    <span className="wa-oficial-nome">
      <IconVerifiedMeta />
      <span>{nome}</span>
    </span>
  )
}