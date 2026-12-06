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

const menuListPayload = {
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

  const adCount = await prisma.adicional.count({ where: { empresaId: empresa.id } })
  if (adCount === 0) {
    await prisma.adicional.createMany({
      data: [
        { empresaId: empresa.id, nome: 'Borda catupiry', precoCentavos: 800 },
        { empresaId: empresa.id, nome: 'Bacon extra', precoCentavos: 500 },
      ],
    })
  }

  const blocos = [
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
            opts.saudacaoExtra +
            `\nUsamos seus dados só para atender o pedido (LGPD). Digite *menu* quando quiser.`,
        },
      }),
    },
    {
      fase: 'opcoes',
      chave: 'menu_principal',
      tipo: 'list',
      ordem: 1,
      payloadJson: JSON.stringify(menuListPayload),
    },
    {
      fase: 'intermediacao',
      chave: 'aviso_humano',
      tipo: 'text',
      ordem: 0,
      payloadJson: JSON.stringify({
        type: 'text',
        text: {
          body: 'Um atendente vai continuar daqui. Aguarde um instante.',
        },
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
  ]

  for (const b of blocos) {
    await prisma.blocoAutomacao.upsert({
      where: {
        empresaId_fase_chave: { empresaId: empresa.id, fase: b.fase, chave: b.chave },
      },
      create: { empresaId: empresa.id, ...b, ativo: true },
      update: { payloadJson: b.payloadJson, tipo: b.tipo, ordem: b.ordem, ativo: true },
    })
  }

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
  const senhaPadrao = env('PAINEL_SENHA_INICIAL', 'admin123')
  const senhaHash = hashPassword(senhaPadrao)

  await prisma.usuarioPainel.upsert({
    where: { email: 'admin@atendezap.local' },
    create: {
      email: 'admin@atendezap.local',
      nome: 'Super Admin',
      perfil: 'super_admin',
      senhaHash,
      empresaId: null,
    },
    update: { senhaHash, perfil: 'super_admin' },
  })

  await prisma.usuarioPainel.upsert({
    where: { email: 'dono@donsalerno.local' },
    create: {
      email: 'dono@donsalerno.local',
      nome: 'Dono Don Salerno',
      perfil: 'dono',
      senhaHash,
      empresaId: don.id,
    },
    update: { senhaHash, perfil: 'dono', empresaId: don.id },
  })

  console.log('Seed OK: don-salerno + empresa-demo')
  console.log(`Painel: admin@atendezap.local / ${senhaPadrao}`)
  console.log(`Painel: dono@donsalerno.local / ${senhaPadrao}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
