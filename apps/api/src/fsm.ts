import { prisma } from './db.js'
import { getConfig, sendBlock, trySendBlock } from './blocks.js'
import type { Incoming } from './incoming.js'
import { emptyOrderCtx } from './order-context.js'
import {
  beginSmartPedido,
  finalizePedidoFromAuto,
  handleOrderStep,
  lastOrderStatus,
  startOrder,
} from './order-flow.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendText } from './wa-ui.js'
import { sendWhatsApp } from './whatsapp-client.js'
import { applyPeerNome, isLikelyLid, isNonDmPeer, recallContactName } from './peer-identity.js'
import {
  handleAutomacaoIncoming,
  pickPrimaryAutomacao,
  startAutomacao,
  tryMatchComandoDireto,
  tryMatchGlobalIntent,
  tryMatchLojaTriggers,
} from './automacao-runtime.js'
import { aprendizado } from './aprendizado/instancia.js'

export type { Incoming } from './incoming.js'

const IDLE_MS = 12 * 60 * 60 * 1000

function normalizeCmd(s: string) {
  return s.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
}

/** Cumprimento curto (não deve disparar ramo de cardápio/pedido). */
function isGreeting(cmd: string) {
  const t = cmd.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
  return /^(oi|ola|oie|opa|hey|e ai|eai|bom dia|boa tarde|boa noite)(\s|$)/u.test(t)
}

function toDigits(telefone: string) {
  return telefone.replace(/\D/g, '')
}

export async function ensureConversation(tenant: TenantSnap, telefone: string, nome?: string) {
  const nomeResolved =
    (nome || recallContactName(tenant.empresaId, telefone) || '').trim() || null
  let cliente = await prisma.cliente.findUnique({
    where: { empresaId_telefone: { empresaId: tenant.empresaId, telefone } },
  })
  if (!cliente) {
    cliente = await prisma.cliente.create({
      data: {
        empresaId: tenant.empresaId,
        telefone,
        nome: nomeResolved,
        waLid: isLikelyLid(telefone) ? telefone : null,
      },
    })
  } else {
    if (nomeResolved) {
      await applyPeerNome(tenant.empresaId, {
        nome: nomeResolved,
        telefone,
        waLid: cliente.waLid,
      })
      if (!cliente.nome) {
        cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: cliente.id } })
      }
    }
    if (isLikelyLid(telefone) && !cliente.waLid) {
      cliente = await prisma.cliente.update({ where: { id: cliente.id }, data: { waLid: telefone } })
    }
  }

  let conv = await prisma.conversas.findUnique({
    where: { empresaId_telefone: { empresaId: tenant.empresaId, telefone } },
  })
  if (!conv) {
    conv = await prisma.conversas.create({
      data: {
        empresaId: tenant.empresaId,
        clienteId: cliente.id,
        telefone,
        estado: 'idle',
      },
    })
  } else if (conv.escondidaPainel) {
    // nova msg do cliente → volta pra inbox
    conv = await prisma.conversas.update({
      where: { id: conv.id },
      data: { escondidaPainel: false },
    })
  }
  return { cliente, conv }
}

async function touchCliente(convId: string) {
  await prisma.conversas.update({
    where: { id: convId },
    data: { ultimaMsgClienteAt: new Date() },
  })
}

async function sendMainMenu(tenant: TenantSnap, to: string, convId: string) {
  await prisma.conversas.update({
    where: { id: convId },
    data: { estado: 'menu', falhasSeguidas: 0, contextoJson: JSON.stringify(emptyOrderCtx()) },
  })
  await sendBlock(tenant, to, 'inicio', 'saudacao', { empresa: tenant.nome })
  await sendBlock(tenant, to, 'opcoes', 'menu_principal')
}

function autoHooks() {
  return {
    sendCardapio,
    sendHorario,
    startOrder,
    beginSmartPedido,
    finalizePedidoFromAuto,
    handoffHuman,
    sendMainMenu,
  }
}

