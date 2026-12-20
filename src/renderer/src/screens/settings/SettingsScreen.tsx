import { useEffect, useId, useState } from 'react'
import { productNameOf } from '@shared/edition'
import { DEFAULT_SETTINGS, IMPORT_MODES, type Settings } from '@shared/types'
import { IMPORT_MODE_HINT, IMPORT_MODE_LABEL } from '@core/audioAvailability'
import { countStatuses, useLibrary } from '@renderer/state/library'
import { attempt, toast } from '@renderer/state/toasts'
import { FullVersionLink } from '@renderer/components/FullVersionLink'
import { Icon } from '@renderer/components/Icon'
import { CueOutputPicker, OutputPicker } from '@renderer/components/OutputPicker'
import { sessionActions } from '@renderer/session/store'
import { PrivacyPanel } from '@renderer/usage/PrivacyPanel'
import { CHOICE_LOAD_LEAD_SEC } from '@renderer/session/controller'
import xjSymbol from '@renderer/assets/xj-symbol.png'
import { SETTING_LIMITS, excludedCount, gainToDb, normalizeSetting, parseSettingInput, pickNumeric, type NumericSetting } from './settingsFields'

function useSaveSettings(): (patch: Partial<Settings>) => Promise<void> {
  const setSettings = useLibrary((s) => s.setSettings)
  return async (patch) => {
    const saved = await attempt('Could not save the setting', () => window.selector.settings.set(patch))
    if (saved) setSettings(saved)
  }
}

interface NumberFieldProps {
  setting: NumericSetting
  label: string
  unit: string
  hint: string
  value: number
  onCommit(value: number): void
}

/** Text box that commits on blur or Enter, so half-typed numbers are never sent to the engine. */
function NumberField({ setting, label, unit, hint, value, onCommit }: NumberFieldProps) {
  const id = useId()
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const { min, max } = SETTING_LIMITS[setting]

  const commit = (): void => {
    const parsed = parseSettingInput(setting, text)
    if (parsed === null) {
      setText(String(value))
      return
    }
    setText(String(parsed))
    if (parsed !== value) onCommit(parsed)
  }

  return (
    <div className="field setting">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="row">
        <input
          id={id}
          className="input num setting-number"
          inputMode="decimal"
          value={text}
          aria-describedby={`${id}-hint`}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
            if (event.key === 'Escape') setText(String(value))
          }}
        />
        <span className="muted">{unit}</span>
        <span className="faint num">
          {min}–{max}
        </span>
      </div>
      <span className="field-hint" id={`${id}-hint`}>
        {hint}
      </span>
    </div>
  )
}

interface SliderFieldProps {
  setting: NumericSetting
  label: string
  hint: string
  value: number
  display: string
  onCommit(value: number): void
}

