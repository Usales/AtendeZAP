// Sugere uma versão "enxuta" da frase para guardar: sem saudação no começo
// e sem "por favor". Frases longas casam pior no scoreIntentPhrase, então
// guardar só o miolo ("quero o cardapio") rende mais que a mensagem inteira.
// Recebe texto JÁ normalizado (normalizeIntentText).

const SAUDACAO = /^(oi+|ola|opa|e ai|eai|bom dia|boa tarde|boa noite)\s+/

export function sugerirTexto(normalizado: string): string {
  let t = normalizado
  let anterior = ''
  while (t !== anterior) {
    anterior = t
    t = t.replace(SAUDACAO, '')
  }
  t = t
    .replace(/\b(por favor|pfv|pfvr|pf)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length >= 4 ? t : normalizado
}
