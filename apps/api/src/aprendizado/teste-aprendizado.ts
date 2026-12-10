// Rodar (dentro de apps/api): npx tsx src/aprendizado/teste-aprendizado.ts
// Usa o matchIntentRamos/scoreIntentPhrase REAIS do projeto e um banco falso em memória.
import assert from 'node:assert/strict'
import { matchIntentRamos, type IntentRamo } from '../automacao-fluxo.js'
import { criarAprendizado } from './index.js'
import { sugerirTexto } from './texto.js'
import { mascararDados, MARCA } from './privacidade.js'

const EMP = 'emp1'
const ramos: IntentRamo[] = [
  { id: 'r1', rotulo: 'Pedido', frases: ['quero pedir uma pizza', 'fazer pedido'], nextStepId: 'n1' },
  { id: 'r2', rotulo: 'Cardápio', frases: ['ver cardapio'], nextStepId: 'n2' },
]

function fakeFrases(frases: any[]) {
  const chamadas = { metrica: [] as any[], usos: [] as any[], vinculos: [] as any[], criadas: [] as any[] }
  const prisma: any = {
    fraseAprendida: {
      findMany: async () => frases,
      updateMany: async (a: any) => void chamadas.usos.push(a),
    },
    metricaDia: { upsert: async (a: any) => void chamadas.metrica.push(a) },
    mensagemNaoEntendida: {
      findFirst: async () => ({ id: 99 }),
      update: async (a: any) => void chamadas.vinculos.push(a),
      create: async (a: any) => void chamadas.criadas.push(a),
    },
  }
  return { prisma, chamadas }
}

