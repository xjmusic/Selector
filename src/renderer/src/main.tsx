import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/shell.css'
import './styles/screens.css'
import './onboarding/onboarding.css'
import './smoke'
import './engine/boot'
import './session/boot'
import { bootOnboarding } from './onboarding/store'
import './onboarding/smokeChecks'
import { bootUsage } from './usage/watch'
import './usage/smokeChecks'
import './diagnostics/codecSupportSmokeCheck'
import { App } from './App'

// Before the first render, so a menu command sent as the window finishes loading (Help → Show Welcome) is heard.
bootOnboarding()
// Opt-in usage reporting: what the window notices, and the moment to ask (src/renderer/src/usage/watch.ts).
bootUsage()

// The bundled faces (tokens.css). They are loaded before the first render because the
// waveform and timeline canvases draw their text once per change, with whatever font is
// ready at that moment: a face that arrives later would leave fallback text on screen.
const FONT_FACES = ['300', '400', '500', '700'].map((weight) => `${weight} 13px Roboto`).concat(['400', '500', '700'].map((weight) => `${weight} 13px "Roboto Mono"`))

function render(): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

// The files are local, so this takes a few milliseconds; a face that fails to load must not keep the app from starting.
void Promise.allSettled(FONT_FACES.map((face) => document.fonts.load(face))).then(render)
