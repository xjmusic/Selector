// What `verify-memory.mjs --diagnose <dir>` records besides the memory samples (issue #16 step 10d): where the app
// window's memory goes when it grows over a long set. Every minute, the page's own figures from the DevTools protocol
// (Performance.getMetrics: JS heap, DOM nodes, event listeners, documents, frames) and the JS heap of every worker and
// worklet attached to the page; at the minutes given by --heap-at, a heap snapshot after a garbage collection, which
// scripts/heap-diff.mjs compares by constructor and retainer path.
//
// Kept out of a normal run: a heap snapshot stops the page for seconds and a forced collection changes what is measured,
// so a run with --diagnose is evidence for a cause, never a figure for the report.
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * @param {{ cdp: (method: string, params?: object, sessionId?: string) => Promise<any>, eventHandlers: Map<string, Function>, dir: string, log: (message: string) => void }} options
 */
export async function createDiagnoser({ cdp, eventHandlers, dir, log, port }) {
  mkdirSync(dir, { recursive: true })
  const metricsPath = join(dir, 'metrics.jsonl')
  const metrics = createWriteStream(metricsPath)
  /** Workers and worklets of the page: sessionId → { type, url }. */
  const targets = new Map()
  eventHandlers.set('Target.attachedToTarget', (params) => {
    targets.set(params.sessionId, { type: params.targetInfo.type, url: params.targetInfo.url })
    // Nothing waits for the debugger (waitForDebuggerOnStart is false), so nothing needs resuming.
  })
  eventHandlers.set('Target.detachedFromTarget', (params) => targets.delete(params.sessionId))
  await cdp('Performance.enable', { timeDomain: 'timeTicks' })
  await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch((error) => log(`diagnose: no auto-attach (${error.message})`))

  let chunks = null
  eventHandlers.set('HeapProfiler.addHeapSnapshotChunk', (params) => chunks?.write(params.chunk))

  const browser = port ? await browserConnection(port) : null
  const dumps = createWriteStream(join(dir, 'native.jsonl'))

  return {
    /**
     * Chromium's own accounting of every process's memory (the memory-infra trace category: malloc, PartitionAlloc
     * partitions, V8, Oilpan, Skia, fonts, discardable, …), one explicit dump, as one line of native.jsonl:
     * { sessionMs, processes: { <pid>: { <allocator path>: bytes } } }, sizes summed per allocator at two levels.
     */
    async nativeDump(sessionMs, label = undefined) {
      if (!browser) return
      try {
        const events = []
        const done = new Promise((resolve) => {
          browser.on('Tracing.dataCollected', (params) => events.push(...params.value))
          browser.on('Tracing.tracingComplete', resolve)
        })
        await browser.send('Tracing.start', {
          transferMode: 'ReportEvents',
          traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } },
        })
        const dump = await browser.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' })
        await browser.send('Tracing.end')
        await done
        const processes = {}
        for (const event of events) {
          const allocators = event.args?.dumps?.allocators
          if (event.ph !== 'v' || !allocators) continue
          const totals = (processes[event.pid] ??= {})
          for (const [path, entry] of Object.entries(allocators)) {
            const size = entry.attrs?.size
            if (!size || size.units !== 'bytes') continue
            const parts = path.split('/')
            // Only the top two levels: deeper ones are parts of these and would be counted twice.
            if (parts.length > 2) continue
            totals[path] = (totals[path] ?? 0) + parseInt(size.value, 16)
          }
        }
        dumps.write(`${JSON.stringify({ sessionMs, ...(label ? { label } : {}), success: dump.success, processes })}\n`)
      } catch (error) {
        log(`diagnose: memory dump failed (${error.message})`)
      }
    },
    /** One line of metrics.jsonl: the page's metrics and each attached worker's JS heap. */
    async minute(sessionMs, extra = {}) {
      const page = Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value]))
      const workers = []
      for (const [sessionId, target] of targets) {
        try {
          const usage = await cdp('Runtime.getHeapUsage', {}, sessionId)
          workers.push({ type: target.type, url: target.url.replace(/^.*\//, ''), usedSize: usage.usedSize, totalSize: usage.totalSize })
        } catch (error) {
          workers.push({ type: target.type, url: target.url.replace(/^.*\//, ''), error: error.message })
        }
      }
      metrics.write(`${JSON.stringify({ sessionMs, page, workers, ...extra })}\n`)
    },
    /**
     * A full collection of the page's heaps (V8 and Oilpan), then a dump: what the dumps between show as growth is
     * either garbage the collector had not got to yet (gone here) or memory still held (still here).
     */
    async gcDump(sessionMs) {
      await cdp('HeapProfiler.enable')
      await cdp('HeapProfiler.collectGarbage')
      await cdp('HeapProfiler.disable')
      await this.nativeDump(sessionMs, 'after-gc')
    },
    /** A heap snapshot of the page after a garbage collection, written to <dir>/<label>.heapsnapshot. */
    async heapSnapshot(label) {
      const path = join(dir, `${label}.heapsnapshot`)
      chunks = createWriteStream(path)
      await cdp('HeapProfiler.enable')
      await cdp('HeapProfiler.collectGarbage')
      await cdp('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false })
      await new Promise((resolve) => chunks.end(resolve))
      chunks = null
      await cdp('HeapProfiler.disable')
      log(`diagnose: heap snapshot ${path}`)
      return path
    },
    async close(notes) {
      await new Promise((resolve) => metrics.end(resolve))
      await new Promise((resolve) => dumps.end(resolve))
      browser?.close()
      writeFileSync(join(dir, 'targets.json'), JSON.stringify([...targets.values()], null, 1))
      if (notes) writeFileSync(join(dir, 'notes.json'), JSON.stringify(notes, null, 1))
    },
  }
}

/** A DevTools connection to the browser target (Tracing lives there), with one handler per event name. */
async function browserConnection(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('could not open the browser DevTools connection'))
  })
  let nextId = 0
  const pending = new Map()
  const handlers = new Map()
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data)
    if (data.id && pending.has(data.id)) {
      pending.get(data.id)(data)
      pending.delete(data.id)
    } else if (data.method) handlers.get(data.method)?.(data.params)
  }
  return {
    on: (method, handler) => handlers.set(method, handler),
    async send(method, params = {}) {
      const id = ++nextId
      const reply = await new Promise((resolve) => {
        pending.set(id, resolve)
        socket.send(JSON.stringify({ id, method, params }))
      })
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`)
      return reply.result
    },
    close: () => socket.close(),
  }
}
