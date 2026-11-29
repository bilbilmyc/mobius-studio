import { useEffect, useId, useRef, useState } from 'react'
import type { Scene, Script, VoiceSource, VoiceTake } from '../shared'
import { Modal } from './Editor'
import { convertFileSrc, invoke } from './ipc'
import { cosyVoices, SpeechSettings } from './SpeechSettings'

interface Cue {
  id: string
  text: string
  role: string
  voice: string
}
interface Info {
  cues: Cue[]
  configured: boolean
  defaultVoice: string
  model: string
}
export interface VoicePreview {
  location: string
  seconds: number
}
export const voiceUrl = (p: VoicePreview) =>
  p.location.startsWith('http://127.0.0.1:') ? p.location : convertFileSrc(p.location)
type Change =
  | { type: 'dialogue'; previous: string; text: string }
  | { type: 'source'; source: VoiceSource }
  | { type: 'mix'; originalVolume: number; voiceVolume: number }
  | { type: 'role'; cueId: string; role: string; voice: string }

function LineEditor({
  cue,
  take,
  roles,
  fallback,
  model,
  ready,
  run,
  save,
  generate,
  listen,
}: {
  cue: Cue
  take?: VoiceTake
  roles: Record<string, string>
  fallback: string
  model: string
  ready: boolean
  run: (fn: () => Promise<void>) => void
  save: (change: Change) => Promise<void>
  generate: () => Promise<void>
  listen: () => Promise<void>
}) {
  const [role, setRole] = useState(cue.role),
    [voice, setVoice] = useState(cue.voice)
  useEffect(() => {
    setRole(cue.role)
    setVoice(cue.voice)
  }, [cue.role, cue.voice])
  const list = useId(),
    changed = role.trim() !== cue.role || voice.trim() !== cue.voice
  const saveRole = () => save({ type: 'role', cueId: cue.id, role, voice })
  const oldVoice = take && (take.role !== role || take.voice !== voice || take.model !== model)
  return (
    <li className="dub-cue">
      <p>{cue.text}</p>
      <div className="dub-fields">
        <label>
          角色
          <input
            value={role}
            list={list + '-roles'}
            maxLength={48}
            onChange={(e) => {
              setRole(e.target.value)
              setVoice(roles[e.target.value] ?? fallback)
            }}
          />
        </label>
        <datalist id={list + '-roles'}>
          {Object.keys(roles).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </datalist>
        <label>
          角色音色 ID
          <input value={voice} list={list + '-voices'} onChange={(e) => setVoice(e.target.value)} />
        </label>
        <datalist id={list + '-voices'}>
          {[...new Set([fallback, ...Object.values(roles), ...cosyVoices])].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </datalist>
      </div>
      <div className="project-actions">
        {changed && (
          <button disabled={!role.trim() || !voice.trim()} onClick={() => run(saveRole)}>
            保存角色音色
          </button>
        )}
        <button
          disabled={!ready || !role.trim() || !voice.trim()}
          onClick={() =>
            run(async () => {
              if (changed) await saveRole()
              await generate()
            })
          }
        >
          {take ? '重做这一句' : '生成这一句'}
        </button>
        {take && <button onClick={() => run(listen)}>试听这一句</button>}
        {take && (
          <small>
            {(take.audio.frames / 48000).toFixed(2)} 秒{oldVoice ? ' · 重做后使用新音色或模型' : ''}
          </small>
        )}
      </div>
    </li>
  )
}

export function SceneDubbing({
  script,
  scene,
  saved,
  close,
}: {
  script: Script
  scene: Scene
  saved: (s: Script) => void
  close: () => void
}) {
  const [info, setInfo] = useState<Info>(),
    [revision, refresh] = useState(0),
    [configure, setConfigure] = useState(false)
  const [text, setText] = useState(scene.dialogue),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('')
  const [audio, setAudio] = useState<{ url: string; label: string; key: number }>()
  const lock = useRef(false),
    previewKey = useRef(0)
  const shot = script.dubbing.shots[scene.id],
    original = shot?.originalVolume ?? 100,
    dub = shot?.voiceVolume ?? 100
  const [originalVolume, setOriginal] = useState(original),
    [voiceVolume, setVoice] = useState(dub)
  const args = { scriptId: script.id, sceneId: scene.id }
  useEffect(() => {
    setText(scene.dialogue)
  }, [scene.dialogue])
  useEffect(() => {
    setOriginal(original)
    setVoice(dub)
  }, [original, dub])
  useEffect(() => {
    let active = true
    invoke<Info>('scene_voice', { scriptId: script.id, sceneId: scene.id })
      .then((v) => {
        if (active) setInfo(v)
      })
      .catch((e) => {
        if (active) setMessage(String(e))
      })
    return () => {
      active = false
    }
  }, [script, scene.id, revision])
  async function run(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setMessage(String(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function save(change: Change) {
    saved(await invoke<Script>('change_scene_voice', { ...args, change }))
    setAudio(undefined)
  }
  async function listen(cueId?: string) {
    const p = await invoke<VoicePreview | null>('preview_scene_voice', { ...args, cueId })
    if (!p) throw Error('请先选择本镜配音。')
    setAudio({ url: voiceUrl(p), label: cueId ? '单句试听' : '本镜配音试听', key: ++previewKey.current })
  }
  return (
    <Modal title="分镜配音" wide close={close}>
      <div className="project-tools dubbing-panel">
        <h3>{scene.heading}</h3>
        <fieldset disabled={busy}>
          <label>
            本镜台词
            <textarea
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="角色名：台词。"
            />
          </label>
          {text !== scene.dialogue && (
            <button onClick={() => run(() => save({ type: 'dialogue', previous: scene.dialogue, text }))}>
              保存台词
            </button>
          )}
          <div className="dub-fields">
            <label>
              配音来源
              <select
                value={shot?.source ?? 'original'}
                onChange={(e) => run(() => save({ type: 'source', source: e.target.value as VoiceSource }))}
              >
                <option value="original">仅原声</option>
                <option value="imported" disabled={!shot?.imported}>
                  导入的录音
                </option>
                <option value="lines">逐句配音</option>
              </select>
            </label>
            <button
              onClick={() =>
                run(async () => {
                  const [item] = await window.studio.pick('dubbing', false)
                  if (item) {
                    saved(await invoke<Script>('import_scene_voice', { ...args, item }))
                    setAudio(undefined)
                  }
                })
              }
            >
              导入 WAV / MP3
            </button>
          </div>
          {shot?.imported && (
            <small>
              已导入 {shot.imported.name} · {(shot.imported.frames / 48000).toFixed(2)} 秒
            </small>
          )}
          <div className="dub-fields">
            <label>
              原声音量 {originalVolume}%
              <input
                type="range"
                aria-label="原声音量"
                min="0"
                max="100"
                value={originalVolume}
                onChange={(e) => setOriginal(+e.target.value)}
              />
            </label>
            <label>
              配音音量 {voiceVolume}%
              <input
                type="range"
                aria-label="配音音量"
                min="0"
                max="100"
                value={voiceVolume}
                onChange={(e) => setVoice(+e.target.value)}
              />
            </label>
          </div>
          {(originalVolume !== original || voiceVolume !== dub) && (
            <button onClick={() => run(() => save({ type: 'mix', originalVolume, voiceVolume }))}>
              应用音量
            </button>
          )}
          {shot && shot.source !== 'original' && (
            <button onClick={() => run(() => listen())}>试听本镜配音</button>
          )}
        </fieldset>
        {audio && (
          <label>
            {audio.label}
            <audio
              key={audio.key}
              controls
              autoPlay
              src={audio.url}
              onError={() => setMessage('此录音无法播放。')}
            />
          </label>
        )}
        <div className="dub-heading">
          <h3>逐句配音</h3>
          <button onClick={() => setConfigure(!configure)}>
            {configure ? '收起配音服务' : '配置配音服务'}
          </button>
        </div>
        {configure && (
          <SpeechSettings
            saved={() => {
              refresh((n) => n + 1)
              setConfigure(false)
            }}
          />
        )}
        {info && !info.configured && <small>保存配音服务后即可生成。已有录音可直接导入。</small>}
        <fieldset disabled={busy || text !== scene.dialogue}>
          <ol className="dub-lines">
            {info?.cues.map((cue) => (
              <LineEditor
                key={cue.id}
                cue={cue}
                take={shot?.takes[cue.id]}
                roles={script.dubbing.voices}
                fallback={info.defaultVoice}
                model={info.model}
                ready={info.configured}
                run={(fn) => void run(fn)}
                save={save}
                generate={async () => {
                  setAudio(undefined)
                  saved(await invoke<Script>('synthesize_scene_line', { ...args, cueId: cue.id }))
                  setMessage('这一句的配音已保存。')
                }}
                listen={() => listen(cue.id)}
              />
            ))}
          </ol>
        </fieldset>
        {busy && <p role="status">正在处理配音…</p>}
        {message && <p role="status">{message}</p>}
      </div>
    </Modal>
  )
}
