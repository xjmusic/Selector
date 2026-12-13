import type { SelectorApi } from '../shared/ipc'

declare global {
  interface Window {
    selector: SelectorApi
  }
}

export {}
