# Comercial — AtendeZap gerenciado (modelo)

## Oferta sugerida (edite os valores)

- **Preço:** conforme `PRICE_LABEL` no `.env` (ex.: R$ XXX/mês Pix)
- **Incluso:** 1 número WhatsApp, até N atendentes (`MAX_ATENDENTES_PADRAO`), painel inbox/pedidos/catálogo/fluxos, suporte no horário publicado
- **Não incluso:** Cloud API oficial Meta, SLA 99,9%, customizações grandes, múltiplos números (salvo add-on)

## SLA realista (coloque no contrato)

- Melhor esforço em máquina dedicada
- Backup diário local; RPO/RTO sem garantia contratual rígida
- Janela de manutenção com aviso prévio quando possível
- WhatsApp Baileys: risco de ban/limitação — cliente ciente no aceite

## Operação de cobrança

1. Emite Pix/boleto
2. No painel **Clientes**, atualiza `pagoAte` e situação
3. Outbound bloqueia automaticamente se inadimplente (`billing.ts`)
