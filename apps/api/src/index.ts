import { env } from './config.js'
import { buildApp } from './app.js'

const app = await buildApp()
await app.listen({ port: env.port, host: env.host })
console.log(`[atendezap] API em http://${env.host}:${env.port} (dryRun=${env.dryRun})`)
