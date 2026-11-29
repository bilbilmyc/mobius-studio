import { useEffect, useState } from 'react'
import type { EpisodeNote, EpisodeOutline, Script } from '../shared'
import { invoke } from './ipc'

export function StoryOutline({ outline }: { outline: EpisodeOutline }) {
  return (
    <div className="episode-outline">
      <p className="episode-synopsis">{outline.synopsis}</p>
      <details>
        <summary>角色与故事节奏</summary>
        {outline.cast.length > 0 && (
          <dl>
            {outline.cast.map((c) => (
              <div key={c.name}>
                <dt>{c.name}</dt>
                <dd>{c.detail}</dd>
              </div>
            ))}
          </dl>
        )}
        <ol>
          {outline.beats.map((b, i) => (
            <li key={i}>
              {b.turn} <small>约 {b.seconds} 秒</small>
            </li>
          ))}
        </ol>
        {outline.continuity.length > 0 && (
          <>
            <h4>连续性要点</h4>
            <ul>
              {outline.continuity.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </>
        )}
      </details>
    </div>
  )
}

export function EpisodeDetails({ script }: { script: Script }) {
  const ep = script.episode
  const [checks, setChecks] = useState<EpisodeNote[]>([]),
    [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setChecks([])
    setError('')
    if (ep)
      invoke<EpisodeNote[]>('episode_checks', { scriptId: script.id })
        .then((v) => {
          if (active) setChecks(v)
        })
        .catch((e) => {
          if (active) setError(String(e))
        })
    return () => {
      active = false
    }
  }, [script, ep])
  if (!ep) return null
  const seconds = script.scenes.reduce((n, s) => n + (s.seconds ?? 0), 0)
  const missing = script.scenes.filter((s) => !s.seconds).length
  const notes = [...ep.notes, ...checks]
  return (
    <section className="episode-published" aria-label="单集故事与审稿">
      <header>
        <h3>本集故事</h3>
        <small>
          计划 {seconds} 秒 · 目标 {ep.seconds} 秒{missing ? ' · ' + missing + ' 镜待定时长' : ''}
        </small>
      </header>
      <StoryOutline outline={ep.outline} />
      <details open={notes.length > 0 || !ep.reviewed}>
        <summary>分镜检查{notes.length > 0 ? '（' + notes.length + ' 条提示）' : ''}</summary>
        <p>
          {ep.reviewed
            ? '生成时已审阅人物动机、信息揭露和道具衔接。'
            : '已保存分镜初稿。模型审稿未完成，可用「局部改稿」再检查。'}
        </p>
        {notes.map((n, i) => {
          const index = script.scenes.findIndex((s) => s.id === n.sceneId)
          return (
            index >= 0 && (
              <p key={i}>
                <a href={'#scene-' + n.sceneId}>第 {index + 1} 镜</a> · {n.message}
              </p>
            )
          )
        })}
        {error && <p role="alert">{error}</p>}
      </details>
    </section>
  )
}
