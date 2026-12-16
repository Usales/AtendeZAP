import { PrismaClient } from '@prisma/client'
import { config as loadEnv } from 'dotenv'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPassword } from '../src/auth.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
loadEnv({ path: resolve(root, '.env') })
loadEnv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../.env') })

const prisma = new PrismaClient()

function env(name: string, fallback: string) {
  return process.env[name] || fallback
}

async function upsertEmpresa(opts: {
  nome: string
  slug: string
  phoneNumberId: string
  accessToken: string
  appSecret: string
  verifyToken: string
  wabaId?: string
  endereco: string
  siteUrl: string
  lat?: number
  lng?: number
  saudacaoExtra: string
  chavePix?: string
}) {
  const empresa = await prisma.empresa.upsert({
    where: { slug: opts.slug },
    create: { nome: opts.nome, slug: opts.slug, plano: 'trial' },
    update: { nome: opts.nome, ativa: true },
  })

  await prisma.whatsappConta.upsert({
    where: { empresaId: empresa.id },
    create: {
      empresaId: empresa.id,
      phoneNumberId: opts.phoneNumberId,
      accessToken: opts.accessToken,
      appSecret: opts.appSecret,
      verifyToken: opts.verifyToken,
      wabaId: opts.wabaId ?? '',
    },
    update: {
      phoneNumberId: opts.phoneNumberId,
      accessToken: opts.accessToken,
      appSecret: opts.appSecret,
      verifyToken: opts.verifyToken,
      wabaId: opts.wabaId ?? '',
    },
  })

  const textosSeed =
    opts.slug === 'don-salerno'
      ? JSON.stringify({ pedidoNotifWa: '62995227774' })
      : '{}'

  await prisma.configuracao.upsert({
    where: { empresaId: empresa.id },
    create: {
      empresaId: empresa.id,
      enderecoTexto: opts.endereco,
      siteCardapioUrl: opts.siteUrl,
      lat: opts.lat,
      lng: opts.lng,
      chavePix: opts.chavePix ?? '',
      entregaAtiva: true,
      retiradaAtiva: true,
      textosJson: textosSeed,
      horariosJson: JSON.stringify({
        fuso: 'America/Sao_Paulo',
        abre: '18:00',
        fecha: '23:00',
        fechado: ['terca'],
      }),
    },
    update: {
      enderecoTexto: opts.endereco,
      siteCardapioUrl: opts.siteUrl,
      lat: opts.lat,
      lng: opts.lng,
      chavePix: opts.chavePix ?? '',
    },
  })

  // Don Salerno: garante número de alerta sem sobrescrever outros textos
  if (opts.slug === 'don-salerno') {
    const cfg = await prisma.configuracao.findUnique({ where: { empresaId: empresa.id } })
    let textos: Record<string, unknown> = {}
    try {
      const p = JSON.parse(cfg?.textosJson || '{}') as unknown
      if (p && typeof p === 'object') textos = p as Record<string, unknown>
    } catch {
      textos = {}
    }
    if (!textos.pedidoNotifWa) {
      await prisma.configuracao.update({
        where: { empresaId: empresa.id },
        data: { textosJson: JSON.stringify({ ...textos, pedidoNotifWa: '62995227774' }) },
      })
    }
  }

  const adCount = await prisma.adicional.count({ where: { empresaId: empresa.id } })
  if (adCount === 0) {
    await prisma.adicional.createMany({
      data: [
        { empresaId: empresa.id, nome: 'Borda catupiry', precoCentavos: 800 },
        { empresaId: empresa.id, nome: 'Bacon extra', precoCentavos: 500 },
      ],
    })
  }

  const { ensureDefaultBlocos } = await import('../src/default-blocos.js')
  await ensureDefaultBlocos(empresa.id, { saudacaoExtra: opts.saudacaoExtra, overwrite: true })

  // Atalhos seed (uso no painel — etapa 4)
  const atalhoCount = await prisma.atalho.count({ where: { empresaId: empresa.id, usuarioId: null } })
  if (atalhoCount === 0) {
    await prisma.atalho.createMany({
      data: [
        { empresaId: empresa.id, fase: 'inicio', titulo: 'Saudação curta', corpo: `Olá! Aqui é a ${opts.nome}.` },
        { empresaId: empresa.id, fase: 'intermediacao', titulo: 'Aguarde', corpo: 'Só um instante, já verifico.' },
        { empresaId: empresa.id, fase: 'opcoes', titulo: 'Oferecer menu', corpo: 'Digite *menu* para ver as opções.' },
        { empresaId: empresa.id, fase: 'finalizacao', titulo: 'Encerrar', corpo: 'Qualquer coisa estamos por aqui. Bom apetite!' },
      ],
    })
  }

  // Cardápio mínimo + bairros (etapa 2 usa)
  let cat = await prisma.categoria.findFirst({ where: { empresaId: empresa.id, slug: 'pizzas' } })
  if (!cat) {
    cat = await prisma.categoria.create({
      data: { empresaId: empresa.id, nome: 'Pizzas', slug: 'pizzas', ordem: 0 },
    })
    await prisma.item.createMany({
      data: [
        {
          empresaId: empresa.id,
          categoriaId: cat.id,
          nome: 'Calabresa',
          descricao: 'Molho, mussarela, calabresa e cebola',
          precosJson: JSON.stringify({ P: 4990, G: 6990 }),
        },
        {
          empresaId: empresa.id,
          categoriaId: cat.id,
          nome: 'Margherita',
          descricao: 'Molho, mussarela e manjericão',
          precosJson: JSON.stringify({ P: 4590, G: 6490 }),
        },
      ],
    })
  }

  const bairroCount = await prisma.bairro.count({ where: { empresaId: empresa.id } })
  if (bairroCount === 0) {
    await prisma.bairro.createMany({
      data: [
        { empresaId: empresa.id, nome: 'Santo Hilário', taxaCentavos: 500, tempoMin: 40, minimoCentavos: 3000 },
        { empresaId: empresa.id, nome: 'Centro', taxaCentavos: 800, tempoMin: 50, minimoCentavos: 4000 },
      ],
    })
  }

  return empresa
}

