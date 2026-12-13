# Migrar SQLite → PostgreSQL (produção)

SQLite no mesmo PC 24h com Baileys + painel + campanhas compete por escrita.
Use Postgres (Neon, Railway, Docker local) em produção.

## 1. Provisionar

```bash
# exemplo Docker
docker run -d --name atendezap-pg -e POSTGRES_PASSWORD=troque -e POSTGRES_DB=atendezap -p 5432:5432 postgres:16
```

## 2. `.env`

```env
# antes: DATABASE_URL="file:./dev.db"
DATABASE_URL="postgresql://USER:SENHA@HOST:5432/atendezap?schema=public"
```

## 3. Schema Prisma

Em `apps/api/prisma/schema.prisma`:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
```

Tipos SQLite-específicos costumam mapear direto; rode `prisma db push` e ajuste se o cliente reclamar.

## 4. Aplicar schema

```bash
cd apps/api
npx prisma db push
# ou: npx prisma migrate dev --name init_pg
npx prisma generate
```

## 5. Dados (opcional)

- Dev limpo: `npm run db:seed`
- Produção com histórico: export/import via `pgloader` ou dump custom — **não** copie o arquivo `.db` quente como se fosse Postgres

## 6. Validar

- `GET /health`
- Login no painel
- Conectar WhatsApp (QR) e enviar 1 mensagem
- Campanha pequena (2 destinos)

## Rollback

Mantenha backup do `dev.db` / cópias em `backups/` antes da troca. Para voltar: restaure `provider = "sqlite"` + `DATABASE_URL=file:…` e o arquivo.
