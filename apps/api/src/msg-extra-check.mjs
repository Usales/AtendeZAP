/** ponytail: check — merge/toggle de reações no payload. */
const { mergeReaction, parseReactions, setReactions, withReplyPreview, parseReplyPreview } =
  await import('./msg-extra.ts')

let p = null
p = mergeReaction(p, { emoji: '👍', fromMe: true })
console.assert(parseReactions(p).length === 1, 'add')
p = mergeReaction(p, { emoji: '👍', fromMe: true })
console.assert(parseReactions(p).length === 0, 'toggle off')
p = withReplyPreview(null, { texto: 'oi', direcao: 'in', remetente: 'A' })
console.assert(parseReplyPreview(p)?.texto === 'oi', 'reply')
p = setReactions(p, [{ emoji: '❤️', fromMe: false }])
console.assert(parseReactions(p)[0].emoji === '❤️', 'set')
console.log('msg-extra-check ok')
