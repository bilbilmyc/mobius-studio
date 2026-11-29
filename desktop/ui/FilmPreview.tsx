import { useEffect, useRef, useState } from 'react'
import { invoke } from './ipc'
import { DubbedPlayer } from './DubbedPlayer'
import type { FilmSettings, JobView, Picked, Script, ShotLink } from '../shared'
import { Modal } from './Editor'
const filmRatios = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9']
async function captureCurrent(video: HTMLVideoElement | null, id: string, seconds: number): Promise<Picked> {
  try {
    if (!video) throw Error('当前帧未加载。')
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.height) throw Error('当前帧未加载。')
    ctx.drawImage(video, 0, 0)
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(Error('当前帧读取失败。'))), 'image/png')
    )
    return await invoke<Picked>('save_captured_frame', new Uint8Array(await blob.arrayBuffer()))
  } catch {
    return invoke<Picked>('extract_frame', { id, seconds })
  }
}
export type NextFrame = (job: JobView, motion: string, pick?: Picked, target?: ShotLink, plannedSeconds?: number) => Promise<void>
export function FilmPreview({
  script,
  jobs,
  close,
  frame,
  locate,
  saved,
  openVoice,
}: {
  script: Script
  jobs: JobView[]
  close: () => void
  frame: NextFrame
  locate: (id: string) => void
  saved: (script: Script) => void
  openVoice: (sceneId:string) => void
}) {
  const clips = script.scenes.map((s) => jobs.find((j) => j.id === script.finals[s.id]?.video && j.file))
  const key = clips.map((j) => j?.id ?? '').join('/')
  const [specs, setSpecs] = useState<Record<string, { seconds: number; width: number; height: number }>>({}),
    [index, select] = useState(0),
    [playing, play] = useState(false)
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  const player = useRef<HTMLVideoElement>(null),
    job = clips[index],
    next = script.scenes[index + 1]
  const settings = script.film
  const first = clips[0]
  const firstSize = first && specs[first.id]
  const requested = first?.filmIntent?.ratio
  const sourceRatio = firstSize && firstSize.width / firstSize.height
  const [x, y] = settings.ratio.split(':').map(Number)
  const ratio = settings.ratio === 'source' ? sourceRatio : settings.ratio === 'request'
    ? (requested ? requested[0] / requested[1] : sourceRatio) : x / y
  const keepSound = (clip: JobView, sceneId: string) => settings.audio[sceneId] ?? clip.filmIntent?.keepAudio ?? true
  useEffect(() => {
    let mounted = true
    setSpecs({})
    void (async () => {
      const { measureVideo } = await import('./videoTracks')
      for (const id of key.split('/').filter(Boolean)) {
        if (!mounted) break
        try {
          const value = await measureVideo(id)
          if (mounted) setSpecs(old => ({ ...old, [id]: value }))
        } catch (e) {
          if (mounted) setMessage(String(e))
        }
      }
    })().catch((e) => {
      if (mounted) setMessage(String(e))
    })
    return () => {
      mounted = false
    }
  }, [key])
  async function act(fn: () => Promise<void>) {
    setBusy(true)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setMessage(String(e))
    } finally {
      setBusy(false)
    }
  }
  function changeSettings(nextSettings: FilmSettings) {
    void act(async () => saved(await invoke<Script>('set_film_settings', { scriptId: script.id, settings: nextSettings })))
  }
  function setAudio(clip: JobView, sceneId: string, keep: boolean) {
    const audio = { ...settings.audio }
    if (keep === (clip.filmIntent?.keepAudio ?? true)) delete audio[sceneId]
    else audio[sceneId] = keep
    changeSettings({ ...settings, audio })
  }
  const ready = clips.every((j) => j && specs[j.id])
  const complete = clips.every(Boolean)
  const total = clips.reduce((sum, j) => sum + (j ? specs[j.id]?.seconds ?? 0 : 0), 0)
  return (
    <Modal wide title="整片预览与交付" close={close}>
      <div className="project-tools">
        <h3>{script.title}</h3>
        <div className="film-settings">
          <label>成片画幅<select value={settings.ratio} disabled={busy}
            onChange={e => changeSettings({ ...settings, ratio: e.target.value })}>
            <option value="request">跟随首镜请求{requested ? '（' + requested.join(':') + '）' : first ? '（原片画幅）' : '（首镜待定稿）'}</option>
            <option value="source">首镜原片画幅</option>
            {filmRatios.map(value => <option key={value}>{value}</option>)}
            {settings.ratio.includes(':') && !filmRatios.includes(settings.ratio) && <option>{settings.ratio}</option>}
          </select></label>
          <label>画面适配<select value={settings.fit} disabled={busy}
            onChange={e => changeSettings({ ...settings, fit: e.target.value as FilmSettings['fit'] })}>
            <option value="pad">完整画面，黑边补齐</option><option value="crop">居中裁切，铺满画幅</option>
          </select></label>
        </div>
        <ol className="film-shots">
          {clips.map((j, i) => (
            <li key={script.scenes[i].id}>
              <button
                onClick={() => {
                  if (!j) {
                    locate(script.scenes[i].id)
                    return
                  }
                  select(i)
                  play(false)
                }}
              >
                {script.scenes[i].heading} ·{' '}
                {j ? (specs[j.id]?.seconds.toFixed(2) ?? '…') + ' 秒' : '缺少视频，定位到此镜'}
              </button>
              {j && <label><input type="checkbox" checked={keepSound(j, script.scenes[i].id)} disabled={busy}
                aria-label={'第 ' + (i + 1) + ' 镜保留原声'}
                onChange={e => setAudio(j, script.scenes[i].id, e.target.checked)} />保留原声</label>}
              <button className="link" aria-label={'第 '+(i+1)+' 镜配音'} onClick={()=>{
                player.current?.pause();play(false);openVoice(script.scenes[i].id)
              }}>配音</button>
            </li>
          ))}
        </ol>
        <p>
          {ready
            ? '总时长 ' + total.toFixed(2) + ' 秒'
            : '已有 ' + clips.filter(Boolean).length + ' / ' + clips.length + ' 镜'}
        </p>
        {job && <DubbedPlayer key={job.id} player={player} job={job} scriptId={script.id} sceneId={script.scenes[index].id}
          dialogue={script.scenes[index].dialogue} dub={script.dubbing.shots[script.scenes[index].id]}
          keep={keepSound(job,script.scenes[index].id)} ratio={ratio} crop={settings.fit==='crop'} duration={specs[job.id]?.seconds}
          playing={playing} fail={e=>{play(false);setMessage(e)}}
          ended={()=>{if(playing && index+1<clips.length)select(index+1);else play(false)}}/>}
        <div className="project-actions">
          <button
            disabled={!ready}
            onClick={() => {
              select(0)
              play(true)
              if (index === 0 && player.current) {
                player.current.currentTime = 0
                void player.current.play().catch((e) => setMessage(String(e)))
              }
            }}
          >
            从头顺序播放
          </button>
          {job && next && (
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const seconds = Math.max(
                    0,
                    Math.min(player.current?.currentTime ?? 0, (specs[job.id]?.seconds ?? Infinity) - 0.05)
                  )
                  const pick = await captureCurrent(player.current, job.id, seconds)
                  await frame(job, next.videoPrompt, pick, {
                    scriptId: script.id,
                    sceneId: next.id,
                    label: script.title + ' · 第 ' + (index + 2) + ' 镜',
                  }, next.seconds)
                  close()
                })
              }
            >
              取当前帧作为下一镜首帧
            </button>
          )}
        </div>
        <div className="project-actions">
          {[false, true].map((combine) => (
            <button
              key={String(combine)}
              disabled={busy || (combine && !complete)}
              onClick={() =>
                void act(async () => {
                  setMessage(
                    (!combine && !complete ? '已导出已有素材、台词和缺片清单至 ' : '已导出至 ') +
                      (await invoke<string>('deliver_film', { scriptId: script.id, combine }))
                  )
                })
              }
            >
              {combine ? '合成 MP4' : '导出分镜文件与台词'}
            </button>
          ))}
        </div>
        {busy && <p role="status">正在处理媒体…</p>}
        {message && <p role="status">{message}</p>}
      </div>
    </Modal>
  )
}
