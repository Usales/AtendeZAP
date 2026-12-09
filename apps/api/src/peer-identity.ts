import { prisma } from './db.js'

/** Heurística: LID WhatsApp (não é celular BR com DDI 55). */
export function isLikelyLid(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}

/** Conta oficial do WhatsApp (sistema Meta) — telefone sentinela `0` ou nome exato. */
export function isWhatsAppOficial(telefone: string, nome?: string | null) {
  const d = String(telefone || '').replace(/\D/g, '')
  if (d === '0') return true
  return /^whatsapp$/i.test((nome || '').trim())
}

export const WHATSAPP_OFICIAL_FOTO = '/whatsapp-oficial.svg'
export const WHATSAPP_OFICIAL_SUBTITULO = 'Conta oficial do WhatsApp'

/**
 * Canal / newsletter do WhatsApp.
 * NÃO usar prefixo 120363 sozinho — grupos novos usam o mesmo range com @g.us.
 * Persistência: Cliente.tipoContato === 'canal'.
 */
export function isWaChannelPeer(jidOrDigits: string | null | undefined) {
  if (!jidOrDigits) return false
  const s = jidOrDigits.trim()
  if (!s || s.endsWith('@g.us')) return false
  if (s.includes('@newsletter')) return true
  if (s.endsWith('@broadcast') && s !== 'status@broadcast') return true
  return false
}

export function isWaGroupPeer(jidOrDigits: string | null | undefined) {
  if (!jidOrDigits) return false
  return jidOrDigits.trim().endsWith('@g.us')
}

export function isCanalTipo(tipo: string | null | undefined) {
  return tipo === 'canal'
}

export function isGrupoTipo(tipo: string | null | undefined) {
  return tipo === 'grupo'
}

/** Canal, grupo ou comunidade — bot / fora de hora / atendimento automático não enviam. */
export function isNonDmPeer(jidOrDigits: string | null | undefined) {
  if (!jidOrDigits) return false
  const s = jidOrDigits.trim()
  if (isWaGroupPeer(s)) return true
  return isWaChannelPeer(s)
}

export async function setPeerTipo(
  empresaId: string,
  telefone: string,
  tipo: 'canal' | 'grupo',
) {
  const digits = telefone.replace(/\D/g, '')
  if (!digits) return
  await prisma.cliente.updateMany({
    where: { empresaId, OR: [{ telefone: digits }, { waLid: digits }] },
    data: { tipoContato: tipo },
  })
}

export function isPhoneNumber(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 10 && d.length <= 13 && (d.startsWith('55') || d.length <= 11)
}

/** PN incompleto: mesmo número sem o último dígito (ex.: 5562…774 vs 5562…7749). */
export function isTruncatedPhone(short: string, full: string) {
  const a = short.replace(/\D/g, '')
  const b = full.replace(/\D/g, '')
  if (!a || !b || isLikelyLid(a) || isLikelyLid(b)) return false
  return b.startsWith(a) && b.length - a.length === 1
}

async function findClienteByLid(empresaId: string, lid: string) {
  // stub com telefone=LID tem prioridade sobre o PN que só guarda waLid
  const asTel = await prisma.cliente.findFirst({
    where: { empresaId, telefone: lid },
  })
  if (asTel) return asTel
  return prisma.cliente.findFirst({
    where: { empresaId, waLid: lid },
  })
}

async function findTruncatedCliente(empresaId: string, pn: string, lid: string) {
  const prefix = pn.slice(0, -1)
  if (prefix.length < 10) return null
  const short = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: prefix } },
  })
  if (!short) return null
  if (!isTruncatedPhone(short.telefone, pn)) return null
  if (short.waLid && short.waLid !== lid) return null
  return short
}

