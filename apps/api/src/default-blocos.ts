import { prisma } from './db.js'
import { invalidateBlockCache } from './blocks.js'

const MENU_LIST_PAYLOAD = {
  type: 'interactive',
  interactive: {
    type: 'list',
    header: { type: 'text', text: '{empresa}' },
    body: { text: 'Como posso ajudar?' },
    action: {
      button: 'Ver opções',
      sections: [
        {
          title: 'Atendimento',
          rows: [
            { id: 'menu_pedido', title: 'Fazer pedido', description: 'Entrega ou retirada' },
            { id: 'menu_cardapio', title: 'Ver cardápio', description: 'Sabores e preços' },
            { id: 'menu_horario', title: 'Horário e endereço' },
            { id: 'menu_meu_pedido', title: 'Meu pedido', description: 'Status do último' },
            { id: 'menu_atendente', title: 'Falar com atendente' },
          ],
        },
      ],
    },
  },
}

export function slugifyChave(s: string) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48)
}

export function defaultBlocosDefs(saudacaoExtra = '') {
  return [
    {
      fase: 'inicio',
      chave: 'saudacao',
      tipo: 'text',
      ordem: 0,
      payloadJson: JSON.stringify({
        type: 'text',
        text: {
          body:
            `Olá! Bem-vindo à *{empresa}*.\n` +
            saudacaoExtra +
            `\nUsamos seus dados só para atender o pedido (LGPD). Digite *menu* quando quiser.`,
        },
      }),
    },
    {
      fase: 'inicio',
      chave: 'resposta_midia',
      tipo: 'text',
      ordem: 1,
      payloadJson: JSON.stringify({
        type: 'text',
        text: {
          body: 'Por aqui só entendo texto e botões. Digite *menu* ou *atendente*.',
        },
      }),
    },
    {
      fase: 'opcoes',
      chave: 'menu_principal',
      tipo: 'list',
      ordem: 1,
      payloadJson: JSON.stringify(MENU_LIST_PAYLOAD),
    },
    {
      fase: 'intermediacao',
      chave: 'aviso_humano',
      tipo: 'text',
      ordem: 0,
      payloadJson: JSON.stringify({
        type: 'text',
        text: { body: 'Um atendente vai continuar daqui. Aguarde um instante.' },
      }),
    },
    {
      fase: 'finalizacao',
      chave: 'pedido_recebido',
      tipo: 'text',
      ordem: 0,
      payloadJson: JSON.stringify({
        type: 'text',
        text: { body: 'Pedido #{pedido} recebido. Obrigado!' },
      }),
    },
  ] as const
}

/** Upsert dos blocos padrão. Não sobrescreve payload se alreadyExists e overwrite=false. */
export async function ensureDefaultBlocos(
  empresaId: string,
  opts?: { saudacaoExtra?: string; overwrite?: boolean },
) {
  const overwrite = opts?.overwrite === true
  const defs = defaultBlocosDefs(opts?.saudacaoExtra ?? '')
  let created = 0
  let updated = 0
  for (const b of defs) {
    const existing = await prisma.blocoAutomacao.findUnique({
      where: {
        empresaId_fase_chave: { empresaId, fase: b.fase, chave: b.chave },
      },
    })
    if (!existing) {
      await prisma.blocoAutomacao.create({
        data: { empresaId, ...b, ativo: true },
      })
      created++
      continue
    }
    if (overwrite) {
      await prisma.blocoAutomacao.update({
        where: { id: existing.id },
        data: { payloadJson: b.payloadJson, tipo: b.tipo, ordem: b.ordem, ativo: true },
      })
      updated++
    }
  }
  invalidateBlockCache(empresaId)
  return { created, updated, total: defs.length }
}
