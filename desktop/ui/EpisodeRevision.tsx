import { useRef, useState } from 'react'
import type { EpisodeProposal, Script, WriterService } from '../shared'
import { Modal } from './Editor'
import { invoke } from './ipc'

const fields = {
  heading: '场景',
  action: '画面与动作',
  dialogue: '台词',
  imagePrompt: '图片提示词',
  videoPrompt: '视频提示词',
} as const
const names = Object.keys(fields) as (keyof typeof fields)[]
interface Props {
  script: Script
  writer?: WriterService
  close: () => void
  configure: () => void
  beforeSave: () => Promise<void>
  saved: (s: Script) => void
}
export function EpisodeRevision({ script, writer, close, configure, beforeSave, saved }: Props) {
  const fixed = (id: string) => Object.values(script.finals[id] ?? {}).some(Boolean)
  const [allowed, setAllowed] = useState(() => script.scenes.filter((s) => !fixed(s.id)).map((s) => s.id))
  const [instruction, setInstruction] = useState(''),
    [result, setResult] = useState<EpisodeProposal>()
  const [chosen, choose] = useState<string[]>([]),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const lock = useRef(false)
  async function act(label: string, fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(label)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      lock.current = false
      setBusy('')
    }
  }
  function preview() {
    if (!writer?.hasKey) return
    void act('正在读整集并拟定修改…', async () => {
      const { id, model, base } = writer
      const proposal = await invoke<EpisodeProposal>('preview_episode_revision', {
        scriptId: script.id,
        instruction,
        sceneIds: allowed,
        target: { id, model, base },
      })
      setResult(proposal)
      choose(proposal.changes.map((ch) => ch.before.id))
    })
  }
  function adopt() {
    if (result)
      void act('正在保存选中的修改…', async () => {
        await beforeSave()
        saved(await invoke<Script>('apply_episode_revision', { proposal: result, sceneIds: chosen }))
        close()
      })
  }
  const number = (id: string) => script.scenes.findIndex((s) => s.id === id) + 1
  return (
    <Modal
      title="局部改稿"
      wide
      close={() => {
        if (!lock.current) close()
      }}
    >
      <div className="project-tools episode-revision">
        <h3>{script.title}</h3>
        {!result ? (
          <fieldset disabled={!!busy}>
            <label>
              你想怎么改？
              <textarea
                rows={3}
                maxLength={4000}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="例如，保留结尾，让中间两个人的争执更短、更有火药味。"
              />
            </label>
            <details>
              <summary>
                可修改的镜头（{allowed.length} / {script.scenes.length}）
              </summary>
              <p>取消勾选可保留原稿。已有画面定稿的镜头自动锁定。</p>
              {script.scenes.map((s, i) => (
                <label key={s.id}>
                  <input
                    type="checkbox"
                    aria-label={'允许改第 ' + (i + 1) + ' 镜'}
                    disabled={fixed(s.id)}
                    checked={!fixed(s.id) && allowed.includes(s.id)}
                    onChange={(e) =>
                      setAllowed((ids) =>
                        e.target.checked ? [...ids, s.id] : ids.filter((id) => id !== s.id),
                      )
                    }
                  />
                  第 {i + 1} 镜 · {s.heading}
                  {fixed(s.id) ? '（已定稿）' : ''}
                </label>
              ))}
            </details>
            {writer?.hasKey ? (
              <button className="primary" disabled={!instruction.trim() || !allowed.length} onClick={preview}>
                预览修改
              </button>
            ) : (
              <button onClick={configure}>配置剧本模型</button>
            )}
          </fieldset>
        ) : (
          <fieldset disabled={!!busy}>
            <p>
              {result.summary || (result.changes.length ? '选择要采用的修改。' : '本次没有需要修改的镜头。')}
            </p>
            {result.changes.map((change) => (
              <section className="episode-change" key={change.before.id}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={'采用第 ' + number(change.before.id) + ' 镜'}
                    checked={chosen.includes(change.before.id)}
                    onChange={(e) =>
                      choose((ids) =>
                        e.target.checked
                          ? [...ids, change.before.id]
                          : ids.filter((id) => id !== change.before.id),
                      )
                    }
                  />
                  第 {number(change.before.id)} 镜 · {change.before.heading}
                </label>
                <p>{change.reason}</p>
                {names
                  .filter((key) => change.before[key] !== change.after[key])
                  .map((key) => (
                    <div key={key}>
                      <h4>{fields[key]}</h4>
                      <dl>
                        <dt>原稿</dt>
                        <dd>{change.before[key] || '无'}</dd>
                        <dt>改稿</dt>
                        <dd>{change.after[key] || '无'}</dd>
                      </dl>
                    </div>
                  ))}
                {change.before.dialogue !== change.after.dialogue &&
                  Object.keys(script.dubbing.shots[change.before.id]?.takes ?? {}).length > 0 && (
                    <small>改动的台词需重新配音，未改的句子沿用已有录音。</small>
                  )}
              </section>
            ))}
            {result.notes.map((n, i) => (
              <p key={i}>
                第 {number(n.sceneId)} 镜 · {n.message}
              </p>
            ))}
            <div className="project-actions">
              <button
                onClick={() => {
                  setResult(undefined)
                  setError('')
                }}
              >
                返回改稿要求
              </button>
              {result.changes.length > 0 && (
                <button className="primary" disabled={!chosen.length} onClick={adopt}>
                  采用选中修改
                </button>
              )}
            </div>
          </fieldset>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
