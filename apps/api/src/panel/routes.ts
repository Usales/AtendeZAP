import type { FastifyInstance } from 'fastify'
import { prisma } from '../db.js'
import { aprendizado } from '../aprendizado/instancia.js'
import { registrarRotasAprendizado } from '../aprendizado/routes.js'
import { requireEmpresa, registerAuthRoutes } from './auth-plugin.js'
import type { DepsRotas } from './routes/deps.js'
import { registrarRotasAdminEmpresas } from './routes/admin-empresas.js'
import { registrarRotasWhatsapp } from './routes/whatsapp.js'
import { registrarRotasConfig } from './routes/config.js'
import { registrarRotasPedidos } from './routes/pedidos.js'
import { registrarRotasCardapio } from './routes/cardapio.js'
import { registrarRotasAutomacoes } from './routes/automacoes.js'
import { registrarRotasBlocos } from './routes/blocos.js'
import { registrarRotasEvents } from './routes/events.js'
import { registrarRotasConversas } from './routes/conversas.js'
import { registrarRotasMensagens } from './routes/mensagens.js'
import { registrarRotasAtendentes } from './routes/atendentes.js'
import { registrarRotasSuporte } from './routes/suporte.js'
import { registrarRotasDashboard } from './routes/dashboard.js'
import { registrarRotasCampanhas } from './routes/campanhas.js'
import { registrarRotasAtalhos } from './routes/atalhos.js'
import { registrarRotasUsuariosLgpd } from './routes/usuarios-lgpd.js'

const deps: DepsRotas = { prisma }

export async function registerPanelRoutes(app: FastifyInstance) {
  registrarRotasAprendizado(app, {
    prisma,
    aprendizado,
    preHandler: [requireEmpresa],
    getEmpresaId: (req) => req.empresaId,
  })
  // agendador sobe no boot (app.ts), não aqui — evita jobs duplicados em testes/scripts

  await registerAuthRoutes(app)

  registrarRotasAdminEmpresas(app, deps)
  registrarRotasWhatsapp(app, deps)
  registrarRotasConfig(app, deps)
  registrarRotasPedidos(app, deps)
  registrarRotasCardapio(app, deps)
  registrarRotasAutomacoes(app, deps)
  registrarRotasBlocos(app, deps)
  registrarRotasEvents(app, deps)
  registrarRotasConversas(app, deps)
  registrarRotasMensagens(app, deps)
  registrarRotasAtendentes(app, deps)
  registrarRotasSuporte(app, deps)
  registrarRotasDashboard(app, deps)
  registrarRotasCampanhas(app, deps)
  registrarRotasAtalhos(app, deps)
  registrarRotasUsuariosLgpd(app, deps)
}
