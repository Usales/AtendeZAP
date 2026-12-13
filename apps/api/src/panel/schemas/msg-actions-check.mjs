/** ponytail: check — schemas zod das ações de mensagem. */
import {
  responderBodySchema,
  editarMensagemBodySchema,
  reagirBodySchema,
  encaminharBodySchema,
  mensagensAcoesBodySchema,
} from './msg-actions.ts'

console.assert(responderBodySchema.safeParse({ texto: 'oi' }).success, 'responder ok')
console.assert(!responderBodySchema.safeParse({}).success, 'responder vazio')
console.assert(editarMensagemBodySchema.safeParse({ texto: 'x' }).success, 'edit ok')
console.assert(reagirBodySchema.safeParse({ emoji: '👍' }).success, 'react ok')
console.assert(encaminharBodySchema.safeParse({ conversaIds: ['a'] }).success, 'fwd ok')
console.assert(
  !encaminharBodySchema.safeParse({ conversaIds: ['1', '2', '3', '4', '5', '6'] }).success,
  'fwd max',
)
console.assert(
  mensagensAcoesBodySchema.safeParse({ ids: ['a'], action: 'delete_painel' }).success,
  'acoes ok',
)
console.log('msg-actions-check ok')
