import type { TenantSnap } from './tenant-cache.js'
import { sendWhatsApp } from './whatsapp-client.js'

export async function sendText(tenant: TenantSnap, to: string, body: string) {
  return sendWhatsApp(tenant, to, { type: 'text', text: { body } })
}

export async function sendLocation(
  tenant: TenantSnap,
  to: string,
  loc: { latitude: number; longitude: number; name?: string; address?: string },
) {
  return sendWhatsApp(tenant, to, { type: 'location', location: loc })
}

export async function sendButtons(
  tenant: TenantSnap,
  to: string,
  body: string,
  buttons: { id: string; title: string }[],
) {
  return sendWhatsApp(tenant, to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: b.title.slice(0, 20) },
        })),
      },
    },
  })
}

export async function sendList(
  tenant: TenantSnap,
  to: string,
  body: string,
  button: string,
  rows: { id: string; title: string; description?: string }[],
  header?: string,
) {
  const limited = rows.slice(0, 10)
  return sendWhatsApp(tenant, to, {
    type: 'interactive',
    interactive: {
      type: 'list',
      ...(header ? { header: { type: 'text', text: header.slice(0, 60) } } : {}),
      body: { text: body },
      action: {
        button: button.slice(0, 20),
        sections: [
          {
            title: 'Opções',
            rows: limited.map((r) => ({
              id: r.id,
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  })
}