/** Abre automação ativa se existir; senão menu clássico. */
async function startBotOrMenu(tenant: TenantSnap, to: string, convId: string, contextoJson: string) {
  const has = await pickPrimaryAutomacao(tenant.empresaId)
  if (has) {
    const ok = await startAutomacao(autoHooks(), tenant, to, convId, contextoJson, has.id)
    if (ok) return
  }
  await sendMainMenu(tenant, to, convId)
}

async function sendCardapio(tenant: TenantSnap, to: string) {
  const cfg = await getConfig(tenant.empresaId)
  const url = cfg?.siteCardapioUrl || 'https://donsalerno.vercel.app'
  await sendText(
    tenant,
    to,
    `Cardápio da ${tenant.nome}:\nPizzas e bebidas.\nVeja tudo: ${url}\n\nDigite *menu* para voltar.`,
  )
}

async function sendHorario(tenant: TenantSnap, to: string) {
  const cfg = await getConfig(tenant.empresaId)
  const endereco = cfg?.enderecoTexto || 'Endereço não configurado'
  await sendText(
    tenant,
    to,
    `*${tenant.nome}*\nHorário: terça fechado; demais dias 18h–23h (Brasília).\nEndereço: ${endereco}\n\nDigite *menu* para voltar.`,
  )
  if (cfg?.lat != null && cfg?.lng != null) {
    await sendWhatsApp(tenant, to, {
      type: 'location',
      location: {
        latitude: cfg.lat,
        longitude: cfg.lng,
        name: tenant.nome,
        address: endereco,
      },
    })
  }
}

async function handoffHuman(tenant: TenantSnap, to: string, convId: string) {
  await prisma.conversas.update({
    where: { id: convId },
    data: {
      atendimentoHumano: true,
      estado: 'humano',
      falhasSeguidas: 0,
      pendentePainel: true,
    },
  })
  await sendBlock(tenant, to, 'intermediacao', 'aviso_humano')
}

async function onUnknown(tenant: TenantSnap, to: string, convId: string) {
  const conv = await prisma.conversas.findUniqueOrThrow({ where: { id: convId } })
  const fails = conv.falhasSeguidas + 1
  await prisma.conversas.update({ where: { id: convId }, data: { falhasSeguidas: fails } })
  if (fails >= 2) {
    await sendWhatsApp(tenant, to, {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Não entendi. Quer falar com um atendente?' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'menu_atendente', title: 'Atendente' } },
            { type: 'reply', reply: { id: 'menu_voltar', title: 'Menu' } },
          ],
        },
      },
    })
    return
  }
  await sendMainMenu(tenant, to, convId)
}

async function handleMenuChoice(
  tenant: TenantSnap,
  to: string,
  id: string,
  convId: string,
  clienteId: string,
) {
  switch (id) {
    case 'menu_pedido':
      await beginSmartPedido(tenant, to, convId)
      return
    case 'menu_cardapio':
      await sendCardapio(tenant, to)
      await prisma.conversas.update({ where: { id: convId }, data: { falhasSeguidas: 0 } })
      return
    case 'menu_horario':
      await sendHorario(tenant, to)
      await prisma.conversas.update({ where: { id: convId }, data: { falhasSeguidas: 0 } })
      return
    case 'menu_meu_pedido':
      await lastOrderStatus(tenant, to, clienteId)
      return
    case 'menu_atendente':
      await handoffHuman(tenant, to, convId)
      return
    case 'menu_voltar':
      await sendMainMenu(tenant, to, convId)
      return
    default:
      await onUnknown(tenant, to, convId)
  }
}

