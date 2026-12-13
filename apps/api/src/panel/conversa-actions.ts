import { prisma } from '../db.js'
import { tenantByPhoneNumberId } from '../tenant-cache.js'
import { sendFromPanel } from '../whatsapp-client.js'
import { emptyOrderCtx } from '../order-context.js'
import { isGhostDmRow } from './conversa-dto.js'

export const MSG_ENCERRAR_DEFAULT =
  'Atendimento encerrado. O assistente automático voltou. Digite *menu*.'

export function resolveMsgEncerrar(textosJson: string | null | undefined): string {
  try {
    const t = JSON.parse(textosJson || '{}') as { msgEncerrarAtendimento?: unknown }
    const v =
      typeof t.msgEncerrarAtendimento === 'string' ? t.msgEncerrarAtendimento.trim() : ''
    return (v || MSG_ENCERRAR_DEFAULT).slice(0, 500)
  } catch {
    return MSG_ENCERRAR_DEFAULT
  }
}

export async function encerrarConversa(empresaId: string, id: string, aviso = true) {
  const conv = await prisma.conversas.findFirst({
    where: { id, empresaId },
    include: { cliente: { select: { tipoContato: true, salvo: true } } },
  })
  if (!conv) return null
  const ghost = isGhostDmRow(conv)
  const updated = await prisma.conversas.update({
    where: { id },
    data: {
      atendimentoHumano: false,
      estado: 'idle',
      pendentePainel: false,
      // fantasma: esconde; conversa real: mantém na inbox
      escondidaPainel: ghost,
      atendenteId: null,
      naoLidas: 0,
      contextoJson: JSON.stringify(emptyOrderCtx()),
    },
  })
  // não manda aviso pra stub de grupo / quem nunca falou 1:1
  if (aviso && !ghost && conv.ultimaMsgClienteAt) {
    const [conta, cfg] = await Promise.all([
      prisma.whatsappConta.findUnique({ where: { empresaId } }),
      prisma.configuracao.findUnique({
        where: { empresaId },
        select: { textosJson: true },
      }),
    ])
    if (conta) {
      const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
      if (tenant) {
        try {
          await sendFromPanel(tenant, conv.telefone, resolveMsgEncerrar(cfg?.textosJson))
        } catch {
          /* ignore */
        }
      }
    }
  }
  return updated
}
