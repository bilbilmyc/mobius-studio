import { useEffect, useRef, useState } from 'react'
import type { EpisodeDraft, ScriptRun, WriterService } from '../shared'
import { Modal } from './Editor'
import { StoryOutline } from './EpisodeOutline'
import { invoke } from './ipc'

interface Props {
  writer?: WriterService
  initialBrief: string
  rememberBrief: (text: string) => void
  initialId?: string
  configure: () => void
  started: (run: ScriptRun) => void
  close: () => void
}

export function EpisodeComposer({
  writer,
  initialBrief,
  rememberBrief,
  initialId,
  configure,
  started,
  close,
}: Props) {
  const [id, setId] = useState(() => crypto.randomUUID().replaceAll('-', ''))
  const [brief, setBrief] = useState(initialBrief),
    [seconds, setSeconds] = useState(60)
  const [draft, setDraft] = useState<EpisodeDraft>(),
    [saved, setSaved] = useState<EpisodeDraft[]>([])
  const [feedback, setFeedback] = useState(''),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const locked = useRef(false)
  function choose(d: EpisodeDraft) {
    setId(d.id)
    setBrief(d.brief)
    setSeconds(d.seconds)
    setDraft(d)
    setFeedback('')
    setError('')
  }
  useEffect(() => {
    let live = true
    invoke<EpisodeDraft[]>('list_episode_drafts')
      .then((list) => {
        if (!live) return
        setSaved(list)
        const prior = list.find((d) => d.id === initialId)
        if (prior) choose(prior)
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [initialId])
  async function run(
    label: string,
    fn: (target: Pick<WriterService, 'id' | 'base' | 'model'>) => Promise<void>,
  ) {
    if (locked.current || !writer?.hasKey) return
    locked.current = true
    setBusy(label)
    setError('')
    try {
      await fn({ id: writer.id, base: writer.base, model: writer.model })
    } catch (e) {
      setError(String(e))
    } finally {
      locked.current = false
      setBusy('')
    }
  }
  function plan() {
    void run(draft ? '正在按你的要求修改故事…' : '正在写这一集的故事…', async (target) => {
      const next = await invoke<EpisodeDraft>('plan_episode', {
        target,
        input: { id, brief, seconds, revision: draft?.revision ?? 0, feedback },
      })
      choose(next)
      setSaved((all) => [next, ...all.filter((d) => d.id !== next.id)])
    })
  }
  function makeBoard() {
    if (draft)
      void run('正在提交分镜任务…', async (target) => {
        started(
          await invoke<ScriptRun>('start_episode_run', {
            draftId: draft.id,
            revision: draft.revision,
            target,
          }),
        )
      })
  }
  function fresh() {
    setDraft(undefined)
    setId(crypto.randomUUID().replaceAll('-', ''))
    setBrief('')
    setSeconds(60)
    setFeedback('')
    setError('')
  }
  return (
    <Modal
      title="一句话写一集"
      wide
      close={() => {
        if (!locked.current) close()
      }}
    >
      <div className="project-tools episode-composer">
        {!draft && saved.length > 0 && (
          <details open={!!initialId}>
            <summary>继续已保存的故事（{saved.length}）</summary>
            <ul className="episode-saved">
              {saved.map((d) => (
                <li key={d.id}>
                  <button disabled={!!busy} onClick={() => choose(d)}>
                    {d.outline.title} · {d.seconds} 秒
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {!draft ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              plan()
            }}
          >
            <fieldset disabled={!!busy}>
              <label>
                这集想讲什么？
                <textarea
                  rows={4}
                  maxLength={12000}
                  required
                  value={brief}
                  onChange={(e) => setBrief(e.target.value)}
                  placeholder="爸爸的照相馆今天关门，我想拍个父女短剧，温暖一点，别煽情。"
                />
              </label>
              <label>
                目标片长
                <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
                  {[30, 60, 90, 120].map((n) => (
                    <option key={n} value={n}>
                      约 {n} 秒
                    </option>
                  ))}
                </select>
              </label>
              {writer?.hasKey && (
                <button className="primary" disabled={!brief.trim()}>
                  先看故事
                </button>
              )}
            </fieldset>
          </form>
        ) : (
          <>
            <div className="episode-heading">
              <h3>{draft.outline.title}</h3>
              <small>
                {draft.seconds} 秒 · {draft.outline.beats.length} 镜
              </small>
            </div>
            <StoryOutline outline={draft.outline} />
            <label>
              想调整哪里？
              <textarea
                rows={2}
                maxLength={4000}
                disabled={!!busy}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="例如，让爸爸嘴再硬一点，保留结尾。"
              />
            </label>
            <div className="project-actions">
              {writer?.hasKey && (
                <>
                  <button disabled={!!busy || !feedback.trim()} onClick={plan}>
                    按意见改故事
                  </button>
                  <button className="primary" disabled={!!busy || !!feedback.trim()} onClick={makeBoard}>
                    {draft.hasBoard ? '继续审阅已有分镜' : '采用故事并生成分镜'}
                  </button>
                </>
              )}
              <button disabled={!!busy} onClick={fresh}>
                另写一个故事
              </button>
            </div>
            <small>
              故事已保存在本机。
              {draft.hasBoard ? '继续时沿用已生成的分镜。' : '采用后由剧本模型编写分镜，再审阅一次。'}
            </small>
          </>
        )}
        {!writer?.hasKey && (
          <button
            onClick={() => {
              rememberBrief(brief)
              configure()
            }}
          >
            配置剧本模型
          </button>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
