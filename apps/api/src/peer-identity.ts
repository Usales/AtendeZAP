import { prisma } from './db.js'

/** Heurística: LID WhatsApp (não é celular BR com DDI 55). */
export function isLikelyLid(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 15 || (d.length >= 14 && !d.startsWith('55'))
}

export function isPhoneNumber(digits: string) {
  const d = digits.replace(/\D/g, '')
  return d.length >= 10 && d.length <= 13 && (d.startsWith('55') || d.length <= 11)
}

/**
 * Unifica identidade LID → PN no banco.
 * Reescreve Cliente/Conversas/Mensagem e devolve o telefone canônico (PN).
 */
export async function mergePeerIdentity(empresaId: string, lidDigits: string, pnDigits: string) {
  const lid = lidDigits.replace(/\D/g, '')
  const pn = pnDigits.replace(/\D/g, '')
  if (!lid || !pn || lid === pn) return pn

  const lidCliente = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: lid } },
  })
  const pnCliente = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId, telefone: pn } },
  })

  if (lidCliente && pnCliente && lidCliente.id !== pnCliente.id) {
    // funde: move conversas/pedidos para o PN e apaga o LID
    const lidConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: lid } },
    })
    const pnConv = await prisma.conversas.findUnique({
      where: { empresaId_telefone: { empresaId, telefone: pn } },
    })
    if (lidConv && pnConv) {
      await prisma.conversas.update({
        where: { id: pnConv.id },
        data: {
          atendimentoHumano: pnConv.atendimentoHumano || lidConv.atendimentoHumano,
          pendentePainel: pnConv.pendentePainel || lidConv.pendentePainel,
          ultimaMsgClienteAt:
            (pnConv.ultimaMsgClienteAt?.getTime() ?? 0) >= (lidConv.ultimaMsgClienteAt?.getTime() ?? 0)
              ? pnConv.ultimaMsgClienteAt
              : lidConv.ultimaMsgClienteAt,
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
    await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
    await prisma.pedido.updateMany({ where: { clienteId: lidCliente.id }, data: { clienteId: pnCliente.id } })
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
    await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
    await prisma.conversas.updateMany({
      where: { empresaId, telefone: lid },
      data: { telefone: pn },
    })
    await prisma.cliente.update({
      where: { id: lidCliente.id },
      data: { telefone: pn, waLid: lid },
    })
    return pn
  }

  if (!lidCliente && pnCliente) {
    await prisma.cliente.update({
      where: { id: pnCliente.id },
      data: { waLid: lid },
    })
    await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
    return pn
  }

  // nenhum cliente ainda — só reassocia msgs órfãs
  await prisma.mensagem.updateMany({ where: { empresaId, telefone: lid }, data: { telefone: pn } })
  return pn
}

export function messageTelefoneFilter(telefone: string, waLid?: string | null) {
  const ids = [telefone.replace(/\D/g, '')]
  if (waLid) ids.push(waLid.replace(/\D/g, ''))
  return [...new Set(ids.filter(Boolean))]
}
