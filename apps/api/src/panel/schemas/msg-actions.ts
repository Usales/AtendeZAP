import { z } from 'zod'

export const responderBodySchema = z
  .object({
    texto: z.string().max(4000).optional(),
    atalhoId: z.string().min(1).optional(),
    replyToMsgId: z.string().min(1).optional(),
  })
  .refine((b) => Boolean((b.texto && b.texto.trim()) || b.atalhoId), {
    message: 'Informe texto ou atalhoId',
  })

export const editarMensagemBodySchema = z.object({
  texto: z.string().trim().min(1).max(4000),
})

export const reagirBodySchema = z.object({
  emoji: z.string().trim().max(16).default(''),
})

export const encaminharBodySchema = z.object({
  conversaIds: z.array(z.string().min(1)).min(1).max(5),
})

export const mensagensAcoesBodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(50),
  action: z.enum(['delete_painel', 'delete_wa']).default('delete_painel'),
  scope: z.enum(['painel', 'wa']).optional(),
})

export function zodErrorMessage(err: z.ZodError) {
  return err.issues.map((i) => i.message).join('; ') || 'Payload inválido'
}
