import { prisma } from './db.js'
import {
  matchEnqueteOption,
  matchIntentRamos,
  nextLinearStep,
  parseFluxoDoc,
  readAutoCtx,
  writeAutoCtx,
  type AutoCtx,
  type FluxoStep,
} from './automacao-fluxo.js'
import { isBaileysOpen, sendBaileysMedia, sendBaileysTyping } from './baileys/manager.js'
import { readAnexoFile } from './bloco-anexos.js'
import type { Incoming } from './incoming.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendText } from './wa-ui.js'

type RuntimeHooks = {
  sendCardapio: (tenant: TenantSnap, to: string) => Promise<void>
  sendHorario: (tenant: TenantSnap, to: string) => Promise<void>
  startOrder: (tenant: TenantSnap, to: string, convId: string) => Promise<void>
  handoffHuman: (tenant: TenantSnap, to: string, convId: string) => Promise<void>
  sendMainMenu: (tenant: TenantSnap, to: string, convId: string) => Promise<void>
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, Math.min(Math.max(0, ms), 20_000)))
}

async function loadAutomacao(empresaId: string, automacaoId: string) {
  return prisma.automacao.findFirst({
    where: { id: automacaoId, empresaId, ativo: true },
  })
}

export async function pickPrimaryAutomacao(empresaId: string) {
  return prisma.automacao.findFirst({
    where: { empresaId, ativo: true },
    orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
  })
}

async function saveConvAuto(
  convId: string,
  contextoJson: string,
  auto: AutoCtx | null,
  estado: string,
  falhasSeguidas?: number,
) {
  await prisma.conversas.update({
    where: { id: convId },
    data: {
      estado,
      contextoJson: writeAutoCtx(contextoJson, auto),
      ...(falhasSeguidas != null ? { falhasSeguidas } : {}),
    },
  })
}

async function humanPause(tenant: TenantSnap, to: string, step: FluxoStep) {
  const ms = step.delayMs || (step.tipo === 'digitando' ? 1600 : 0)
  if (step.digitando || step.tipo === 'digitando') {
    await sendBaileysTyping(tenant.empresaId, to, ms || 1200)
    return
  }
  if (ms > 0) await sleep(ms)
}

async function runAcao(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  step: FluxoStep,
  automacaoId: string,
) {
  const acao = step.acao
  if (!acao) return
  if (acao === 'cardapio') await hooks.sendCardapio(tenant, to)
  else if (acao === 'horario') await hooks.sendHorario(tenant, to)
  else if (acao === 'pedido') await hooks.startOrder(tenant, to, convId)
  else if (acao === 'atendente') await hooks.handoffHuman(tenant, to, convId)
  else if (acao === 'menu') await hooks.sendMainMenu(tenant, to, convId)
  else if (acao === 'arquivo') {
    if (!isBaileysOpen(tenant.empresaId)) {
      if (step.texto.trim()) await sendText(tenant, to, step.texto)
      return
    }
    const caption = step.texto.trim() || undefined
    for (const a of step.anexos) {
      const buf = readAnexoFile(tenant.empresaId, automacaoId, a.file)
      if (!buf) continue
      try {
        await sendBaileysMedia(tenant.empresaId, to, {
          tipo: a.tipo,
          buffer: buf,
          mime: a.mime,
          nome: a.nome,
          caption,
        })
      } catch (e) {
        console.error('[automacao] falha ao enviar arquivo', a.nome, e)
      }
    }
  }
}

