import { useEffect, useState, type RefObject } from 'react'
import type { JobView, ShotDubbing } from '../shared'
import { convertFileSrc, invoke } from './ipc'
import { voiceUrl, type VoicePreview } from './SceneDubbing'

interface Props {
  player: RefObject<HTMLVideoElement | null>
  job: JobView
  scriptId: string
  sceneId: string
  dialogue: string
  dub?: ShotDubbing
  keep: boolean
  ratio?: number
  crop: boolean
  playing: boolean
  duration?: number
  ended: () => void
  fail: (error: string) => void
}

export function DubbedPlayer({
  player,
  job,
  scriptId,
  sceneId,
  dialogue,
  dub,
  keep,
  ratio,
  crop,
  playing,
  duration,
  ended,
  fail,
}: Props) {
  const wanted = !!dub && dub.source !== 'original' && dub.voiceVolume > 0
  const signature = wanted
    ? JSON.stringify([
        scriptId,
        sceneId,
        job.id,
        keep,
        dub.originalVolume,
        dub.voiceVolume,
        dub.source,
        dialogue,
        dub.imported?.file,
        Object.entries(dub.takes).map(([id, t]) => [id, t.audio.file]),
      ])
    : ''
  const [result, record] = useState<{ signature: string; preview?: VoicePreview; error?: string }>()
  useEffect(() => {
    let active = true
    if (signature)
      invoke<VoicePreview>('preview_scene_mix', { scriptId, sceneId, jobId: job.id })
        .then((preview) => {
          if (active) record({ signature, preview })
        })
        .catch((e) => {
          if (active) record({ signature, error: String(e) })
        })
    return () => {
      active = false
    }
  }, [signature, scriptId, sceneId, job.id])
  const prepared = result?.signature === signature ? result : undefined
  const mixed = wanted ? prepared?.preview : undefined
  const volume = mixed ? 1 : (dub?.originalVolume ?? 100) / 100
  const muted = !mixed && (!keep || volume === 0)
  useEffect(() => {
    if (player.current) player.current.volume = volume
  }, [volume, mixed, job.id, player])
  if (wanted && !prepared) return <p role="status">正在准备本镜混音…</p>
  if (wanted && !mixed) return <p role="alert">{prepared?.error || '配音尚未就绪。'}</p>
  return (
    <>
      <video
        className="film-player"
        ref={player}
        playsInline
        controls
        muted={muted}
        preload="auto"
        style={{
          width: ratio ? `min(100%, ${42 * ratio}vh)` : undefined,
          aspectRatio: ratio || undefined,
          objectFit: crop ? 'cover' : 'contain',
        }}
        src={mixed ? voiceUrl(mixed) : (job.mediaUrl ?? convertFileSrc(job.mediaPath!))}
        onLoadedMetadata={(e) => {
          e.currentTarget.volume = volume
        }}
        onLoadedData={() => {
          if (playing) void player.current?.play().catch((e) => fail(String(e)))
        }}
        onVolumeChange={(e) => {
          if (muted && !e.currentTarget.muted) e.currentTarget.muted = true
        }}
        onEnded={ended}
      />
      {mixed && duration && mixed.seconds > duration + 0.05 && (
        <small>配音长于本镜 {(mixed.seconds - duration).toFixed(2)} 秒，成片在镜尾截断。</small>
      )}
    </>
  )
}
