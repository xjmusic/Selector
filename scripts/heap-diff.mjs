// Compares V8 heap snapshots of one page taken at different times (verify-memory.mjs --diagnose, issue #16 step 10d)
// and says what grew and what holds it.
//
//   node --max-old-space-size=8192 scripts/heap-diff.mjs <a.heapsnapshot> <b.heapsnapshot> [<c.heapsnapshot>] [--top <n>]
//
// With two snapshots: the change in count and self size per constructor, then the objects new in b (by heap object id,
// which V8 keeps stable across the snapshots of one session) grouped by what holds them.
// With three (the usual leak method): the objects allocated between a and b that are still alive at c, grouped the
// same way; a bounded cache's entries come and go, a leak's stay.
//
// "What holds them" is the anchor: walking from a new object towards the GC roots along the shortest retainer path
// (breadth first from the root, weak edges ignored), the first object that already existed in the earliest snapshot,
// with the edge names on the way. A growing array or Map shows up as one anchor holding thousands of new objects.
import { readFileSync } from 'node:fs'

export function loadSnapshot(path) {
  const json = JSON.parse(readFileSync(path, 'utf8'))
  const meta = json.snapshot.meta
  const nodeFields = meta.node_fields
  const edgeFields = meta.edge_fields
  const nodeTypes = meta.node_types[0]
  const edgeTypes = meta.edge_types[0]
  const N = nodeFields.length
  const E = edgeFields.length
  const nodes = json.nodes
  const edges = json.edges
  const strings = json.strings
  const count = nodes.length / N
  const typeAt = nodeFields.indexOf('type')
  const nameAt = nodeFields.indexOf('name')
  const idAt = nodeFields.indexOf('id')
  const sizeAt = nodeFields.indexOf('self_size')
  const edgeCountAt = nodeFields.indexOf('edge_count')
  const detachedAt = nodeFields.indexOf('detachedness')
  const edgeTypeAt = edgeFields.indexOf('type')
  const edgeNameAt = edgeFields.indexOf('name_or_index')
  const edgeToAt = edgeFields.indexOf('to_node')
  const firstEdge = new Uint32Array(count + 1)
  for (let i = 0, e = 0; i < count; i++) {
    firstEdge[i] = e
    e += nodes[i * N + edgeCountAt]
  }
  firstEdge[count] = edges.length / E
  const type = (i) => nodeTypes[nodes[i * N + typeAt]]
  const name = (i) => strings[nodes[i * N + nameAt]]
  const className = (i) => {
    const t = type(i)
    if (t === 'object' || t === 'native') return name(i).replace(/ \/ .*$/, '').slice(0, 80) || `(${t})`
    if (t === 'closure') return `(closure ${name(i).slice(0, 40) || 'anonymous'})`
    if (t === 'hidden' || t === 'synthetic' || t === 'code') return `(${t} ${name(i).slice(0, 40)})`
    return `(${t})`
  }
  const edgeName = (e) => {
    const t = edgeTypes[edges[e * E + edgeTypeAt]]
    const n = edges[e * E + edgeNameAt]
    return t === 'element' || t === 'hidden' ? `[${n}]` : t === 'context' ? `ctx.${strings[n]}` : t === 'internal' ? `{${strings[n]}}` : String(strings[n])
  }
  const edgeType = (e) => edgeTypes[edges[e * E + edgeTypeAt]]
  const edgeTo = (e) => edges[e * E + edgeToAt] / N
  return {
    count,
    id: (i) => nodes[i * N + idAt],
    size: (i) => nodes[i * N + sizeAt],
    detached: (i) => (detachedAt >= 0 ? nodes[i * N + detachedAt] === 2 : false),
    type,
    name,
    className,
    firstEdge,
    edgeName,
    edgeType,
    edgeTo,
    totalSize() {
      let total = 0
      for (let i = 0; i < count; i++) total += nodes[i * N + sizeAt]
      return total
    },
  }
}

/** Count and self size per class name. */
export function byClass(snapshot) {
  const classes = new Map()
  for (let i = 0; i < snapshot.count; i++) {
    const key = snapshot.className(i)
    const entry = classes.get(key) ?? { count: 0, size: 0 }
    entry.count++
    entry.size += snapshot.size(i)
    classes.set(key, entry)
  }
  return classes
}

/** Breadth first from the root (node 0) over strong edges: each node's parent and the edge that reached it. */
export function shortestRetainers(snapshot) {
  const parent = new Int32Array(snapshot.count).fill(-1)
  const via = new Int32Array(snapshot.count).fill(-1)
  const queue = new Int32Array(snapshot.count)
  let head = 0
  let tail = 0
  queue[tail++] = 0
  parent[0] = 0
  while (head < tail) {
    const i = queue[head++]
    for (let e = snapshot.firstEdge[i]; e < snapshot.firstEdge[i + 1]; e++) {
      if (snapshot.edgeType(e) === 'weak') continue
      const to = snapshot.edgeTo(e)
      if (parent[to] !== -1) continue
      parent[to] = i
      via[to] = e
      queue[tail++] = to
    }
  }
  return { parent, via }
}