async function rekeyClienteToPn(
  empresaId: string,
  from: { id: string; telefone: string },
  pn: string,
  lid: string,
) {
  const existingPn = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: pn } },
  })
  if (existingPn && existingPn.id !== from.id) {
    // já existe o PN completo — funde o curto nele
    await prisma.mensagem.updateMany({
      where: { empresaId, telefone: from.telefone },
      data: { telefone: pn },
    })
    const shortConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: from.telefone } },
    })
    const pnConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    if (shortConv && pnConv) {
      await prisma.conversas.update({
        where: { id: pnConv.id },
        data: {
          atendimentoHumano: pnConv.atendimentoHumano || shortConv.atendimentoHumano,
          pendentePainel: pnConv.pendentePainel || shortConv.pendentePainel,
          ultimaMsgClienteAt:
            (pnConv.ultimaMsgClienteAt?.getTime() ?? 0) >= (shortConv.ultimaMsgClienteAt?.getTime() ?? 0)
              ? pnConv.ultimaMsgClienteAt
              : shortConv.ultimaMsgClienteAt,
          escondidaPainel: false,
        },
      })
      await prisma.conversas.delete({ where: { id: shortConv.id } })
    } else if (shortConv && !pnConv) {
      await prisma.conversas.update({
        where: { id: shortConv.id },
        data: { telefone: pn, clienteId: existingPn.id },
      })
    }
    await prisma.pedido.updateMany({
      where: { clienteId: from.id },
      data: { clienteId: existingPn.id },
    })
    await prisma.cliente.update({
      where: { id: existingPn.id },
      data: { waLid: lid },
    })
    await prisma.cliente.delete({ where: { id: from.id } })
    return pn
  }

  await prisma.mensagem.updateMany({
    where: { empresaId, telefone: from.telefone },
    data: { telefone: pn },
  })
  await prisma.conversas.updateMany({
    where: { empresaId, telefone: from.telefone },
    data: { telefone: pn },
  })
  await prisma.cliente.update({
    where: { id: from.id },
    data: { telefone: pn, waLid: lid },
  })
  return pn
}

/**
 * Unifica identidade LID → PN no banco.
 * Também corrige telefone cortado (mesmo LID / prefixo do PN).
 */
export async function mergePeerIdentity(empresaId: string, lidDigits: string, pnDigits: string) {
  const lid = lidDigits.replace(/\D/g, '')
  const pn = pnDigits.replace(/\D/g, '')
  if (!lid || !pn || lid === pn) return pn

  let lidCliente = await findClienteByLid(empresaId, lid)
  const pnCliente = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: pn } },
  })

  // Cadastro com PN curto (faltou 1 dígito) + mesmo LID
  if (!lidCliente || (lidCliente.telefone !== lid && lidCliente.telefone !== pn)) {
    const truncated = await findTruncatedCliente(empresaId, pn, lid)
    if (truncated && (!lidCliente || truncated.id === lidCliente.id || !pnCliente)) {
      return rekeyClienteToPn(empresaId, truncated, pn, lid)
    }
  }

  // Cliente achado pelo waLid com telefone ainda curto
  if (lidCliente && isTruncatedPhone(lidCliente.telefone, pn)) {
    return rekeyClienteToPn(empresaId, lidCliente, pn, lid)
  }

  if (lidCliente && pnCliente && lidCliente.id !== pnCliente.id) {
    const lidConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: lidCliente.telefone } },
    })
    const pnConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    if (lidConv && pnConv) {
      const lidPreviewAt = lidConv.ultimaPreviewAt?.getTime() ?? 0
      const pnPreviewAt = pnConv.ultimaPreviewAt?.getTime() ?? 0
      const preferLidPreview = lidPreviewAt > pnPreviewAt
      await prisma.conversas.update({
        where: { id: pnConv.id },
        data: {
          atendimentoHumano: pnConv.atendimentoHumano || lidConv.atendimentoHumano,
          pendentePainel: pnConv.pendentePainel || lidConv.pendentePainel,
          ultimaMsgClienteAt:
            (pnConv.ultimaMsgClienteAt?.getTime() ?? 0) >= (lidConv.ultimaMsgClienteAt?.getTime() ?? 0)
              ? pnConv.ultimaMsgClienteAt
              : lidConv.ultimaMsgClienteAt,
          ...(preferLidPreview
            ? {
                ultimaPreview: lidConv.ultimaPreview,
                ultimaPreviewAt: lidConv.ultimaPreviewAt,
                ultimaPreviewDir: lidConv.ultimaPreviewDir,
                ultimaPreviewStatus: lidConv.ultimaPreviewStatus,
              }
            : {}),
          naoLidas: Math.max(pnConv.naoLidas ?? 0, lidConv.naoLidas ?? 0),
          escondidaPainel: false,
        },
      })
      await prisma.conversas.delete({ where: { id: lidConv.id } })
    } else if (lidConv && !pnConv) {
      await prisma.conversas.update({
        where: { id: lidConv.id },
        data: { telefone: pn, clienteId: pnCliente.id },
      })
    }
    await prisma.mensagem.updateMany({
      where: { empresaId, telefone: lidCliente.telefone },
      data: { telefone: pn },
    })
    await prisma.pedido.updateMany({
      where: { clienteId: lidCliente.id },
      data: { clienteId: pnCliente.id },
    })
    await prisma.cliente.update({
      where: { id: pnCliente.id },
      data: {
        waLid: lid,
        nome: pnCliente.nome || lidCliente.nome,
        empresaNome: pnCliente.empresaNome || lidCliente.empresaNome,
        tipoContato: pnCliente.tipoContato || lidCliente.tipoContato,
        salvo: pnCliente.salvo || lidCliente.salvo,
        bloqueado: pnCliente.bloqueado || lidCliente.bloqueado,
      },
    })
    await prisma.cliente.delete({ where: { id: lidCliente.id } })
    return pn
  }

  if (lidCliente && !pnCliente) {
    return rekeyClienteToPn(empresaId, lidCliente, pn, lid)
  }

  if (!lidCliente && pnCliente) {
    await prisma.cliente.update({
      where: { id: pnCliente.id },
      data: { waLid: lid },
    })
    await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
    return pn
  }

  await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
  return pn
}

