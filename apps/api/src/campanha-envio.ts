import { prisma } from './db.js'
import { tenantByPhoneNumberId } from './tenant-cache.js'
import { sendFromPanel } from './whatsapp-client.js'
import { audit, publishEmpresa } from './events.js'

export type CampAnexo = { file: string; mime: string; nome: string }
export type CampLocal = { lat: number; lng: number; name?: string; address?: string }
export type CampEnvio = {
  intervaloSec: number
  inatividadeMinDias: number
  inatividadeMaxDias: number | null
  somenteAceitaPromo: boolean
}
export type CampFila = { tels: string[]; next: number; userId: string }
export type CampFiltro = {
  anexo?: CampAnexo
  localizacao?: CampLocal
  envio?: CampEnvio
  fila?: CampFila
}

const CAMP_INTERVALO_MIN_SEC = 8
const CAMP_INTERVALO_MAX_SEC = 300
const CAMP_INTERVALO_DEFAULT_SEC = 15

const running = new Set<string>()

export function parseCampFiltro(raw: string | null | undefined): CampFiltro {
  try {
    return JSON.parse(raw || '{}') as CampFiltro
  } catch {
    return {}
  }
}

export function normalizeCampEnvio(raw: Partial<CampEnvio> | undefined): CampEnvio {
  const intervaloSec = Math.min(
    CAMP_INTERVALO_MAX_SEC,
    Math.max(CAMP_INTERVALO_MIN_SEC, Math.round(Number(raw?.intervaloSec) || CAMP_INTERVALO_DEFAULT_SEC)),
  )
  const minD = Math.max(0, Math.round(Number(raw?.inatividadeMinDias) || 0))
  let maxD =
    raw?.inatividadeMaxDias == null || raw.inatividadeMaxDias === 0
      ? null
      : Math.max(0, Math.round(Number(raw.inatividadeMaxDias)))
  if (maxD != null && maxD > 0 && maxD < minD) maxD = minD
  return {
    intervaloSec,
    inatividadeMinDias: minD,
    inatividadeMaxDias: maxD,
    somenteAceitaPromo: Boolean(raw?.somenteAceitaPromo),
  }
}

function sleepMs(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

function maskTel(tel: string) {
  const d = String(tel || '').replace(/\D/g, '')
  if (d.length < 4) return '****'
  return `…${d.slice(-4)}`
}

/**
 * Loop durable: fila em filtroJson.fila; cursor avança no DB a cada destinatário.
 * Reinício da API retoma via resumeCampanhasPendentes().
 */
export async function runCampanhaFila(campanhaId: string): Promise<void> {
  if (running.has(campanhaId)) return
  running.add(campanhaId)
  try {
    const camp = await prisma.campanha.findUnique({ where: { id: campanhaId } })
    if (!camp || camp.status !== 'enviando') return

    const filtro = parseCampFiltro(camp.filtroJson)
    const fila = filtro.fila
    if (!fila?.tels?.length) {
      await prisma.campanha.update({
        where: { id: campanhaId },
        data: { status: 'concluida' },
      })
      return
    }

    const conta = await prisma.whatsappConta.findUnique({ where: { empresaId: camp.empresaId } })
    if (!conta) {
      console.error(JSON.stringify({ evt: 'campanha_abort', campanhaId, reason: 'sem_whatsapp' }))
      return
    }
    const tenant = await tenantByPhoneNumberId(conta.phoneNumberId)
    if (!tenant) {
      console.error(JSON.stringify({ evt: 'campanha_abort', campanhaId, reason: 'tenant_invalido' }))
      return
    }

    const envio = normalizeCampEnvio(filtro.envio)
    const gap = envio.intervaloSec * 1000
    let enviados = camp.enviados
    let falhas = camp.falhas
    let next = Math.max(0, Math.min(fila.next, fila.tels.length))

    let anexoBuf: Buffer | null = null
    if (filtro.anexo?.file) {
      const { readMsgMedia } = await import('./msg-media.js')
      anexoBuf = readMsgMedia(camp.empresaId, filtro.anexo.file)
    }

    const { sendBaileysMedia, isBaileysOpen } = await import('./baileys/manager.js')
    const { sendWhatsApp } = await import('./whatsapp-client.js')
    const caption = camp.corpo.trim()

    for (; next < fila.tels.length; next++) {
      const telefone = fila.tels[next]!
      try {
        if (filtro.anexo && anexoBuf) {
          const mime = filtro.anexo.mime
          const tipo = mime.startsWith('image/')
            ? 'image'
            : mime.startsWith('audio/')
              ? 'audio'
              : mime.startsWith('video/')
                ? 'video'
                : 'document'
          await sendBaileysMedia(camp.empresaId, telefone, {
            tipo,
            buffer: anexoBuf,
            mime,
            nome: filtro.anexo.nome,
            caption: tipo === 'audio' ? undefined : caption || undefined,
          })
          if (tipo === 'audio' && caption) {
            await sendFromPanel(tenant, telefone, caption)
          }
        } else if (caption) {
          await sendFromPanel(tenant, telefone, caption)
        }
        if (filtro.localizacao) {
          // Campanha = Baileys-first: sem sessão aberta não cai no Graph (falha silenciosa)
          if (!isBaileysOpen(camp.empresaId)) {
            throw new Error('WhatsApp desconectado — localização exige sessão Baileys')
          }
          await sendWhatsApp(tenant, telefone, {
            type: 'location',
            location: {
              latitude: filtro.localizacao.lat,
              longitude: filtro.localizacao.lng,
              name: filtro.localizacao.name,
              address: filtro.localizacao.address,
            },
          })
        }
        enviados += 1
      } catch (e) {
        falhas += 1
        const errMsg = e instanceof Error ? e.message : String(e)
        console.warn(
          JSON.stringify({
            evt: 'campanha_dest_fail',
            campanhaId,
            empresaId: camp.empresaId,
            telefone: maskTel(telefone),
            i: next,
            err: errMsg.slice(0, 300),
          }),
        )
      }

      const nextFila = { ...fila, next: next + 1 }
      const nextFiltro = { ...filtro, fila: nextFila }
      await prisma.campanha
        .update({
          where: { id: campanhaId },
          data: {
            enviados,
            falhas,
            filtroJson: JSON.stringify(nextFiltro),
          },
        })
        .catch(() => {})

      if (next + 1 < fila.tels.length) await sleepMs(gap)
    }

    const doneFiltro = { ...filtro }
    delete doneFiltro.fila
    await prisma.campanha
      .update({
        where: { id: campanhaId },
        data: {
          status: 'concluida',
          enviados,
          falhas,
          filtroJson: JSON.stringify(doneFiltro),
        },
      })
      .catch(() => {})

    await audit(
      camp.empresaId,
      fila.userId,
      'campanha',
      `${campanhaId} e=${enviados} f=${falhas} gap=${envio.intervaloSec}s`,
    )
    publishEmpresa(camp.empresaId, 'inbox', { campanhaId, status: 'concluida' })
  } catch (e) {
    console.error('[campanha] envio', e)
    // Mantém status=enviando + cursor no DB para retomar no próximo boot.
  } finally {
    running.delete(campanhaId)
  }
}

/** Retoma campanhas interrompidas por restart (fila durable em filtroJson). */
export async function resumeCampanhasPendentes() {
  const rows = await prisma.campanha.findMany({
    where: { status: 'enviando' },
    select: { id: true },
  })
  for (const r of rows) {
    console.info(JSON.stringify({ evt: 'campanha_resume', campanhaId: r.id }))
    void runCampanhaFila(r.id)
  }
}
