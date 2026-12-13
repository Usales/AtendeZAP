import { z } from 'zod'

/** Espelha apps/painel/src/ui-prefs.ts — só chaves conhecidas no servidor. */
export const uiPrefsSchema = z
  .object({
    darkMode: z.boolean(),
    wallpaper: z.enum(['padrao', 'claro', 'escuro', 'verde', 'azul', 'minimal']),
    density: z.enum(['compact', 'comfortable']),
    fontScale: z.enum(['sm', 'md', 'lg']),
    marcaCor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    locale: z.enum(['pt-BR', 'en']),
    somNotificacao: z.boolean(),
    somTipo: z.enum(['beep', 'soft', 'pop', 'custom']),
    somSoBackground: z.boolean(),
    silenciarConversaAberta: z.boolean(),
    dndAtivo: z.boolean(),
    dndInicio: z.string().regex(/^\d{2}:\d{2}$/),
    dndFim: z.string().regex(/^\d{2}:\d{2}$/),
    browserNotif: z.boolean(),
    enterEnvia: z.boolean(),
    atalhosTeclado: z.boolean(),
    audioAutoplay: z.boolean(),
    thumbAlta: z.boolean(),
    inboxAba: z.enum(['conversas', 'atualizacoes', 'comunidades']),
    inboxFiltro: z.enum(['todos', 'humano', 'bot', 'naoLidas']),
    confirmEncerrar: z.boolean(),
    confirmLimpar: z.boolean(),
    esconderConversasAntigas: z.boolean(),
    modoAtendente: z.boolean(),
  })
// ponytail: strip chaves desconhecidas (não .strict) — cliente antigo/novo convive; tipos validados

export type UiPrefsServer = z.infer<typeof uiPrefsSchema>

/** Aceita parcial; normaliza defaults e rejeita chaves desconhecidas / tipos errados. */
export function parseUiPrefsInput(raw: unknown): { ok: true; prefs: UiPrefsServer } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'prefs deve ser objeto' }
  }
  const defaults: UiPrefsServer = {
    darkMode: false,
    wallpaper: 'padrao',
    density: 'compact',
    fontScale: 'md',
    marcaCor: '#25d366',
    locale: 'pt-BR',
    somNotificacao: true,
    somTipo: 'beep',
    somSoBackground: false,
    silenciarConversaAberta: true,
    dndAtivo: false,
    dndInicio: '22:00',
    dndFim: '08:00',
    browserNotif: false,
    enterEnvia: false,
    atalhosTeclado: true,
    audioAutoplay: false,
    thumbAlta: true,
    inboxAba: 'conversas',
    inboxFiltro: 'todos',
    confirmEncerrar: false,
    confirmLimpar: true,
    esconderConversasAntigas: false,
    modoAtendente: false,
  }
  const merged = { ...defaults, ...(raw as Record<string, unknown>) }
  const parsed = uiPrefsSchema.safeParse(merged)
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    return { ok: false, error: msg || 'prefs inválido' }
  }
  return { ok: true, prefs: parsed.data }
}