async function main() {
  // ---------- sugerirTexto ----------
  assert.equal(sugerirTexto('oi bom dia quero o cardapio pfv'), 'quero o cardapio')
  assert.equal(sugerirTexto('quero pizza por favor'), 'quero pizza')
  assert.equal(sugerirTexto('ok'), 'ok')
  assert.equal(sugerirTexto('por favor'), 'por favor')

  // ---------- privacidade ----------
  for (const [entrada, deveMascarar] of [
    ['meu cpf é 123.456.789-09', true],
    ['me chama no (62) 99999-8888', true],
    ['meu zap 62999998888', true],
    ['manda pra rua das flores 123, centro', true],
    ['fulano@gmail.com', true],
    ['meu cep 74000-000', true],
    ['quero 2 pizzas de calabresa', false],
    ['quanto é a taxa pro bairro centro', false],
    ['tem a de 35 reais?', false],
  ] as Array<[string, boolean]>) {
    const r = mascararDados(entrada)
    assert.equal(r.mudou, deveMascarar, entrada)
    if (deveMascarar) assert.ok(r.texto.includes(MARCA), entrada)
    else assert.equal(r.texto, entrada, entrada)
  }
  assert.ok(!/\d{6,}/.test(mascararDados('meu zap 62999998888').texto))
  assert.ok(!mascararDados('manda pra rua das flores 123, centro').texto.includes('flores'))

  const aprendidas = [
    { automacaoId: 'a1', stepId: 's1', ramoId: 'r1', texto: 'tem calabresa hoje' },
    { automacaoId: 'a1', stepId: 's1', ramoId: 'zzz', texto: 'frase de ramo removido' },
  ]

  // ---------- modo 0: nada muda ----------
  process.env.APRENDIZADO_ATIVO = '0'
  {
    const { prisma } = fakeFrases(aprendidas)
    const ap = criarAprendizado(prisma)
    assert.equal(await ap.ramosEnriquecidos(EMP, 'a1', 's1', ramos), ramos)
  }

  // ---------- modo 1 (observação): também não altera o casamento ----------
  process.env.APRENDIZADO_ATIVO = '1'
  {
    const { prisma } = fakeFrases(aprendidas)
    const ap = criarAprendizado(prisma)
    assert.equal(await ap.ramosEnriquecidos(EMP, 'a1', 's1', ramos), ramos)
  }

  // ---------- modo 2: frase aprendida passa a casar ----------
  process.env.APRENDIZADO_ATIVO = '2'
  {
    const { prisma, chamadas } = fakeFrases(aprendidas)
    const ap = criarAprendizado(prisma)

    // antes: o bot não entende
    assert.equal(matchIntentRamos('Tem calabresa hoje?', ramos), null)

    const enr = await ap.ramosEnriquecidos(EMP, 'a1', 's1', ramos)
    assert.notEqual(enr, ramos)
    const hit = matchIntentRamos('Tem calabresa hoje?', enr)
    assert.equal(hit?.ramo.id, 'r1')

    // outro passo ou outra automação: nada é somado
    assert.equal(await ap.ramosEnriquecidos(EMP, 'a1', 'outro', ramos), ramos)
    assert.equal(await ap.ramosEnriquecidos(EMP, 'a2', 's1', ramos), ramos)

    // frase de ramo removido é ignorada (r1 recebe só a sua)
    assert.equal(enr[0].frases.length, ramos[0].frases.length + 1)
    assert.equal(enr[1].frases.length, ramos[1].frases.length)

    // resgate: casou SÓ por causa da frase aprendida
    await ap.aoCasarRamo({
      empresaId: EMP,
      conversaId: 'c1',
      automacaoId: 'a1',
      stepId: 's1',
      ramo: hit!.ramo,
      texto: 'Tem calabresa hoje?',
    })
    assert.equal(chamadas.metrica.length, 1)
    assert.equal(chamadas.metrica[0].create.resgates, 1)
    assert.equal(chamadas.usos.length, 1)
    assert.equal(chamadas.usos[0].where.texto, 'tem calabresa hoje')
    assert.equal(chamadas.vinculos.length, 1) // ligou a falha anterior ao ramo
    assert.equal(chamadas.vinculos[0].data.destinoRamoId, 'r1')

    // o texto cru com dado pessoal NUNCA chega ao banco
    await ap.aoNaoEntender({
      empresaId: EMP,
      conversaId: 'c1',
      texto: 'entrega na rua das flores 123 meu zap 62999998888',
    })
    assert.equal(chamadas.criadas.length, 1)
    const gravado = chamadas.criadas[0].data
    assert.ok(gravado.texto.includes(MARCA))
    assert.ok(!/flores|62999998888/.test(gravado.texto + gravado.textoNormalizado))

    // casou por frase ORIGINAL: não conta resgate
    await ap.aoCasarRamo({
      empresaId: EMP,
      conversaId: 'c1',
      automacaoId: 'a1',
      stepId: 's1',
      ramo: enr[0],
      texto: 'fazer pedido',
    })
    // só o resgate anterior conta; a falha registrada acima é outra métrica
    assert.equal(chamadas.metrica.filter((m) => m.create.resgates === 1).length, 1)
  }

  // ---------- job: promoção automática ----------
  process.env.AUTO_PROMOVER = '1'
  {
    const row = (conv: string, texto: string, r: string | null) => ({
      empresaId: EMP,
      conversaId: conv,
      textoNormalizado: texto,
      destinoAutomacaoId: r ? 'a1' : null,
      destinoStepId: r ? 's1' : null,
      destinoRamoId: r,
    })
    const rows = [
      // A: 6x, 3 conversas, sempre r1 -> promove
      ...['c1', 'c2', 'c3', 'c1', 'c2', 'c3'].map((c) => row(c, 'oi tem calabresa hoje pfv', 'r1')),
      // B: ramo protegido (Cancelar) -> fica pendente
      ...['c1', 'c2', 'c3', 'c1', 'c2', 'c3'].map((c) => row(c, 'quero cancelar tudo', 'r2')),
      // C: 5x mas uma conversa só -> pendente
      ...Array.from({ length: 5 }, () => row('c9', 'valor do frete', 'r1')),
      // D: sem destino -> pendente sem destino
      row('c5', 'blablabla xyz', null),
      // E: ruído curto -> ignorado
      row('c6', 'k', null),
      // G: falha dentro de Enquete -> registrada, mas nunca vira sugestão
      ...['c1', 'c2', 'c3', 'c1', 'c2', 'c3'].map((c) => ({
        ...row(c, 'calabresa', null),
        origem: 'enquete',
      })),
      // F: tinha dado pessoal (marca) -> nunca vira sugestão, mesmo com 6 casos
      ...['c1', 'c2', 'c3', 'c1', 'c2', 'c3'].map((c) => row(c, 'manda pra xxdadoxx', 'r1')),
    ]
    const sugestoes: any[] = []
    const frasesCriadas: any[] = []
    const prisma: any = {
      mensagemNaoEntendida: {
        findMany: async () => rows,
        deleteMany: async () => ({ count: 3 }),
      },
      sugestaoFrase: {
        deleteMany: async () => ({ count: 1 }),
        findFirst: async ({ where }: any) =>
          sugestoes.find(
            (s) => s.empresaId === where.empresaId && s.textoNormalizado === where.textoNormalizado,
          ) ?? null,
        create: async ({ data }: any) => {
          const s = { id: sugestoes.length + 1, status: 'pendente', ...data }
          sugestoes.push(s)
          return s
        },
        update: async ({ where, data }: any) => {
          const s = sugestoes.find((x) => x.id === where.id)
          Object.assign(s, data)
          return s
        },
      },
      fraseAprendida: {
        findFirst: async () => null,
        create: async ({ data }: any) => {
          frasesCriadas.push(data)
          return { id: frasesCriadas.length }
        },
      },
      automacao: {
        findFirst: async ({ where }: any) =>
          where.id === 'a1'
            ? {
                id: 'a1',
                titulo: 'Atendimento',
                fluxoJson: JSON.stringify({
                  steps: [
                    {
                      id: 's1',
                      tipo: 'intencao',
                      texto: 'O que deseja?',
                      ramos: [
                        { id: 'r1', rotulo: 'Fazer pedido' },
                        { id: 'r2', rotulo: 'Cancelar pedido' },
                      ],
                    },
                  ],
                }),
              }
            : null,
      },
    }
    const ap = criarAprendizado(prisma)
    const r = await ap.rodarJob()
    assert.equal(r.promovidas, 1)
    assert.equal(r.apagadas, 4) // 3 mensagens + 1 sugestão antiga

    const porTexto = (t: string) => sugestoes.find((s) => s.textoNormalizado === t)
    const A = porTexto('oi tem calabresa hoje pfv')
    assert.equal(A.status, 'auto')
    assert.equal(A.textoSugerido, 'tem calabresa hoje') // saudação e "pfv" removidos
    assert.equal(frasesCriadas[0].texto, 'tem calabresa hoje')
    assert.equal(frasesCriadas[0].ramoId, 'r1')
    assert.equal(A.destinoLabel, 'Atendimento › O que deseja? › Fazer pedido')

    assert.equal(porTexto('quero cancelar tudo').status, 'pendente') // protegido
    assert.equal(porTexto('valor do frete').status, 'pendente') // 1 conversa só
    assert.equal(porTexto('blablabla xyz').ramoId, null)
    assert.equal(porTexto('k'), undefined)
    assert.equal(porTexto('calabresa'), undefined) // enquete
    assert.equal(porTexto('manda pra xxdadoxx'), undefined) // dado pessoal
  }

  console.log('OK: todos os testes passaram')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
