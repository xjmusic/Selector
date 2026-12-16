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
        /** Oilpan's live objects per type (as of its last collection), per process: { <type>: [count, bytes] }. */
        const oilpan = {}
        for (const event of events) {
          const allocators = event.args?.dumps?.allocators
          if (event.ph !== 'v' || !allocators) continue
          const totals = (processes[event.pid] ??= {})
          for (const [path, entry] of Object.entries(allocators)) {
            const attrs = entry.attrs ?? {}
            // Step 10f: per-type counts name what Oilpan holds (how step 10d found AnimationFrameTimingInfo).
            const type = /^blink_gc\/main\/heap\/[^/]+\/pages\/[^/]+\/types\/(.*) \(0x[0-9a-f]+\)$/.exec(path)
            if (type) {
              const count = parseInt(attrs.object_count?.value ?? '0', 16)
              if (count === 0) continue
              const bytes = parseInt(attrs.allocated_objects_size?.value ?? '0', 16)
              const into = ((oilpan[event.pid] ??= {})[type[1]] ??= [0, 0])
              into[0] += count
              into[1] += bytes
              continue
            }
            const size = attrs.size
            if (!size || size.units !== 'bytes') continue
            const parts = path.split('/')
            // The top three levels (step 10d kept two), and Oilpan's spaces: enough to say which partition, which cc or gpu
            // pool, which V8 space grows. Deeper ones are parts of these, so a sum over a level never counts twice.
            if (parts.length > 3 && !/^blink_gc\/main\/heap\/[^/]+$/.test(path)) continue
            totals[path] = (totals[path] ?? 0) + parseInt(size.value, 16)
            // Oilpan's committed pages against what lives in them: step 10d's growth was mostly committed, little live.
            if (/^blink_gc\/main\/heap\/[^/]+$/.test(path) && attrs.allocated_objects_size) {
              totals[`${path}:allocated`] = parseInt(attrs.allocated_objects_size.value, 16)
            }
          }
        }
        dumps.write(`${JSON.stringify({ sessionMs, ...(label ? { label } : {}), success: dump.success, processes, oilpan })}\n`)
      } catch (error) {
        log(`diagnose: memory dump failed (${error.message})`)
      }
    },
    /**
     * What every process does for `seconds` (step 10f: what still works while the window is hidden): a Chromium trace of
     * the frame, compositor, GPU, scheduler and IPC categories, summarised as event counts per process, thread and event
     * name into trace-<label>.json. The raw trace is not kept (tens of megabytes).
     */
    async trace(label, seconds = 10) {
      if (!browser) return
      try {
        const events = []
        const done = new Promise((resolve) => {
          browser.on('Tracing.dataCollected', (params) => events.push(...params.value))
          browser.on('Tracing.tracingComplete', resolve)
        })
        await browser.send('Tracing.start', {
          transferMode: 'ReportEvents',
          traceConfig: {
            includedCategories: ['cc', 'viz', 'gpu', 'blink', 'renderer.scheduler', 'toplevel', 'ipc', 'mojom', 'audio', 'media', 'v8', 'devtools.timeline', 'benchmark', 'disabled-by-default-devtools.timeline.frame'],
            excludedCategories: ['*'],
          },
        })
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
        await browser.send('Tracing.end')
        await done
        const names = new Map()
        const threads = new Map()
        for (const event of events) {
          if (event.ph === 'M') {
            if (event.name === 'thread_name') threads.set(`${event.pid}:${event.tid}`, event.args?.name)
            if (event.name === 'process_name') threads.set(`${event.pid}`, event.args?.name)
          }
        }
        for (const event of events) {
          if (event.ph === 'M') continue
          const key = `${event.pid} ${threads.get(String(event.pid)) ?? '?'} | ${threads.get(`${event.pid}:${event.tid}`) ?? event.tid} | ${event.cat} | ${event.name}`
          names.set(key, (names.get(key) ?? 0) + 1)
        }
        const summary = [...names].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count }))
        writeFileSync(join(dir, `trace-${label}.json`), JSON.stringify({ seconds, events: events.length, summary }, null, 0).replace(/},{/g, '},\n{'))
        log(`diagnose: trace ${label}: ${events.length} events in ${seconds} s`)
      } catch (error) {
        log(`diagnose: trace failed (${error.message})`)
      }
    },
    /** One line of metrics.jsonl: the page's metrics and each attached worker's JS heap. */
    async minute(sessionMs, extra = {}) {
      const page = Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map((metric) => [metric.name, metric.value]))
      // What can still ask for frames in a window that is not drawn (step 10f): running animations (CSS, Web Animations;
      // SMIL counted separately, with whether its SVG's clock is paused), dialogs, and what sits outside the app root.
      const visual = await cdp('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const name = (el) => !el ? '?' : el.tagName.toLowerCase() + (el.getAttribute('data-testid') ? '[' + el.getAttribute('data-testid') + ']' : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')
          const root = document.querySelector('[data-testid="app-root"]')
          return {
            animations: document.getAnimations().slice(0, 20).map((a) => (a.animationName ?? a.transitionProperty ?? a.constructor.name) + ' ' + a.playState + ' on ' + name(a.effect?.target)),
            smil: [...document.querySelectorAll('animate, animateTransform, animateMotion, set')].length,
            smilRunning: [...document.querySelectorAll('svg')].filter((svg) => svg.querySelector('animate, animateTransform, animateMotion, set') && !svg.animationsPaused()).map(name),
            dialogs: [...document.querySelectorAll('[role="dialog"], dialog[open]')].map(name),
            outsideRoot: [...document.body.children].filter((el) => el !== root && !el.contains(root) && el.tagName !== 'SCRIPT').map(name),
            rootStyle: root?.getAttribute('style') ?? null,
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
          }
        })()`,
      }).catch((error) => ({ result: { value: { error: error.message } } }))
      extra = { ...extra, visual: visual.result?.value }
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