/** Executa a partir de um passo até precisar de resposta do cliente ou encerrar. */
export async function resumeAutomacaoFromStep(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  contextoJson: string,
  automacaoId: string,
  startStepId: string | null,
) {
  const row = await loadAutomacao(tenant.empresaId, automacaoId)
  if (!row) {
    await saveConvAuto(convId, contextoJson, null, 'idle')
    await hooks.sendMainMenu(tenant, to, convId)
    return
  }
  const { steps } = parseFluxoDoc(row.fluxoJson)
  if (!steps.length) {
    await saveConvAuto(convId, contextoJson, null, 'idle')
    await hooks.sendMainMenu(tenant, to, convId)
    return
  }

  let step: FluxoStep | null =
    (startStepId ? steps.find((s) => s.id === startStepId) : null) ?? steps[0] ?? null
  let guard = 0
  let ctxJson = contextoJson

  while (step && guard++ < 24) {
    if (step.tipo === 'digitando' || step.tipo === 'espera') {
      await humanPause(tenant, to, step)
      step = nextLinearStep(steps, step.id)
      continue
    }

    if (step.tipo === 'mensagem' || step.tipo === 'encerrar') {
      if (step.digitando && step.tipo === 'mensagem') {
        await sendBaileysTyping(tenant.empresaId, to, step.delayMs || 900)
      } else if (step.delayMs > 0) {
        await sleep(step.delayMs)
      }
      if (step.texto.trim()) await sendText(tenant, to, step.texto)
      if (step.tipo === 'encerrar') {
        await saveConvAuto(convId, ctxJson, null, 'idle', 0)
        return
      }
      step = nextLinearStep(steps, step.id)
      continue
    }

    if (step.tipo === 'acao') {
      if (step.digitando) await sendBaileysTyping(tenant.empresaId, to, step.delayMs || 700)
      else if (step.delayMs > 0) await sleep(step.delayMs)
      await runAcao(hooks, tenant, to, convId, step, automacaoId)
      // pedido/atendente/menu assumem o estado da conversa
      if (step.acao === 'pedido' || step.acao === 'atendente' || step.acao === 'menu') {
        const cur = await prisma.conversas.findUnique({ where: { id: convId } })
        if (cur) {
          await prisma.conversas.update({
            where: { id: convId },
            data: { contextoJson: writeAutoCtx(cur.contextoJson, null) },
          })
        }
        return
      }
      step = nextLinearStep(steps, step.id)
      continue
    }

    if (step.tipo === 'enquete') {
      if (step.digitando) await sendBaileysTyping(tenant.empresaId, to, step.delayMs || 700)
      else if (step.delayMs > 0) await sleep(step.delayMs)
      const opts = step.opcoes.length ? step.opcoes : ['Opção 1', 'Opção 2']
      if (opts.length <= 3) {
        await sendButtons(
          tenant,
          to,
          step.texto || 'Escolha uma opção:',
          opts.map((title, i) => ({ id: `auto_opt_${step!.id}_${i}`, title })),
        )
      } else {
        await sendList(
          tenant,
          to,
          step.texto || 'Escolha uma opção:',
          'Ver opções',
          opts.map((title, i) => ({ id: `auto_opt_${step!.id}_${i}`, title })),
        )
      }
      const auto: AutoCtx = { automacaoId, waitingStepId: step.id, falhas: 0 }
      await saveConvAuto(convId, ctxJson, auto, 'auto', 0)
      return
    }

    if (step.tipo === 'intencao') {
      const auto: AutoCtx = { automacaoId, waitingStepId: step.id, falhas: 0 }
      await saveConvAuto(convId, ctxJson, auto, 'auto', 0)
      return
    }

    step = nextLinearStep(steps, step.id)
  }

  await saveConvAuto(convId, ctxJson, null, 'idle', 0)
}

export async function startAutomacao(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  contextoJson: string,
  automacaoId?: string,
) {
  const row = automacaoId
    ? await loadAutomacao(tenant.empresaId, automacaoId)
    : await pickPrimaryAutomacao(tenant.empresaId)
  if (!row) return false
  const { steps } = parseFluxoDoc(row.fluxoJson)
  if (!steps.length) return false
  await resumeAutomacaoFromStep(hooks, tenant, to, convId, contextoJson, row.id, steps[0]!.id)
  return true
}