function SliderField({ setting, label, hint, value, display, onCommit }: SliderFieldProps) {
  const id = useId()
  // Dragging updates locally; the setting is saved on release so a drag is one IPC call, not hundreds.
  const [draft, setDraft] = useState<number | null>(null)
  const { min, max, step } = SETTING_LIMITS[setting]
  const shown = draft ?? value

  const commit = (): void => {
    if (draft === null) return
    const next = normalizeSetting(setting, draft)
    setDraft(null)
    if (next !== null && next !== value) onCommit(next)
  }

  return (
    <div className="field setting">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="row">
        <input
          id={id}
          className="range"
          type="range"
          min={min}
          max={max}
          step={step}
          value={shown}
          aria-describedby={`${id}-hint`}
          aria-valuetext={display}
          onChange={(event) => setDraft(Number(event.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <span className="num setting-readout">{draft === null ? display : `${Math.round(shown * 100)}%`}</span>
      </div>
      <span className="field-hint" id={`${id}-hint`}>
        {hint}
      </span>
    </div>
  )
}

export function SettingsScreen() {
  const settings = useLibrary((s) => s.settings)
  const libraryDir = useLibrary((s) => s.library.libraryDir)
  const records = useLibrary((s) => s.library.records)
  const appInfo = useLibrary((s) => s.appInfo)
  const setLibrary = useLibrary((s) => s.setLibrary)
  const save = useSaveSettings()
  const [moving, setMoving] = useState(false)

  // The output is opened while this screen is up, so the Audio section can say what the device really runs at.
  useEffect(() => {
    sessionActions.warm()
    return () => sessionActions.standDown()
  }, [])

  const prepared = countStatuses(records).prepared
  const referencedCount = records.filter((record) => record.audio?.storage === 'referenced').length
  const excluded = excludedCount(settings.recentExclusionRatio, prepared)
  const atDefaults = (Object.keys(SETTING_LIMITS) as NumericSetting[]).every((key) => settings[key] === DEFAULT_SETTINGS[key])

  const chooseDir = async (): Promise<void> => {
    setMoving(true)
    try {
      const snapshot = await attempt('Could not move the library', () => window.selector.library.chooseDir())
      if (snapshot) {
        setLibrary(snapshot)
        toast.success('Library folder changed')
      }
    } finally {
      setMoving(false)
    }
  }

  return (
    <div className="screen">
      <header className="screen-header">
        <div className="grow">
          <h1>Settings</h1>
          <p className="muted">Changes are saved immediately.</p>
        </div>
        <button type="button" className="btn" disabled={atDefaults} onClick={() => void save(pickNumeric(DEFAULT_SETTINGS))}>
          Restore defaults
        </button>
      </header>

      <div className="screen-scroll">
        <div className="settings-grid">
          <section className="panel" aria-label="Playback">
            <div className="panel-header">
              <span className="panel-title">Playback</span>
            </div>
            <div className="panel-body col gap-5">
              <NumberField
                setting="targetBpm"
                label="Target BPM"
                unit="BPM"
                hint="Every record is time-stretched to this tempo without changing its pitch. Takes effect the next time playback starts."
                value={settings.targetBpm}
                onCommit={(targetBpm) => void save({ targetBpm })}
              />
              <NumberField
                setting="lockLeadBeats"
                label="Lock-in lead"
                unit="beats"
                hint={`The next record and its transition can be changed until this many beats before it starts (${(settings.lockLeadBeats / 4).toFixed(settings.lockLeadBeats % 4 ? 2 : 0)} bars of 4/4), less the ${CHOICE_LOAD_LEAD_SEC} s a newly chosen record needs to load.`}
                value={settings.lockLeadBeats}
                onCommit={(lockLeadBeats) => void save({ lockLeadBeats })}
              />
              <SliderField
                setting="masterGain"
                label="Master gain"
                hint="Output level after the mix."
                value={settings.masterGain}
                display={`${Math.round(settings.masterGain * 100)}% · ${gainToDb(settings.masterGain)}`}
                onCommit={(masterGain) => void save({ masterGain })}
              />
            </div>
          </section>

          <section className="panel" aria-label="Audio" data-testid="settings-audio">
            <div className="panel-header">
              <span className="panel-title">Audio</span>
            </div>
            <div className="panel-body col gap-4">
              <OutputPicker />
              <span className="field-hint">
                The mix plays through this output, and so does the Prepare audition unless a cue output is chosen below. A device that is unplugged falls back to the system default
                and comes back by itself when it is reconnected.
              </span>
              <CueOutputPicker />
            </div>
          </section>

          <section className="panel" aria-label="Selection">
            <div className="panel-header">
              <span className="panel-title">Selection</span>
            </div>
            <div className="panel-body col gap-5">
              <SliderField
                setting="recentExclusionRatio"
                label="Exclude recently played"
                hint={
                  prepared > 1
                    ? `The most recently played share of the playlist is never chosen next. If all ${prepared} of your prepared records were in one playlist, ${excluded} would be held back.`
                    : 'The most recently played share of the playlist is never chosen next. The default is 50%.'
                }
                value={settings.recentExclusionRatio}
                display={`${Math.round(settings.recentExclusionRatio * 100)}%`}
                onCommit={(recentExclusionRatio) => void save({ recentExclusionRatio })}
              />
              <SliderField
                setting="maxStretchPercent"
                label="Stretch limit"
                hint="Records whose tempo is further than this from the session tempo are not picked automatically (you can still pick one by hand). Past about 8% a time-stretch starts to colour the sound. The default is 10%."
                value={settings.maxStretchPercent}
                display={`±${settings.maxStretchPercent}%`}
                onCommit={(maxStretchPercent) => void save({ maxStretchPercent })}
              />
            </div>
          </section>

          <section className="panel" aria-label="Library">
            <div className="panel-header">
              <span className="panel-title">Library</span>
            </div>
            <div className="panel-body col gap-4">
              <div className="field">
                <span className="field-label">Library folder</span>
                <code className="selectable library-dir">{libraryDir || 'Unknown'}</code>
                <span className="field-hint">Records, preparation, cached analysis and the audio files you chose to copy all live here.</span>
              </div>
              <div className="row">
                <button type="button" className="btn" onClick={() => void chooseDir()} disabled={moving}>
                  {moving ? <span className="spinner" /> : <Icon name="folder" />} Choose folder…
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => void attempt('Could not open the folder', () => window.selector.library.reveal())}>
                  <Icon name="external" /> Reveal in file manager
                </button>
              </div>
              <div className="field" role="radiogroup" aria-label="When adding music" data-testid="settings-import-mode">
                <span className="field-label">When adding music</span>
                {IMPORT_MODES.map((mode) => (
                  <label key={mode} className={`choice choice-compact${settings.importMode === mode ? ' is-selected' : ''}`}>
                    <input type="radio" name="settings-import-mode" value={mode} checked={settings.importMode === mode} onChange={() => void save({ importMode: mode })} />
                    <span className="col gap-1">
                      <span>{IMPORT_MODE_LABEL[mode]}</span>
                      <span className="field-hint">{IMPORT_MODE_HINT[mode]}</span>
                    </span>
                  </label>
                ))}
                <span className="field-hint">
                  {settings.importMode
                    ? `Applies to music you add from now on.${referencedCount > 0 ? ` ${referencedCount} of your records ${referencedCount === 1 ? 'plays' : 'play'} from where the file is; "Copy into library" in the Library takes a copy of any of them.` : ''}`
                    : 'Not chosen yet: you will be asked the first time you add music.'}
                </span>
              </div>
            </div>
          </section>

          <PrivacyPanel />

          <section className="panel" aria-label="About">
            <div className="panel-header">
              <span className="panel-title">About</span>
            </div>
            <div className="panel-body about">
              <img className="about-mark" src={xjSymbol} alt="" width={56} height={56} draggable={false} />
              <div className="col gap-2">
                <p className="about-name">
                  {/* The edition's name: "XJ Selector Demo" for the demo. */}
                  {productNameOf(appInfo?.edition ?? 'full')} <span className="num selectable">{appInfo ? `v${appInfo.version}` : 'version unknown'}</span>
                </p>
                <p className="muted">Next-gen Record Party{appInfo ? ` · ${appInfo.platform}` : ''}</p>
                {appInfo?.trackLimit != null && (
                  <p className="muted" data-testid="about-edition">
                    Demo: a {appInfo.trackLimit}-track library. <FullVersionLink className="guide-link" />
                  </p>
                )}
                <p className="muted">XJ Selector — an XJ music product. © 2026 Outright Mental Inc.</p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
