import { protocol } from 'electron'
import { MEDIA_SCHEME } from '@shared/ipc'
import { serveAudio, type AudioLocator } from './mediaResponse'

/**
 * Must run before the app's `ready` event. `standard` gives the scheme real
 * origins/hosts (so `audio` parses as a host), `stream` lets <audio> elements
 * seek, and `supportFetchAPI` + `corsEnabled` let the renderer fetch() whole files.
 */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ])
}

/** Must run after `ready`. Serves `selector-media://audio/<recordId>` and `selector-media://art/<recordId>` from the library. */
export function installMediaProtocol(library: AudioLocator): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    try {
      return await serveAudio(request, library)
    } catch (error) {
      console.error('[media] request failed', error)
      return new Response('Internal error', { status: 500 })
    }
  })
}
