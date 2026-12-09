/** ponytail: self-check do filtro de DM fantasma (co-participante de grupo). */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

function isLikelyLid(digits) {
  const d = String(digits).replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}
function isEncerrarSystemPreview(preview) {
  return /^Atendimento encerrado\./i.test((preview || '').trim())
}
function isGhostDmRow(c) {
  if (c.cliente.tipoContato === 'canal' || c.cliente.tipoContato === 'grupo') return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  if (c.telefone === '0' || isLikelyLid(c.telefone)) return true
  const p = (c.ultimaPreview || '').trim()
  return !p || isEncerrarSystemPreview(p)
}

const cases = [
  {
    name: 'grupo co-member encerrar',
    c: {
      telefone: '351932484997',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: 'Atendimento encerrado. O assistente automático voltou.',
      cliente: { tipoContato: 'humano', salvo: false },
    },
    want: true,
  },
  {
    name: 'business oi sem reply',
    c: {
      telefone: '556299999999',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: 'Oi',
      cliente: { tipoContato: 'humano', salvo: false },
    },
    want: false,
  },
  {
    name: 'cliente real',
    c: {
      telefone: '556295227774',
      ultimaMsgClienteAt: new Date(),
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: 'Atendimento encerrado. O assistente automático voltou.',
      cliente: { tipoContato: 'humano', salvo: false },
    },
    want: false,
  },
  {
    name: 'lid stub',
    c: {
      telefone: '157947439095812',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: null,
      cliente: { tipoContato: 'humano', salvo: false },
    },
    want: true,
  },
  {
    name: 'grupo tipado',
    c: {
      telefone: '120363404701403742',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: 'Figurinha',
      cliente: { tipoContato: 'grupo', salvo: false },
    },
    want: false,
  },
]

let failed = 0
for (const t of cases) {
  const got = isGhostDmRow(t.c)
  if (got !== t.want) {
    console.error(`FAIL ${t.name}: got ${got} want ${t.want}`)
    failed += 1
  }
}
if (failed) process.exit(1)
console.log(`ok ${cases.length} ghost-filter checks`)
void require
