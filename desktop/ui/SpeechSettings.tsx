import { useEffect, useState, type FormEvent } from 'react'
import { invoke } from './ipc'

interface Connection {
  base: string
  model: string
  defaultVoice: string
  configured: boolean
  hasKey: boolean
}
export const cosyVoices = ['FunAudioLLM/CosyVoice2-0.5B:anna', 'FunAudioLLM/CosyVoice2-0.5B:alex']

export function SpeechSettings({ saved }: { saved?: () => void }) {
  const [original, setOriginal] = useState<Connection>()
  const [draft, setDraft] = useState<Connection>()
  const [key, setKey] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    invoke<Connection>('speech_settings')
      .then((c) => {
        if (active) {
          setOriginal(c)
          setDraft(c)
        }
      })
      .catch((e) => {
        if (active) setMessage(String(e))
      })
    return () => {
      active = false
    }
  }, [])
  if (!draft) return <p role="status">{message || '正在读取配音服务…'}</p>
  const same = draft.base.trim().replace(/\/+$/, '') === original?.base && original.hasKey
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!draft || busy) return
    setBusy(true)
    setMessage('')
    try {
      const c = await invoke<Connection>('save_speech_settings', {
        base: draft.base,
        model: draft.model,
        defaultVoice: draft.defaultVoice,
        key,
      })
      setOriginal(c)
      setDraft(c)
      setKey('')
      setMessage('配音服务已保存。')
      saved?.()
    } catch (e) {
      setMessage(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="integration-form" onSubmit={submit}>
      <fieldset disabled={busy} className="storage-fields">
        <label>
          语音服务根地址
          <input
            type="url"
            required
            value={draft.base}
            onChange={(e) => {
              setKey('')
              setDraft({ ...draft, base: e.target.value })
            }}
          />
        </label>
        <small>兼容 /audio/speech。硅基流动可使用 CosyVoice2，也可连接本机语音服务。</small>
        <label>
          语音模型 ID
          <input
            required
            value={draft.model}
            onChange={(e) => setDraft({ ...draft, model: e.target.value })}
          />
        </label>
        <label>
          默认音色 ID
          <input
            required
            list="speech-default-voices"
            value={draft.defaultVoice}
            onChange={(e) => setDraft({ ...draft, defaultVoice: e.target.value })}
          />
        </label>
        <datalist id="speech-default-voices">
          {cosyVoices.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <label>
          语音服务 API Key
          <input
            type="password"
            autoComplete="new-password"
            value={key}
            placeholder={same ? '已保存，留空沿用' : '使用此语音服务的凭据'}
            onChange={(e) => setKey(e.target.value)}
            required={draft.base.trim().replace(/\/+$/, '') === 'https://api.siliconflow.cn/v1' && !same}
          />
        </label>
      </fieldset>
      <div className="form-end">
        <button className="primary" disabled={busy}>
          保存配音服务
        </button>
        <span role="status">{message}</span>
      </div>
    </form>
  )
}