/** Procura intenção em todas as automações ativas (texto livre). */
export async function tryMatchGlobalIntent(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  contextoJson: string,
  userText: string,
) {
  const list = await prisma.automacao.findMany({
    where: { empresaId: tenant.empresaId, ativo: true },
    orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
  })
  let best: { automacaoId: string; nextStepId: string; score: number } | null = null
  for (const a of list) {
    const { steps } = parseFluxoDoc(a.fluxoJson)
    for (const s of steps) {
      if (s.tipo !== 'intencao') continue
      const hit = matchIntentRamos(userText, s.ramos)
      if (!hit?.ramo.nextStepId) continue
      if (!best || hit.score > best.score) {
        best = { automacaoId: a.id, nextStepId: hit.ramo.nextStepId, score: hit.score }
      }
    }
  }
  if (!best) return false
  await resumeAutomacaoFromStep(
    hooks,
    tenant,
    to,
    convId,
    contextoJson,
    best.automacaoId,
    best.nextStepId,
  )
  return true
}

export async function handleAutomacaoIncoming(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  contextoJson: string,
  incoming: Incoming,
): Promise<boolean> {
  const auto = readAutoCtx(contextoJson)
  if (!auto?.waitingStepId) return false

  const row = await loadAutomacao(tenant.empresaId, auto.automacaoId)
  if (!row) {
    await saveConvAuto(convId, contextoJson, null, 'idle')
    return false
  }
  const { steps } = parseFluxoDoc(row.fluxoJson)
  const waiting = steps.find((s) => s.id === auto.waitingStepId)
  if (!waiting) {
    await saveConvAuto(convId, contextoJson, null, 'idle')
    return false
  }

  let userText = ''
  if (incoming.kind === 'text') userText = incoming.text
  else if (incoming.kind === 'button' || incoming.kind === 'list') {
    userText = incoming.title || incoming.id
    // botão gerado: auto_opt_{stepId}_{i}
    const m = /^auto_opt_(.+)_(\d+)$/.exec(incoming.id)
    if (m && m[1] === waiting.id) {
      const idx = Number(m[2])
      if (waiting.tipo === 'enquete' && idx >= 0 && idx < waiting.opcoes.length) {
        const next = nextLinearStep(steps, waiting.id)
        await resumeAutomacaoFromStep(
          hooks,
          tenant,
          to,
          convId,
          writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
          auto.automacaoId,
          next?.id ?? null,
        )
        return true
      }
    }
  } else {
    return true // engole mídia/location enquanto espera
  }

  if (waiting.tipo === 'enquete') {
    const idx = matchEnqueteOption(userText, waiting.opcoes)
    if (idx >= 0) {
      const next = nextLinearStep(steps, waiting.id)
      await resumeAutomacaoFromStep(
        hooks,
        tenant,
        to,
        convId,
        writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
        auto.automacaoId,
        next?.id ?? null,
      )
      return true
    }
  }

  if (waiting.tipo === 'intencao') {
    const hit = matchIntentRamos(userText, waiting.ramos)
    if (hit?.ramo.nextStepId) {
      await resumeAutomacaoFromStep(
        hooks,
        tenant,
        to,
        convId,
        writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
        auto.automacaoId,
        hit.ramo.nextStepId,
      )
      return true
    }
    const falhas = auto.falhas + 1
    if (waiting.fallbackNextId && falhas >= 2) {
      await resumeAutomacaoFromStep(
        hooks,
        tenant,
        to,
        convId,
        writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
        auto.automacaoId,
        waiting.fallbackNextId,
      )
      return true
    }
    await saveConvAuto(
      convId,
      contextoJson,
      { ...auto, falhas },
      'auto',
      falhas,
    )
    await sendText(
      tenant,
      to,
      falhas >= 2
        ? 'Ainda não entendi. Pode repetir de outro jeito? Ou digite *menu* / *atendente*.'
        : 'Não entendi bem. Pode falar de outra forma? (ex.: “quero o cardápio”)',
    )
    return true
  }

  return true
}
