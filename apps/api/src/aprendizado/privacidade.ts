// Mascara dados pessoais ANTES de gravar a mensagem. O texto cru nunca vai para o banco.
// A marca é feita só de letras para sobreviver ao normalizeIntentText; mensagens que
// contêm a marca nunca viram sugestão nem frase aprendida.
//
// Limite: nomes de pessoas não são detectáveis de forma confiável. A revisão humana
// continua necessária antes de aprovar uma frase.

export const MARCA = 'xxdadoxx'

const REGRAS: RegExp[] = [
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, // e-mail
  /\b\d{3}[.\s]?\d{3}[.\s]?\d{3}[-.\s]?\d{2}\b/g, // CPF
  /\b\d{2}[.\s]?\d{3}[.\s]?\d{3}[/\s]?\d{4}[-.\s]?\d{2}\b/g, // CNPJ
  /\b\d{5}-?\d{3}\b/g, // CEP
  /(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-.\s]?\d{4}\b/g, // telefone
  // endereço com tipo de logradouro (bairro sozinho NÃO é mascarado: "taxa pro centro" é útil)
  /\b(?:rua|r\.|avenida|av\.?|travessa|alameda|pra[cç]a|rodovia|quadra|qd|lote|lt)\s+[^,;\n]{2,40}/gi,
  /\d{6,}/g, // qualquer sequência longa de dígitos
]

export function mascararDados(texto: string): { texto: string; mudou: boolean } {
  let out = String(texto ?? '')
  for (const re of REGRAS) out = out.replace(re, ` ${MARCA} `)
  out = out.replace(/\s+/g, ' ').trim()
  return { texto: out, mudou: out.includes(MARCA) }
}
