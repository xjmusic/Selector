/**
 * The worker that buffers are sent to in order to be freed (see discard.ts).
 * It keeps nothing: it only says that the buffers have arrived, after which
 * the page ends it and everything it was sent goes with it.
 */
const scope = self as unknown as { onmessage: ((event: MessageEvent<{ id: number }>) => void) | null; postMessage(message: { id: number }): void }

scope.onmessage = (event) => {
  scope.postMessage({ id: event.data.id })
}