export function messageTelefoneFilter(telefone: string, waLid?: string | null) {
  const ids = [telefone.replace(/\D/g, '')]
  if (waLid) ids.push(waLid.replace(/\D/g, ''))
  return [...new Set(ids.filter(Boolean))]
}

/** Cache em memória: nomes vindos do WhatsApp (contacts/chats) por dígitos. */
const contactNameByPeer = new Map<string, string>()

function peerNameKey(empresaId: string, digits: string) {
  return `${empresaId}:${digits.replace(/\D/g, '')}`
}

export function rememberContactName(empresaId: string, digits: string, nome: string) {
  const d = digits.replace(/\D/g, '')
  const n = nome.trim().slice(0, 120)
  if (!d || !n) return
  contactNameByPeer.set(peerNameKey(empresaId, d), n)
}

export function recallContactName(empresaId: string, digits: string) {
  const d = digits.replace(/\D/g, '')
  if (!d) return null
  return contactNameByPeer.get(peerNameKey(empresaId, d)) || null
}

/**
 * Grava o nome do WhatsApp no(s) cliente(s) PN/LID.
 * Não sobrescreve contato salvo manualmente no painel (salvo=true),
 * a menos que venha da agenda (`fromAddressBook`).
 */
/** Nome útil do WA (agenda/notify) — ignora máscara +55∙∙∙∙ e placeholders. */
export function isUsefulWaName(nome: string | null | undefined) {
  const n = (nome || '').trim()
  if (!n) return false
  if (/^contato\s*whatsapp$/i.test(n)) return false
  if (/^canal$/i.test(n)) return false
  // máscara de privacidade do WhatsApp (+55∙∙∙∙∙∙∙∙10) ou só dígitos
  if (/^\+?\d[\d\s.∙·*_xX-]{5,}$/u.test(n)) return false
  return true
}

export async function applyPeerNome(
  empresaId: string,
  opts: {
    nome: string
    telefone?: string | null
    waLid?: string | null
    fromAddressBook?: boolean
  },
) {
  const nome = opts.nome.trim().slice(0, 120)
  if (!isUsefulWaName(nome)) return 0
  const keys = [...new Set(
    [opts.telefone, opts.waLid]
      .map((v) => (v || '').replace(/\D/g, ''))
      .filter(Boolean),
  )]
  if (!keys.length) return 0
  for (const k of keys) rememberContactName(empresaId, k, nome)

  const clients = await prisma.cliente.findMany({
    where: {
      empresaId,
      OR: [{ telefone: { in: keys } }, { waLid: { in: keys } }],
    },
  })
  let n = 0
  for (const c of clients) {
    const cur = (c.nome || '').trim()
    if (cur === nome) continue
    // agenda do WA sobrescreve nome fraco; salvo no painel só se ainda não tem nome útil
    if (c.salvo && isUsefulWaName(cur)) continue
    if (isUsefulWaName(cur) && !opts.fromAddressBook) continue
    await prisma.cliente.update({ where: { id: c.id }, data: { nome } })
    n += 1
  }
  return n
}

/** Clientes sem nome útil (placeholder / máscara / vazio), exclui canal/grupo. */
export async function listNamelessClientes(empresaId: string, take = 5000) {
  const rows = await prisma.cliente.findMany({
    where: {
      empresaId,
      tipoContato: { notIn: ['canal', 'grupo'] },
    },
    select: { id: true, telefone: true, waLid: true, nome: true, salvo: true },
    take: Math.min(Math.max(take, 1), 5000),
    orderBy: { updatedAt: 'desc' },
  })
  return rows.filter((c) => !c.salvo && !isUsefulWaName(c.nome))
}
