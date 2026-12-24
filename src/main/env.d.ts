/** Build-time values electron-vite reads from `.env*` files and the environment (MAIN_VITE_ prefix: main process only). */
interface ImportMetaEnv {
  readonly MAIN_VITE_YOUTUBE_CLIENT_SECRET?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
