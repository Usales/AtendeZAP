/** ponytail: self-check do filtro de DM fantasma / agenda órfã. */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

function isLikelyLid(digits) {
  const d = String(digits).replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}
function isEncerrarSystemPreview(preview) {
  return /^Atendimento encerrado\./i.test((preview || '').trim())
}
function isPlaceholderPreview(preview) {
  const p = (preview || '').trim()
  if (!p) return true
  if (isEncerrarSystemPreview(p)) return true
  if (/^\[[a-z]+\]$/i.test(p)) return true
  return false
}
function isWhatsAppOficial(telefone, nome) {
  const d = String(telefone || '').replace(/\D/g, '')
  if (d === '0') return true
  return /^whatsapp$/i.test(String(nome || '').trim())
}
function isGhostDmRow(c) {
  if (c.cliente.tipoContato === 'canal' || c.cliente.tipoContato === 'grupo') return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  if (isLikelyLid(c.telefone)) return true
  return isPlaceholderPreview(c.ultimaPreview)
}
function isOrphanAgendaDm(c) {
  if (c.cliente.tipoContato === 'canal' || c.cliente.tipoContato === 'grupo') return false
  if (isWhatsAppOficial(c.telefone, c.cliente.nome)) return false
  if (c.cliente.salvo || c.fixada) return false
  if (c.atendimentoHumano || c.pendentePainel || c.naoLidas > 0) return false
  if (c.ultimaMsgClienteAt) return false
  return true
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
    ghost: true,
    orphan: true,
  },
  {
    name: 'sync [text] agenda',
    c: {
      telefone: '556281160042',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: '[text]',
      cliente: { tipoContato: 'humano', salvo: false },
    },
    ghost: true,
    orphan: true,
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
    ghost: false,
    orphan: true,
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
    ghost: false,
    orphan: false,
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
    ghost: true,
    orphan: true,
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
    ghost: false,
    orphan: false,
  },
  {
    name: 'salvo sem chat fica',
    c: {
      telefone: '5562999887766',
      ultimaMsgClienteAt: null,
      atendimentoHumano: false,
      pendentePainel: false,
      naoLidas: 0,
      ultimaPreview: null,
      cliente: { tipoContato: 'humano', salvo: true },
    },
    ghost: false,
    orphan: false,
  },
]

let failed = 0
for (const t of cases) {
  const g = isGhostDmRow(t.c)
  const o = isOrphanAgendaDm(t.c)
  if (g !== t.ghost) {
    console.error(`FAIL ghost ${t.name}: got ${g} want ${t.ghost}`)
    failed += 1
  }
  if (o !== t.orphan) {
    console.error(`FAIL orphan ${t.name}: got ${o} want ${t.orphan}`)
    failed += 1
  }
}
if (failed) process.exit(1)
console.log(`ok ${cases.length * 2} inbox-filter checks`)
void require
