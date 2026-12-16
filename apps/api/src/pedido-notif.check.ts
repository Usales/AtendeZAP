import {
  isDonSalernoTenant,
  normalizePedidoNotifWa,
  parsePedidoNotifWa,
  PEDIDO_NOTIF_DEFAULT,
} from './pedido-notif.js'

if (!isDonSalernoTenant({ nome: 'Don Salerno', slug: 'don-salerno' })) {
  throw new Error('Don Salerno deveria passar')
}
if (isDonSalernoTenant({ nome: 'Empresa Demo', slug: 'empresa-demo' })) {
  throw new Error('Demo não deveria passar')
}
if (normalizePedidoNotifWa('62 99522-7774') !== '5562995227774') {
  throw new Error('normalize DDD falhou')
}
if (parsePedidoNotifWa('{}') !== PEDIDO_NOTIF_DEFAULT) {
  throw new Error('default notif falhou')
}
if (parsePedidoNotifWa(JSON.stringify({ pedidoNotifWa: '62990001111' })) !== '62990001111') {
  throw new Error('parse custom falhou')
}

console.log('pedido-notif.check: ok')
