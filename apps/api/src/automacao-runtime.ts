import { prisma } from './db.js'
import {
  enqueteTitulos,
  entryStepId,
  matchComandoDiretoPrefix,
  matchEnqueteOption,
  matchIntentRamos,
  nextLinearStep,
  parseFluxoDoc,
  parseReadyPedidoText,
  readAutoCtx,
  writeAutoCtx,
  type AutoCtx,
  type FluxoStep,
  type IntentRamo,
  type PedidoPergunta,
} from './automacao-fluxo.js'
import { aprendizado } from './aprendizado/instancia.js'
import { isBaileysOpen, sendBaileysMedia, sendBaileysTyping } from './baileys/manager.js'
import { getConfig } from './blocks.js'
import { readAnexoFile } from './bloco-anexos.js'
import { buildLojaCampoReply } from './loja-replies.js'
import type { Incoming } from './incoming.js'
import { parseCtx, type OrderCtx } from './order-context.js'
import { appendObservacaoLinha, setQuizBranchHandler } from './order-flow.js'
import type { TenantSnap } from './tenant-cache.js'
import { sendButtons, sendList, sendLocation, sendText } from './wa-ui.js'

type RuntimeHooks = {
  sendCardapio: (tenant: TenantSnap, to: string) => Promise<void>
  sendHorario: (tenant: TenantSnap, to: string) => Promise<void>
  startOrder: (tenant: TenantSnap, to: string, convId: string) => Promise<void>
  beginSmartPedido: (
    tenant: TenantSnap,
    to: string,
    convId: string,
    prompt?: string,
    seedText?: string,
    perguntas?: PedidoPergunta[],
    carry?: OrderCtx,
    automacaoId?: string,
  ) => Promise<void>
  finalizePedidoFromAuto: (
    tenant: TenantSnap,
    to: string,
    convId: string,
    confirmMsg?: string,
  ) => Promise<boolean>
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

/** false = encerra o fluxo aqui (pedido/humano/menu ou finalizar falhou). */
async function runAcao(
  hooks: RuntimeHooks,
  tenant: TenantSnap,
  to: string,
  convId: string,
  step: FluxoStep,
  automacaoId: string,
  seedText?: string,
  contextoJson?: string,
): Promise<boolean> {
  const acao = step.acao
  if (!acao) return true
  if (acao === 'cardapio') await hooks.sendCardapio(tenant, to)
  else if (acao === 'horario') await hooks.sendHorario(tenant, to)
  else if (acao === 'pedido') {
    setQuizBranchHandler(async (cid, branchStepId, orderCtx) => {
      const ctxJson = JSON.stringify(orderCtx)
      await resumeAutomacaoFromStep(hooks, tenant, to, cid, ctxJson, automacaoId, branchStepId)
    })
    // Carry: respostas do quiz encadeado (vários Iniciar pedido). Sem itens velhos.
    const carry = parseCtx(contextoJson || '{}')
    await hooks.beginSmartPedido(
      tenant,
      to,
      convId,
      step.texto || undefined,
      seedText,
      step.perguntas,
      carry.fromSmartPedido ? carry : undefined,
      automacaoId,
    )
    return false
  } else if (acao === 'finalizar_pedido') {
    return hooks.finalizePedidoFromAuto(tenant, to, convId, step.texto || undefined)
  } else if (acao === 'atendente') {
    await hooks.handoffHuman(tenant, to, convId)
    return false
  } else if (acao === 'menu') {
    await hooks.sendMainMenu(tenant, to, convId)
    return false
  } else if (acao === 'arquivo') {
    if (!isBaileysOpen(tenant.empresaId)) {
      if (step.texto.trim()) await sendText(tenant, to, step.texto)
      return true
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
  return true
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
  const seedFromAuto = readAutoCtx(contextoJson)?.lastUserText

  while (step && guard++ < 24) {
    // Gatilho WhatsApp: só aponta a entrada — avança sem efeito.
    if (step.tipo === 'whatsapp') {
      step = nextLinearStep(steps, step.id)
      continue
    }

    // Comando Direto é listener global — se cair no caminho linear, só avança.
    if (step.tipo === 'comando_direto') {
      step = nextLinearStep(steps, step.id)
      continue
    }

    // Listeners globais — no linear só avançam.
    if (step.tipo === 'loja') {
      step = nextLinearStep(steps, step.id)
      continue
    }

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
      const cont = await runAcao(hooks, tenant, to, convId, step, automacaoId, seedFromAuto, ctxJson)
      // pedido / atendente / menu (e finalizar falho) assumem o estado — param o fluxo
      if (!cont) {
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
      const opts = enqueteTitulos(step.opcoes)
      const titles = opts.length ? opts : ['Opção 1', 'Opção 2']
      if (titles.length <= 3) {
        await sendButtons(
          tenant,
          to,
          step.texto || 'Escolha uma opção:',
          titles.map((title, i) => ({ id: `auto_opt_${step!.id}_${i}`, title })),
        )
      } else {
        await sendList(
          tenant,
          to,
          step.texto || 'Escolha uma opção:',
          'Ver opções',
          titles.map((title, i) => ({ id: `auto_opt_${step!.id}_${i}`, title })),
        )
      }
      const auto: AutoCtx = { automacaoId, waitingStepId: step.id, falhas: 0 }
      await saveConvAuto(convId, ctxJson, auto, 'auto', 0)
      return
    }

    if (step.tipo === 'pergunta_livre') {
      if (step.digitando) await sendBaileysTyping(tenant.empresaId, to, step.delayMs || 700)
      else if (step.delayMs > 0) await sleep(step.delayMs)
      await sendText(tenant, to, step.texto.trim() || 'Pode escrever sua resposta:')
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
  const startId = entryStepId(steps)
  if (!startId) return false
  await resumeAutomacaoFromStep(hooks, tenant, to, convId, contextoJson, row.id, startId)
  return true
}

/** Semear contexto do pedido a partir do texto pronto (antes de Finalizar pedido). */
function seedReadyPedidoCtx(contextoJson: string, userText: string): string {
  const parsed = parseReadyPedidoText(userText)
  let base: Record<string, unknown> = {}
  try {
    base = JSON.parse(contextoJson || '{}') as Record<string, unknown>
  } catch {
    base = {}
  }
  base.itens = parsed.itens
  base.fromSmartPedido = true
  base.observacoes = parsed.observacoes
  if (!base.tipo) base.tipo = 'retirada'
  return JSON.stringify(base)
}

/**
 * Pedido pronto via prefixo (nó Comando Direto).
 * Ex.: "Olá, Don Salerno! Segue meu pedido:…" → nextStepId (Finalizar pedido).
 */
export async function tryMatchComandoDireto(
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
  for (const a of list) {
    const { steps } = parseFluxoDoc(a.fluxoJson)
    for (const s of steps) {
      if (s.tipo !== 'comando_direto') continue
      if (!matchComandoDiretoPrefix(userText, s.texto)) continue
      const dest = s.nextStepId || s.nextStepIds?.[0] || null
      if (!dest) continue
      // Finalizar lê o contexto no banco — precisa gravar o seed antes.
      const seeded = writeAutoCtx(seedReadyPedidoCtx(contextoJson, userText), {
        automacaoId: a.id,
        waitingStepId: null,
        falhas: 0,
        lastUserText: userText.slice(0, 500),
      })
      await prisma.conversas.update({
        where: { id: convId },
        data: { contextoJson: seeded, estado: 'auto', falhasSeguidas: 0 },
      })
      await resumeAutomacaoFromStep(hooks, tenant, to, convId, seeded, a.id, dest)
      return true
    }
  }
  return false
}

function waLinksTo(steps: FluxoStep[], targetId: string): boolean {
  const wa = steps.find((s) => s.tipo === 'whatsapp')
  if (!wa) return false
  const outs =
    wa.nextStepIds?.length > 0 ? wa.nextStepIds : wa.nextStepId ? [wa.nextStepId] : []
  return outs.includes(targetId)
}

/** Cooldown só no mesmo campo (evita eco endereço↔pin; não bloqueia “entrega” depois de “pix”). */
const lojaReplyCooldown = new Map<string, number>()
const LOJA_COOLDOWN_MS = 12_000

const LOJA_FRASES_FALLBACK: Record<string, string[]> = {
  status: ['loja aberta', 'está aberta', 'vocês estão abertos', 'está aberto agora', 'a loja está aberta'],
  horario: [
    'que horas abre',
    'que hora abre',
    'horário',
    'horario',
    'que horas a loja abre',
    'abre que horas',
    'quando abre',
    'horário de funcionamento',
  ],
  lotada: ['está lotada', 'tem fila', 'lotado'],
  entrega: ['faz entrega', 'tem delivery', 'entregam', 'vocês entregam', 'fazem entrega', 'delivery'],
  retirada: ['posso retirar', 'tem retirada', 'buscar no local'],
  espera: ['quanto tempo', 'tempo de espera', 'demora quanto'],
  pix: ['chave pix', 'pix', 'qual o pix'],
  endereco: ['endereço', 'onde fica', 'qual o endereço', 'manda a localização'],
  cardapio: ['link do cardapio', 'site do cardapio', 'cardápio online'],
  fora_hora: ['fora do horario', 'já fechou', 'ainda abre'],
}

function isGreetingText(s: string) {
  const t = s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return /^(oi|ola|oie|opa|hey|e ai|eai|bom dia|boa tarde|boa noite)(\s|$)/u.test(t)
}

/**
 * Nó Dados da loja — gatilho universal (como Intenção), armado ao ligar no WhatsApp.
 * Responde com o dado da config e mantém o fluxo onde estava.
 * Checkboxes (lotada/entrega/retirada) só escolhem o texto on/off — nunca silenciam o gatilho.
 */
export async function tryMatchLojaTriggers(
  tenant: TenantSnap,
  to: string,
  userText: string,
): Promise<boolean> {
  // "boa tarde" etc. nunca disparam status/horário
  if (isGreetingText(userText)) return false

  const digits = to.replace(/\D/g, '')
  const list = await prisma.automacao.findMany({
    where: { empresaId: tenant.empresaId, ativo: true },
    orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
  })
  let best: { campo: string; score: number } | null = null
  for (const a of list) {
    const { steps } = parseFluxoDoc(a.fluxoJson)
    for (const s of steps) {
      if (s.tipo !== 'loja') continue
      if (!waLinksTo(steps, s.id)) continue
      const ramos = (s.ramos || [])
        .map((r) => {
          const id = r.rotulo || r.id
          const frases =
            r.frases?.length > 0 ? r.frases : LOJA_FRASES_FALLBACK[id] || LOJA_FRASES_FALLBACK[r.id] || []
          return { ...r, frases }
        })
        .filter((r) => r.frases.length)
      if (!ramos.length) continue
      const hit = matchIntentRamos(userText, ramos)
      if (!hit) continue
      const campo = hit.ramo.rotulo || hit.ramo.id
      const coolKey = `${tenant.empresaId}:${digits}:${campo}`
      if (Date.now() < (lojaReplyCooldown.get(coolKey) || 0)) continue
      if (!best || hit.score > best.score) {
        best = { campo, score: hit.score }
      }
    }
  }
  if (!best) return false
  const cfg = await getConfig(tenant.empresaId)
  if (!cfg) return false
  const reply = buildLojaCampoReply(best.campo, cfg, tenant.nome)
  if (!reply) return false
  lojaReplyCooldown.set(`${tenant.empresaId}:${digits}:${best.campo}`, Date.now() + LOJA_COOLDOWN_MS)
  await sendText(tenant, to, reply)
  // ponytail: pin na config basta — a flag do fluxo às vezes não foi salva com "Salvar loja"
  if (
    best.campo === 'endereco' &&
    cfg.lat != null &&
    cfg.lng != null &&
    Number.isFinite(cfg.lat) &&
    Number.isFinite(cfg.lng)
  ) {
    await sendLocation(tenant, to, {
      latitude: cfg.lat,
      longitude: cfg.lng,
      name: tenant.nome,
      address: (cfg.enderecoTexto || '').trim() || undefined,
    })
  }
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
  let best: {
    automacaoId: string
    nextStepId: string
    score: number
    stepId: string
    ramo: IntentRamo
  } | null = null
  for (const a of list) {
    const { steps } = parseFluxoDoc(a.fluxoJson)
    for (const s of steps) {
      if (s.tipo !== 'intencao') continue
      const ramos = await aprendizado.ramosEnriquecidos(tenant.empresaId, a.id, s.id, s.ramos)
      const hit = matchIntentRamos(userText, ramos)
      if (!hit?.ramo.nextStepId) continue
      if (!best || hit.score > best.score) {
        best = {
          automacaoId: a.id,
          nextStepId: hit.ramo.nextStepId,
          score: hit.score,
          stepId: s.id,
          ramo: hit.ramo,
        }
      }
    }
  }
  if (!best) return false
  void aprendizado.aoCasarRamo({
    empresaId: tenant.empresaId,
    conversaId: convId,
    automacaoId: best.automacaoId,
    stepId: best.stepId,
    ramo: best.ramo,
    texto: userText,
  })
  await resumeAutomacaoFromStep(
    hooks,
    tenant,
    to,
    convId,
    writeAutoCtx(contextoJson, {
      automacaoId: best.automacaoId,
      waitingStepId: null,
      falhas: 0,
      lastUserText: userText.slice(0, 500),
    }),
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
        const branched = waiting.opcoes[idx]?.nextStepId || null
        const next = branched || nextLinearStep(steps, waiting.id)?.id || null
        await resumeAutomacaoFromStep(
          hooks,
          tenant,
          to,
          convId,
          writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
          auto.automacaoId,
          next,
        )
        return true
      }
    }
  } else {
    // mídia / localização / figurinha — responde, sem registro no aprendizado
    if (
      waiting.tipo === 'enquete' ||
      waiting.tipo === 'intencao' ||
      waiting.tipo === 'pergunta_livre'
    ) {
      const falhas = auto.falhas + 1
      await saveConvAuto(convId, contextoJson, { ...auto, falhas }, 'auto', falhas)
      let msg =
        waiting.tipo === 'pergunta_livre'
          ? 'Não consigo abrir áudio/imagem por aqui. Pode *escrever* a resposta?'
          : 'Não consigo abrir áudio/imagem por aqui. Pode escrever ou escolher uma das opções?'
      if (waiting.tipo === 'enquete' && waiting.opcoes.length) {
        const lista = enqueteTitulos(waiting.opcoes)
          .map((o, i) => `${i + 1}. ${o}`)
          .join('\n')
        msg = `${msg}\n${lista}`
      }
      if (falhas >= 2) msg += '\n\nOu digite *atendente*.'
      await sendText(tenant, to, msg)
    }
    return true
  }

  // Loja / Comando Direto: resposta paralela — mantém o passo em espera.
  if (incoming.kind === 'text' && userText.trim()) {
    if (await tryMatchComandoDireto(hooks, tenant, to, convId, contextoJson, userText)) {
      return true
    }
    if (await tryMatchLojaTriggers(tenant, to, userText)) {
      return true
    }
  }

  if (waiting.tipo === 'pergunta_livre') {
    const texto = userText.trim()
    if (!texto) {
      await sendText(tenant, to, waiting.texto.trim() || 'Pode escrever sua resposta:')
      return true
    }
    let nextJson = contextoJson
    try {
      const base = JSON.parse(contextoJson || '{}') as Record<string, unknown>
      // Só o texto livre — placeholder #{resposta}; re-responder substitui (não acumula)
      base.respostaLivre = texto.slice(0, 500)
      const prevObs = typeof base.observacoes === 'string' ? base.observacoes : ''
      base.observacoes = appendObservacaoLinha(
        prevObs,
        waiting.texto || 'Resposta',
        texto,
      )
      nextJson = JSON.stringify(base)
    } catch {
      /* keep */
    }
    // Grava no banco antes do Finalizar (ele lê do DB, não da memória).
    const persisted = writeAutoCtx(nextJson, {
      ...auto,
      waitingStepId: null,
      falhas: 0,
      lastUserText: texto.slice(0, 500),
    })
    await prisma.conversas.update({
      where: { id: convId },
      data: { contextoJson: persisted, estado: 'auto', falhasSeguidas: 0 },
    })
    const next = nextLinearStep(steps, waiting.id)
    await resumeAutomacaoFromStep(
      hooks,
      tenant,
      to,
      convId,
      persisted,
      auto.automacaoId,
      next?.id ?? null,
    )
    return true
  }

  if (waiting.tipo === 'enquete') {
    const titulos = enqueteTitulos(waiting.opcoes)
    const idx = matchEnqueteOption(userText, titulos)
    if (idx >= 0) {
      const branched = waiting.opcoes[idx]?.nextStepId || null
      const next = branched || nextLinearStep(steps, waiting.id)?.id || null
      await resumeAutomacaoFromStep(
        hooks,
        tenant,
        to,
        convId,
        writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 }),
        auto.automacaoId,
        next,
      )
      return true
    }
    // Correção de atendimento: não depende de APRENDIZADO_ATIVO.
    // Só o registro (aoNaoEntender) obedece ao interruptor.
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: convId,
      texto: userText,
      origem: 'enquete',
      automacaoId: auto.automacaoId,
      stepId: waiting.id,
    })
    const falhas = auto.falhas + 1
    await saveConvAuto(convId, contextoJson, { ...auto, falhas }, 'auto', falhas)
    const lista = titulos.map((o, i) => `${i + 1}. ${o}`).join('\n')
    await sendText(
      tenant,
      to,
      falhas >= 2
        ? `Não entendi. Responda com o número da opção:\n${lista}\n\nOu digite *menu* / *atendente*.`
        : `Não entendi. Escolha uma das opções (pode responder com o número):\n${lista}`,
    )
    return true
  }

  if (waiting.tipo === 'intencao') {
    const ramos = await aprendizado.ramosEnriquecidos(
      tenant.empresaId,
      auto.automacaoId,
      waiting.id,
      waiting.ramos,
    )
    const hit = matchIntentRamos(userText, ramos)
    if (hit?.ramo.nextStepId) {
      void aprendizado.aoCasarRamo({
        empresaId: tenant.empresaId,
        conversaId: convId,
        automacaoId: auto.automacaoId,
        stepId: waiting.id,
        ramo: hit.ramo,
        texto: userText,
      })
      await resumeAutomacaoFromStep(
        hooks,
        tenant,
        to,
        convId,
        writeAutoCtx(contextoJson, {
          ...auto,
          waitingStepId: null,
          falhas: 0,
          lastUserText: userText.slice(0, 500),
        }),
        auto.automacaoId,
        hit.ramo.nextStepId,
      )
      return true
    }
    // Frase de outro nó Intenção do fluxo (ex.: "quero pedir minha pizza").
    const cleared = writeAutoCtx(contextoJson, { ...auto, waitingStepId: null, falhas: 0 })
    if (await tryMatchGlobalIntent(hooks, tenant, to, convId, cleared, userText)) {
      return true
    }
    void aprendizado.aoNaoEntender({
      empresaId: tenant.empresaId,
      conversaId: convId,
      texto: userText,
      origem: 'intencao',
      automacaoId: auto.automacaoId,
      stepId: waiting.id,
    })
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
    const exemplos = waiting.ramos
      .flatMap((r) => r.frases)
      .filter(Boolean)
      .slice(0, 2)
    const dica = exemplos.length
      ? ` (ex.: “${exemplos[0]}”${exemplos[1] ? ` / “${exemplos[1]}”` : ''})`
      : ' (ex.: “quero o cardápio”)'
    await sendText(
      tenant,
      to,
      falhas >= 2
        ? 'Ainda não entendi. Pode repetir de outro jeito? Ou digite *menu* / *atendente*.'
        : `Não entendi bem. Pode falar de outra forma?${dica}`,
    )
    return true
  }

  return true
}