export async function handleIncoming(
  tenant: TenantSnap,
  telefone: string,
  incoming: Incoming,
  profileName?: string,
) {
  // canais / grupos / comunidades: nunca bot, fora de hora ou atendimento automático
  if (isNonDmPeer(telefone)) return
  {
    const digits = telefone.replace(/\D/g, '')
    const peerTipo = await prisma.cliente.findFirst({
      where: {
        empresaId: tenant.empresaId,
        OR: [{ telefone: digits }, { waLid: digits }],
      },
      select: { tipoContato: true },
    })
    if (peerTipo?.tipoContato === 'canal' || peerTipo?.tipoContato === 'grupo') return
  }
  const { cliente, conv } = await ensureConversation(tenant, telefone, profileName)
  const now = Date.now()
  const stale =
    !conv.ultimaMsgClienteAt ||
    now - conv.ultimaMsgClienteAt.getTime() > IDLE_MS ||
    conv.estado === 'idle'
  await touchCliente(conv.id)

  if (cliente.bloqueado) {
    await prisma.conversas.update({
      where: { id: conv.id },
      data: { pendentePainel: true },
    })
    return
  }

  // Horário / status da loja: fila "Fora de hora" + auto-msg (uma vez por ciclo)
  // Motivos: fechada | pausada | fora_horario — o grid de horas sozinho não basta.
  const cfg = await getConfig(tenant.empresaId)
  const { lojaOperacional } = await import('./horario.js')
  const op = lojaOperacional(cfg)
  const parseTagsArr = (raw: string | null | undefined) => {
    try {
      const t = JSON.parse(raw || '[]')
      return Array.isArray(t) ? (t as string[]) : []
    } catch {
      return [] as string[]
    }
  }
  if (!op.aberta && !conv.atendimentoHumano) {
    const tags = parseTagsArr(conv.tagsJson)
    if (!tags.includes('fora_hora')) tags.push('fora_hora')
    await prisma.conversas.update({
      where: { id: conv.id },
      data: {
        pendentePainel: true,
        alertaJanela24h: true,
        tagsJson: JSON.stringify(tags),
        estado: 'fora_hora',
      },
    })
    const ctx = (() => {
      try {
        return JSON.parse(conv.contextoJson || '{}') as Record<string, unknown>
      } catch {
        return {}
      }
    })()
    if (!ctx.foraHoraAvisado) {
      const msg = (cfg?.msgForaHora || '').trim()
      // Sem texto configurado = não manda nada (evita fallback genérico)
      if (msg) {
        await sendText(tenant, toDigits(telefone), msg)
      }
      await prisma.conversas.update({
        where: { id: conv.id },
        data: { contextoJson: JSON.stringify({ ...ctx, foraHoraAvisado: true }) },
      })
    }
    // ainda permite pedir atendente / menu
    if (incoming.kind === 'text') {
      const cmd = normalizeCmd(incoming.text)
      if (cmd === 'atendente') {
        await handoffHuman(tenant, toDigits(telefone), conv.id)
      }
    }
    return
  }

  // Loja voltou a operar: tira a tag grudenta senão a conversa fica presa em "Fora de hora"
  {
    const tags = parseTagsArr(conv.tagsJson)
    if (tags.includes('fora_hora') || conv.estado === 'fora_hora') {
      const nextTags = tags.filter((t) => t !== 'fora_hora')
      let ctx: Record<string, unknown> = {}
      try {
        ctx = JSON.parse(conv.contextoJson || '{}') as Record<string, unknown>
      } catch {
        ctx = {}
      }
      const { foraHoraAvisado: _drop, ...ctxRest } = ctx
      await prisma.conversas.update({
        where: { id: conv.id },
        data: {
          tagsJson: JSON.stringify(nextTags),
          ...(conv.estado === 'fora_hora' ? { estado: 'idle' } : {}),
          contextoJson: JSON.stringify(ctxRest),
        },
      })
      conv.tagsJson = JSON.stringify(nextTags)
      if (conv.estado === 'fora_hora') conv.estado = 'idle'
      conv.contextoJson = JSON.stringify(ctxRest)
    }
  }

  if (conv.atendimentoHumano) {
    await prisma.conversas.update({
      where: { id: conv.id },
      data: { pendentePainel: true },
    })
    return
  }

  const to = toDigits(telefone)
  const hooks = autoHooks()

  // Comandos globais
  if (incoming.kind === 'text') {
    const cmd = normalizeCmd(incoming.text)
    if (cmd === 'cancelar') {
      await prisma.conversas.update({
        where: { id: conv.id },
        data: { estado: 'idle', contextoJson: JSON.stringify(emptyOrderCtx()), falhasSeguidas: 0 },
      })
      await startBotOrMenu(tenant, to, conv.id, JSON.stringify(emptyOrderCtx()))
      return
    }
    if (cmd === 'atendente') {
      await handoffHuman(tenant, to, conv.id)
      return
    }
    if (cmd === 'menu' || cmd === 'voltar') {
      await startBotOrMenu(tenant, to, conv.id, JSON.stringify(emptyOrderCtx()))
      return
    }
  }

  if (incoming.kind === 'media') {
    // Se a automação espera intenção/enquete, o runtime responde (não engole em silêncio).
    if (conv.estado === 'auto') {
      const freshMedia = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })
      const handledMedia = await handleAutomacaoIncoming(
        hooks,
        tenant,
        to,
        conv.id,
        freshMedia.contextoJson,
        incoming,
      )
      if (handledMedia) return
    }
    // Bloco Fluxos → Início → "Resposta a mídia" (pausar = não responde)
    const sent = await trySendBlock(tenant, to, 'inicio', 'resposta_midia')
    if (sent) await startBotOrMenu(tenant, to, conv.id, conv.contextoJson)
    return
  }

  // Pedido pronto (Comando Direto) — antes do fluxo normal / saudação.
  if (incoming.kind === 'text' && !conv.estado.startsWith('pedido_')) {
    const freshCmd = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })
    const cmdHit = await tryMatchComandoDireto(
      hooks,
      tenant,
      to,
      conv.id,
      freshCmd.contextoJson,
      incoming.text,
    )
    if (cmdHit) return
  }

  // Loja é universal: também no meio do pedido (senão "faz entrega" vira opção do quiz).
  if (incoming.kind === 'text') {
    if (await tryMatchLojaTriggers(tenant, to, incoming.text)) return
  }

  // Fluxo de pedido
  if (conv.estado.startsWith('pedido_')) {
    const handled = await handleOrderStep(
      tenant,
      to,
      conv.id,
      cliente.id,
      conv.estado,
      conv.contextoJson,
      incoming,
    )
    if (handled) return
  }

  // Automação custom (aguardando intenção / enquete)
  if (conv.estado === 'auto') {
    const fresh = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })
    const handled = await handleAutomacaoIncoming(
      hooks,
      tenant,
      to,
      conv.id,
      fresh.contextoJson,
      incoming,
    )
    if (handled) return
  }

  if (incoming.kind === 'button' || incoming.kind === 'list') {
    // botões da automação (auto_opt_*)
    if (incoming.id.startsWith('auto_opt_')) {
      const fresh = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })
      const handled = await handleAutomacaoIncoming(
        hooks,
        tenant,
        to,
        conv.id,
        fresh.contextoJson,
        incoming,
      )
      if (handled) return
    }
    await handleMenuChoice(tenant, to, incoming.id, conv.id, cliente.id)
    return
  }

  // Pin fora do pedido: silêncio. A dica antiga (“Para usar a localização…”)
  // re-disparava o gatilho Loja (palavra localização) e ping-pong entre 2 sessões.
  if (incoming.kind === 'location' && !conv.estado.startsWith('pedido_')) {
    return
  }

  if (incoming.kind === 'text') {
    const cmd = normalizeCmd(incoming.text)
    const fresh = await prisma.conversas.findUniqueOrThrow({ where: { id: conv.id } })

    // Texto livre → intenção global (ex.: “me vê o cardápio”)
    // Cumprimentos não entram no match (evita "oi"∈"noite" e ramo errado).
    // Loja já foi tentada acima (antes do pedido/auto).
    if (!isGreeting(cmd)) {
      const matched = await tryMatchGlobalIntent(
        hooks,
        tenant,
        to,
        conv.id,
        fresh.contextoJson,
        incoming.text,
      )
      if (matched) return
    }

    if (isGreeting(cmd) || stale) {
      await startBotOrMenu(tenant, to, conv.id, fresh.contextoJson)
      return
    }
  }

  if (incoming.kind === 'text') {
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: conv.id,
      texto: incoming.text,
      origem: 'global',
    })
  }
  await onUnknown(tenant, to, conv.id)
}