/** Objects of `last` whose id is in `born` (a Set of ids), grouped by their anchor: the nearest retainer not in `born`. */
export function anchors(last, born, { maxHops = 12 } = {}) {
  const { parent, via } = shortestRetainers(last)
  const groups = new Map()
  for (let i = 0; i < last.count; i++) {
    if (!born.has(last.id(i))) continue
    if (parent[i] === -1) continue // unreachable: garbage the snapshot still listed
    const path = []
    let at = i
    let hops = 0
    while (at !== 0 && born.has(last.id(at)) && hops < maxHops) {
      path.unshift(last.edgeName(via[at]))
      at = parent[at]
      hops++
    }
    // The path from the anchor down to the new object, with its leading run of array indices folded into [n].
    const key = `${at === 0 ? '(root)' : last.className(at)}#${last.id(at)} .${path.map((step) => (/^\[\d+\]$/.test(step) ? '[n]' : step)).slice(0, 4).join('.')}`
    const group = groups.get(key) ?? { count: 0, size: 0, sample: i, anchor: at }
    group.count++
    group.size += last.size(i)
    groups.set(key, group)
  }
  return { groups, parent, via }
}

/** The shortest retainer path of node i up to the root, as "Class.edge <- Class.edge …". */
export function retainerPath(snapshot, parent, via, i, limit = 14) {
  const steps = []
  let at = i
  for (let hop = 0; at !== 0 && hop < limit; hop++) {
    steps.push(`${snapshot.className(at)}${via[at] >= 0 ? ` (via ${snapshot.edgeName(via[at])})` : ''}`)
    at = parent[at]
  }
  return steps.join('\n      <- ')
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').replace(/^.*\//, ''))) {
  const args = process.argv.slice(2)
  const top = args.includes('--top') ? Number(args[args.indexOf('--top') + 1]) : 25
  const paths = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--top' && args[index - 1] !== '--class')
  if (paths.length < 2) {
    console.error('usage: node scripts/heap-diff.mjs <a.heapsnapshot> <b.heapsnapshot> [<c.heapsnapshot>] [--top <n>]')
    process.exit(2)
  }
  const snapshots = paths.map((path) => {
    const snapshot = loadSnapshot(path)
    console.log(`${path}: ${snapshot.count} objects, ${mb(snapshot.totalSize())}`)
    return snapshot
  })
  const first = snapshots[0]
  const last = snapshots.at(-1)
  const a = byClass(first)
  const z = byClass(last)
  const rows = [...new Set([...a.keys(), ...z.keys()])].map((key) => ({ key, count: (z.get(key)?.count ?? 0) - (a.get(key)?.count ?? 0), size: (z.get(key)?.size ?? 0) - (a.get(key)?.size ?? 0) }))
  rows.sort((x, y) => y.size - x.size)
  console.log(`\nGrowth by class, first to last (top ${top} by self size):`)
  for (const row of rows.slice(0, top)) console.log(`  ${mb(row.size).padStart(10)}  ${String(row.count).padStart(8)}  ${row.key}`)
  console.log('\nShrunk most:')
  for (const row of rows.slice(-5).reverse()) console.log(`  ${mb(row.size).padStart(10)}  ${String(row.count).padStart(8)}  ${row.key}`)

  const idsOf = (snapshot) => {
    const ids = new Set()
    for (let i = 0; i < snapshot.count; i++) ids.add(snapshot.id(i))
    return ids
  }
  const firstIds = idsOf(first)
  // Two snapshots: new in the last. Three: new in the middle one and still alive in the last.
  const born = new Set()
  const middle = snapshots.length >= 3 ? snapshots[1] : last
  for (let i = 0; i < middle.count; i++) if (!firstIds.has(middle.id(i))) born.add(middle.id(i))
  const { groups, parent, via } = anchors(last, born)
  const grouped = [...groups].sort((x, y) => y[1].size - x[1].size)
  let bornSize = 0
  let bornCount = 0
  for (const [, group] of grouped) {
    bornSize += group.size
    bornCount += group.count
  }
  console.log(`\n${snapshots.length >= 3 ? 'Allocated between the first and second snapshot and still alive in the last' : 'New in the last snapshot'}: ${bornCount} objects, ${mb(bornSize)}. By anchor (top ${top}):`)
  for (const [key, group] of grouped.slice(0, top)) {
    console.log(`  ${mb(group.size).padStart(10)}  ${String(group.count).padStart(8)}  ${key}`)
  }
  console.log('\nRetainer paths of the largest groups (anchor first):')
  for (const [key, group] of grouped.slice(0, Math.min(8, top))) {
    console.log(`\n  ${key} (${group.count} objects, ${mb(group.size)}), e.g. ${last.className(group.sample)}:`)
    console.log(`      ${retainerPath(last, parent, via, group.anchor)}`)
  }
  // --class <name>: the shortest retainer paths of a few objects of one class in the last snapshot.
  if (args.includes('--class')) {
    const wanted = args[args.indexOf('--class') + 1]
    const shown = new Set()
    for (let i = 0; i < last.count && shown.size < 3; i++) {
      if (last.className(i) !== wanted || parent[i] === -1) continue
      const path = retainerPath(last, parent, via, i)
      if (shown.has(path)) continue
      shown.add(path)
      console.log(`\n  ${wanted}:\n      ${path}`)
    }
  }
  let detached = 0
  for (let i = 0; i < last.count; i++) if (last.detached(i)) detached++
  console.log(`\nDetached DOM objects in the last snapshot: ${detached}`)
}
