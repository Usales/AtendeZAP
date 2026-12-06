// ponytail: O(n) splice + shift preview — upgrade to dnd-kit se a lista explodir
function reorderById(list, fromId, toId) {
  const from = list.findIndex((x) => x.id === fromId)
  const to = list.findIndex((x) => x.id === toId)
  if (from < 0 || to < 0 || from === to) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

function shiftMap(ids, from, to, size) {
  const out = {}
  ids.forEach((id, i) => {
    if (i === from) out[id] = 0
    else if (from < to && i > from && i <= to) out[id] = -size
    else if (from > to && i >= to && i < from) out[id] = size
    else out[id] = 0
  })
  return out
}

const base = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
console.assert(reorderById(base, 'c', 'a').map((x) => x.id).join() === 'c,a,b', 'reorder')

const ids = ['a', 'b', 'c']
const down = shiftMap(ids, 0, 2, 100)
console.assert(down.a === 0 && down.b === -100 && down.c === -100, 'shift down')
const up = shiftMap(ids, 2, 0, 100)
console.assert(up.a === 100 && up.b === 100 && up.c === 0, 'shift up')
console.log('reorder-check ok')