async function main() {
  await upsertEmpresa({
    nome: 'Don Salerno',
    slug: 'don-salerno',
    phoneNumberId: env('DON_SALERNO_PHONE_NUMBER_ID', 'don-salerno-phone-id'),
    accessToken: env('DON_SALERNO_ACCESS_TOKEN', 'don-salerno-token'),
    appSecret: env('DON_SALERNO_APP_SECRET', 'don-salerno-secret'),
    verifyToken: env('DON_SALERNO_VERIFY_TOKEN', 'atendezap-don-salerno-verify'),
    wabaId: env('DON_SALERNO_WABA_ID', ''),
    endereco: 'Av. Hilário Sebastião de Figueiredo - Santo Hilario, Goiânia - GO, 74780-250',
    siteUrl: 'https://donsalerno.vercel.app',
    lat: -16.6869,
    lng: -49.2648,
    saudacaoExtra: 'Pizzaria em Goiânia.',
    chavePix: 'don.salerno@pix.exemplo',
  })

  await upsertEmpresa({
    nome: 'Empresa Demo',
    slug: 'empresa-demo',
    phoneNumberId: env('DEMO_PHONE_NUMBER_ID', 'demo-phone-number-id'),
    accessToken: env('DEMO_ACCESS_TOKEN', 'demo-token'),
    appSecret: env('DEMO_APP_SECRET', 'demo-app-secret'),
    verifyToken: env('DEMO_VERIFY_TOKEN', 'atendezap-demo-verify'),
    endereco: 'Rua Demo, 100 — Goiânia',
    siteUrl: 'https://example.com',
    saudacaoExtra: 'Tenant de demonstração (isolamento).',
  })

  const don = await prisma.empresa.findUniqueOrThrow({ where: { slug: 'don-salerno' } })
  const isProd =
    process.env.ATENDEZAP_PROD === '1' ||
    process.env.NODE_ENV === 'production' ||
    process.env.AZ_PROD === '1'
  const senhaPadrao = process.env.PAINEL_SENHA_INICIAL || (isProd ? '' : 'admin123')
  if (!senhaPadrao || senhaPadrao.length < 8) {
    throw new Error(
      'PAINEL_SENHA_INICIAL obrigatória (≥8) para criar usuários do seed. Em produção não use senha fraca.',
    )
  }
  if (isProd && (senhaPadrao === 'admin123' || senhaPadrao.length < 12)) {
    throw new Error('Em produção PAINEL_SENHA_INICIAL deve ter ≥12 caracteres e não ser admin123.')
  }
  const senhaHash = hashPassword(senhaPadrao)

  // Não sobrescreve senha de quem já existe (evita reset acidental em prod).
  const admin = await prisma.usuarioPainel.findUnique({ where: { email: 'admin@atendezap.local' } })
  if (!admin) {
    await prisma.usuarioPainel.create({
      data: {
        email: 'admin@atendezap.local',
        nome: 'Super Admin',
        perfil: 'super_admin',
        senhaHash,
        empresaId: null,
      },
    })
  } else {
    await prisma.usuarioPainel.update({
      where: { id: admin.id },
      data: { perfil: 'super_admin' },
    })
  }

  const dono = await prisma.usuarioPainel.findUnique({ where: { email: 'dono@donsalerno.local' } })
  if (!dono) {
    await prisma.usuarioPainel.create({
      data: {
        email: 'dono@donsalerno.local',
        nome: 'Dono Don Salerno',
        perfil: 'dono',
        senhaHash,
        empresaId: don.id,
      },
    })
  } else {
    await prisma.usuarioPainel.update({
      where: { id: dono.id },
      data: { perfil: 'dono', empresaId: don.id },
    })
  }

  console.log('Seed OK: don-salerno + empresa-demo')
  if (isProd) {
    console.log('Usuários seed: admin@atendezap.local / dono@donsalerno.local (senha NÃO exibida)')
  } else {
    console.log(`Painel DEV: admin@atendezap.local / (PAINEL_SENHA_INICIAL)`)
    console.log(`Painel DEV: dono@donsalerno.local / (PAINEL_SENHA_INICIAL)`)
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
