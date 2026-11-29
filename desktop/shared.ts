import type { PromptAgentBridge } from './agent/types'
import rawTemplates from '../src/RhTemplates.json'
import generationPresets from '../src/GenerationPresets.json'

export type Kind = 'image' | 'video' | 'audio'
export type MediaKind = 'image' | 'video'
export type Value = string | number | boolean
export type Protocol =
  | 'comfy-image'
  | 'rh-image'
  | 'rh-video'
  | 'openai-image'
  | 'openai-video'
  | 'wan-image'
  | 'wan-video'
  | 'wan-i2v-video'
  | 'wan-frames-video'
  | 'ark-video'
  | 'relay-image'
  | 'relay-video'
export interface Slot {
  Kind: Kind
  Label: string
  Min: number
  Max: number
}
export interface Field {
  Key: string
  Label: string
  Type: string
  Default: Value
  Min?: number
  Max?: number
  Step?: number
  Options?: { Value: string; Label: string; Factor: number }[]
}
export interface Template {
  Key: string
  Name: string
  Video: boolean
  Hint: string
  PerSecond: boolean
  Rate: number
  FastRate: number
  AnyReference: boolean
  Text: { Required: boolean; Hint: string } | null
  Fields: Field[]
  Slots: Slot[]
}
export const templates = rawTemplates as Template[]
export const gifParameters = generationPresets['openai-image'].gifParameters
export const siteBase = 'https://queueapi.vylai.com/openapi'
export const workbench = 'https://rh.vylai.com/workbench'
export const isSite = (p: Protocol) => p === 'rh-image' || p === 'rh-video'
export const isCustom = (p: Protocol) =>
  p === 'relay-image' || p === 'relay-video'
export const mediaKind = (p: Protocol): MediaKind =>
  p.endsWith('-video') ? 'video' : 'image'
export const siteTemplate = (key: string) =>
  templates.find((t) => t.Key === key)
export const defaultTemplate = (kind: MediaKind) =>
  templates.find((t) => t.Video === (kind === 'video'))!
export interface Preset {
  modes?: string[]
  resolutions?: string[]
  maxImages?: number
  title: string
  base: string
  model: string
  sizes: string[]
  seconds: number[]
}
const landscape = ['16:9', '9:16', '1:1']
export const presets: Record<Protocol, Preset> = {
  'rh-image': {
    title: '官网图片模板',
    base: siteBase,
    model: defaultTemplate('image').Key,
    sizes: landscape,
    seconds: [],
  },
  'rh-video': {
    title: '官网视频模板',
    base: siteBase,
    model: defaultTemplate('video').Key,
    sizes: landscape,
    seconds: [5, 10, 15],
  },
  ...generationPresets,
}
export interface Controls {
  sizes: string[]
  seconds: number[]
  resolutions: string[]
  ratios: string[]
  customSize: boolean
}
export interface Workflow {
  submit: string
  body: string
  encoding: 'json' | 'multipart'
}
export const modeLabels: Record<string, string> = {
  t2i: '文生图',
  i2i: '图生图',
  t2v: '文生视频',
  first_frame: '图生视频 · 首帧',
  first_last: '首尾帧视频',
  reference: '多素材参考视频',
  process: '视频处理',
}
export function officialModes(t: Template): string[] {
  if (!t.Video)
    return t.Slots.length
      ? t.Slots.some((s) => s.Min > 0)
        ? ['i2i']
        : ['t2i', 'i2i']
      : ['t2i']
  if (!t.Text) return ['process']
  return (
    t.Fields.find((f) => f.Key === 'mode')?.Options?.map((o) => o.Value) ?? [
      'reference',
    ]
  )
}
export function relaySlots(mode: string, max: number, body?: string, limits?: {videos: number; audios: number}): Slot[] {
  if (mode === 't2i' || mode === 't2v') return []
  if (mode === 'first_frame' || mode === 'first_last') {
    const n = mode === 'first_last' ? 2 : 1
    return [
      {
        Kind: 'image',
        Label: n === 2 ? '首帧与尾帧' : '首帧图片',
        Min: n,
        Max: n,
      },
    ]
  }
  if (mode === 'i2i')
    return [
      {
        Kind: 'image',
        Label: '参考图片',
        Min: 1,
        Max: body && !body.includes('{{images') ? 1 : max,
      },
    ]
  const possible: Slot[] = [
    { Kind: 'image', Label: '参考图片', Min: 0, Max: max },
    { Kind: 'video', Label: '参考视频', Min: 0, Max: limits?.videos ?? 3 },
    { Kind: 'audio', Label: '参考音频', Min: 0, Max: limits?.audios ?? 3 },
  ]
  return possible.filter((s) => !body || body.includes('{{' + s.Kind + 's'))
}
export function defaultWorkflow(mode: string): Workflow {
  const image = mode === 'i2i'
  return {
    submit: image ? 'images/edits' : 'video/generations',
    encoding: 'json',
    body: JSON.stringify(
      {
        model: '{{model}}',
        prompt: '{{prompt}}',
        size: '{{size}}',
        ...(image ? {} : { duration: '{{seconds}}' }),
        ...(image
          ? { images: '{{images}}' }
          : mode === 'first_frame'
            ? { first_frame: '{{first_frame}}' }
            : mode === 'first_last'
              ? { first_frame: '{{first_frame}}', last_frame: '{{last_frame}}' }
              : {
                  images: '{{images}}',
                  videos: '{{videos}}',
                  audios: '{{audios}}',
                }),
      },
      null,
      2,
    ),
  }
}
export const emptyControls = (): Controls => ({
  sizes: [],
  seconds: [],
  ratios: [],
  resolutions: [],
  customSize: false,
})
export interface Parameter {
  key: string
  label: string
  type: 'text' | 'number' | 'select' | 'boolean'
  default: Value
  choices?: string[]
  min?: number
  max?: number
}
export interface RelayMap {
  parameters?: Parameter[]
  encoding?: 'json' | 'multipart'
  workflows?: Record<string, Workflow>
  auth:
    | 'bearer'
    | 'x-api-key'
    | 'x-auth-token'
    | 'api-key'
    | 'x-goog-api-key'
    | 'token'
    | 'none'
  submit: string
  poll: string
  body: string
  id: string
  state: string
  url: string
  base64: string
  error: string
  success: string
  failure: string
  waiting: string
  sizes: string[]
  seconds: number[]
}
export function defaultRelay(kind: MediaKind): RelayMap {
  const video = kind === 'video'
  return {
    auth: 'bearer',
    submit: video ? 'video/generations' : 'images/generations',
    poll: video ? 'tasks/{id}' : '',
    body: JSON.stringify(
      video
        ? {
            model: '{{model}}',
            prompt: '{{prompt}}',
            size: '{{size}}',
            duration: '{{seconds}}',
          }
        : { model: '{{model}}', prompt: '{{prompt}}', size: '{{size}}' },
      null,
      2,
    ),
    id: 'data.id',
    state: 'data.status',
    url: video ? 'data.url' : 'data.0.url',
    base64: video ? '' : 'data.0.b64_json',
    error: 'error.message',
    success: 'completed,succeeded,success',
    failure: 'failed,canceled,cancelled,expired',
    waiting: 'queued,pending,processing,running,in_progress',
    sizes: [...generationPresets[video ? 'relay-video' : 'relay-image'].sizes],
    seconds: video ? [5, 10, 15] : [],
  }
}
export interface Asset {
  Kind: Kind
  Name: string
  Path: string
}
export interface Picked {
  role?: string
  kind: Kind
  name: string
  token: string
}
export interface SiteOptions {
  Config: Record<string, Value>
  Priority: number
  Assets: Asset[]
}
export const serviceGroupNames = {
  direct: '厂商直连',
  relay: '中转站与自定义接口',
  'self-hosted': '本地与自托管',
} as const
export type ServiceGroup = keyof typeof serviceGroupNames
export const serviceGroupIds = Object.keys(serviceGroupNames) as ServiceGroup[]

export function suggestedServiceGroup(protocol: Protocol | 'chat-completions', base: string): ServiceGroup {
  if (protocol === 'comfy-image') return 'self-hosted'
  let host: string
  try { host = new URL(base).hostname.replace(/\.$/, '') } catch {
    return protocol.startsWith('wan-') || protocol === 'ark-video' ? 'direct' : 'relay'
  }
  if (host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)) return 'self-hosted'
  if (host === 'api.openai.com' || (protocol === 'chat-completions' && host === 'api.deepseek.com') || host.endsWith('.openai.azure.com') ||
    /^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/.test(host) || host.endsWith('.maas.aliyuncs.com') ||
    /^ark\.[a-z0-9-]+\.volces\.com$/.test(host)) return 'direct'
  return 'relay'
}

export interface Profile {
  Id: string
  ServiceId?: string
  Name: string
  ServiceGroup?: ServiceGroup | 'auto'
  ProtocolId: Protocol
  BaseUrl: string
  Model: string
  Models?: string[]
  Relay?: RelayMap
  Controls?: Controls
  Keys?: Record<string, string>
  Secrets?: Record<string, string>
}
export type ProfileView = Omit<Profile, 'Keys' | 'Secrets'> & {
  hasKey: boolean
  ModelSizePresets?: Record<string, string[]>
}
export function profileSizes(p: ProfileView, model: string, declared?: string[]) {
  if (declared?.length) return declared
  return p.ModelSizePresets?.[model] ?? p.Relay?.sizes ??
    (p.Controls?.sizes.length ? p.Controls.sizes : presets[p.ProtocolId].sizes)
}
export function displaySize(size: string, protocol: Protocol) {
  if (size === 'adaptive') return '跟随首帧'
  if (size === 'auto') return '自动'
  const pixels = size.replace(/(\d+)x(\d+)/, '$1 × $2')
  if (protocol === 'relay-image' || protocol === 'openai-image') {
    const option = generationPresets['openai-image'].highResolutionSizes.find(o => o.size === size)
    if (option) return option.label + ' · ' + pixels
  }
  return pixels
}
export const profileModels = (p: ProfileView) => [p.Model, ...(p.Models ?? [])]
export function serviceRoutes(profiles: ProfileView[]) {
  const services = new Map<string, ProfileView[]>()
  for (const p of profiles) {
    const id = p.ServiceId ?? p.Id
    const routes = services.get(id)
    if (routes) routes.push(p)
    else services.set(id, [p])
  }
  return services
}
function groupServices<T>(profiles: T[], groupFor: (profile: T) => ServiceGroup) {
  const groups: Record<ServiceGroup, T[]> = { direct: [], relay: [], 'self-hosted': [] }
  for (const profile of profiles) groups[groupFor(profile)].push(profile)
  return serviceGroupIds.filter(id => groups[id].length).map(id => ({ id, name: serviceGroupNames[id], profiles: groups[id] }))
}
export function groupProfiles(profiles: ProfileView[]) {
  return groupServices(profiles, p => !p.ServiceGroup || p.ServiceGroup === 'auto' ? suggestedServiceGroup(p.ProtocolId, p.BaseUrl) : p.ServiceGroup)
}
export interface EditProfile {
  addTo?: string
  serviceGroup?: ServiceGroup | 'auto'
  models?: string[]
  sessionOnly?: boolean
  controls?: Controls
  id?: string
  name: string
  protocol: Protocol
  base: string
  model: string
  key: string
  relay?: RelayMap
}
export interface ModelLookup {
  source: 'writer' | 'connection' | 'comfy'
  base: string
  key: string
  id?: string
  auth?: RelayMap['auth']
}
export interface ModelCatalog {
  base: string
  models: string[]
}
export interface Job {
  Id: string
  ProfileId: string
  ProfileName: string
  ProtocolId: Protocol
  BaseUrl: string
  Model: string
  Prompt: string
  Size: string
  Seconds: number
  Reference?: string | null
  SiteOptions?: SiteOptions | null
  Relay?: RelayMap
  Status: string
  Detail: string
  RemoteId?: string | null
  ResultUrl?: string | null
  FileName?: string | null
  CreatedUtc: string
}
export interface JobView {
  filmIntent?: { ratio: [number, number] | null; keepAudio: boolean }
  gif?: GifInfo | null
  candidateIds?: string[]
  sourceJob?: string
  shot?: ShotLink | null
  cloud?: { status: 'pending' | 'uploading' | 'saved' | 'failed'; uri: string; endpoint: string; detail: string } | null
  mediaUrl?: string
  settings?: Record<string, Value>
  legacyFrame?: boolean
  id: string
  profileId: string
  profileName: string
  protocol: Protocol
  base: string
  model: string
  prompt: string
  size: string
  seconds: number
  kind: MediaKind
  status: string
  detail: string
  remoteId: string
  retryAt?: number | null
  progressAt?: number | null
  stoppedDuring?: string | null
  hasResultUrl?: boolean
  created: number
  file: boolean
  mediaPath?: string
  site?: { config: Record<string, Value>; priority: number }
}
export interface Start {
  count?: number; repeat?: number; mask?: Picked; sourceJob?: string
  shot?: ShotLink
  profileId: string
  model?: string
  kind: MediaKind
  template: string
  prompt: string
  size: string
  seconds: number
  config: Record<string, Value>
  priority: number
  assets: Picked[]
}
export interface State {
  scriptRuns: ScriptRun[]
  modelFeatures?:Record<string,{sizes:string[];maxImages?:number|null;firstLast?:boolean|null;mask?:boolean|null;multi?:number|null}>
  comparisons: Comparison[]
  profiles: ProfileView[]
  official: ProfileView
  jobs: JobView[]
  keyStorage: string
}
export interface Reuse {
  mask?: Picked
  job: JobView
  assets: Picked[]
}
export interface StorageTarget {
  provider: 'aliyun' | 'tencent' | 'volcengine' | 'aws' | 's3'
  customDomain: string
  endpoint: string
  bucket: string
  region: string
  prefix: string
  accessKey: string
  virtualHost: boolean
  automatic: boolean
}
export interface WriterService {
  id: string
  name: string
  base: string
  model: string
  models: string[]
  serviceGroup: ServiceGroup | 'auto'
  hasKey: boolean
}
export function writerName(writer: Pick<WriterService, 'name' | 'base'>) {
  if (writer.name) return writer.name
  try {
    const url = new URL(writer.base)
    return url.hostname === 'api.deepseek.com' ? 'DeepSeek' : url.host
  } catch { return writer.base || '剧本服务' }
}
export function groupWriters(writers: WriterService[]) {
  const ordered = [...writers].sort((a, b) => writerName(a).localeCompare(writerName(b), 'zh-CN') || a.id.localeCompare(b.id))
  return groupServices(ordered, w => w.serviceGroup === 'auto' ? suggestedServiceGroup('chat-completions', w.base) : w.serviceGroup)
}
export interface Integrations {
  developerMode: boolean
  performance: PerformanceMode
  writer: WriterService
  writers: WriterService[]
  storage: StorageTarget
  hasStorageKey: boolean
}
export interface Scene {
  seconds?: number
  id: string
  heading: string
  action: string
  dialogue: string
  imagePrompt: string
  videoPrompt: string
}
export interface Screenplay {
  title: string
  scenes: Scene[]
}
export interface ScriptRun {
  phase?: 'board' | 'review'
  id: string
  created: number
  brief: string
  count: number
  model: string
  service: string
  status: 'writing' | 'done' | 'failed' | 'interrupted'
  title: string
  error: string
}
export interface Script extends Screenplay {
  episode?: {seconds:number; outline: EpisodeOutline; reviewed:boolean; notes:EpisodeNote[]}
  dubbing: { voices: Record<string,string>; shots: Record<string,ShotDubbing> }
  film: FilmSettings
  finals: Record<string, Partial<Record<MediaKind, string>>>
  id: string
  created: number
  brief: string
  model: string
}
export type VoiceSource = 'original' | 'imported' | 'lines'
export interface EpisodeOutline {
  title: string
  synopsis: string
  cast: { name: string; detail: string }[]
  beats: { turn: string; seconds: number }[]
  continuity: string[]
}
export interface EpisodeDraft {
  id: string; created: number; revision: number; brief: string; seconds: number; outline: EpisodeOutline; hasBoard: boolean
}
export interface EpisodeNote { sceneId: string; message: string }
export interface EpisodeProposal {
  scriptId: string; revision: string; summary: string; notes: EpisodeNote[]
  changes: { before: Scene; after: Scene; reason: string }[]
}
export interface VoiceFile { file: string; name: string; frames: number }
export interface VoiceTake { audio: VoiceFile; role: string; voice: string; model: string }
export interface ShotDubbing {
  source: VoiceSource
  originalVolume: number
  voiceVolume: number
  imported: VoiceFile | null
  roles: Record<string,string>
  takes: Record<string,VoiceTake>
}
export interface FilmSettings {
  ratio: string
  fit: 'pad' | 'crop'
  audio: Record<string, boolean>
}
export interface ShotLink { scriptId: string; sceneId: string; label: string }
export interface ModelDraft {
  count?: number; mask?: Picked; sourceJob?: string
  config: Record<string, Value>
  priority: number
  size: string
  seconds: number
  manualSize?: boolean
  intent?: string
  byMode: Record<string, Picked[]>
}
export interface Composer {
  generationOptimization?: OptimizationMode
  appliedOptimization?: OptimizedPrompt
  suggestion?: PromptSuggestion
  promptBeforeOptimization?: string
  scriptPrompt?: string
  scriptSeconds?: number
  service: string
  models: Record<string, string>
  templates: Record<string, string>
  prompt: string
  variants: Record<string, ModelDraft>
  compare: string
}
export type OptimizationMode = 'polish' | 'enrich'
export type PromptReferences = 'none' | 'reference' | 'first_frame' | 'last_frame' | 'first_last'
export interface PromptOptimization { prompt: string; kind: MediaKind; mode: OptimizationMode; references: PromptReferences }
export interface PromptResult { text: string; model: string }
export interface OptimizedPrompt extends PromptResult { source?: 'conversation' | 'template'; templateName?: string; mode: OptimizationMode; references?: PromptReferences }
export interface PromptSuggestion extends OptimizedPrompt { original: string; edited?: boolean }
export interface ShotDraft { shot: ShotLink; kind: MediaKind; editor: Composer; updated: number }
export type FreeDraft = Omit<ShotDraft, 'shot'>
export interface Comparison { id: string; jobIds: [string, string]; selected: string | null }
export type PerformanceMode = 'auto' | 'eco' | 'performance'
export interface GifInfo { width: number; height: number; frames: number; durationMs: number; frameMs: number | null; repeats: number | null }
export interface ExportSize { width: number; height: number; fit: 'crop' | 'contain'; format?: 'gif' | 'png' }
export function plannedDuration(options: number[], seconds?: number) {
  if (!seconds || !options.length) return options[0] ?? 0
  return options.reduce((best, value) => {
    const distance = Math.abs(value - seconds)
    const prior = Math.abs(best - seconds)
    return distance < prior || (distance === prior && value > best) ? value : best
  })
}
export function profileDurations(profile: ProfileView | undefined, protocol: Protocol): number[] {
  return profile?.Relay?.seconds ?? (profile?.Controls?.seconds?.length ? profile.Controls.seconds : presets[protocol].seconds)
}
export function defaultConfig(t: Template, seconds?: number): Record<string, Value> {
  const values: Record<string, Value> = Object.fromEntries(t.Fields.map((f) => [f.Key, f.Default]))
  const duration = t.Fields.find((f) => f.Key === 'duration')
  if (!seconds || !duration) return values
  if (duration.Type === 'number' && duration.Min != null && duration.Max != null) {
    const step = duration.Step || 1
    const rounded = duration.Min + Math.round((seconds - duration.Min) / step) * step
    values.duration = Math.max(duration.Min, Math.min(duration.Max, rounded))
  } else if (duration.Options?.length) {
    const choices = duration.Options.map((o) => Number(o.Value)).filter((n) => Number.isFinite(n) && n > 0)
    const preferred = plannedDuration(choices, seconds)
    const option = duration.Options.find((o) => Number(o.Value) === preferred)
    if (choices.length && option) values.duration = option.Value
  }
  return values
}
export function slots(t: Template, config: Record<string, Value>): Slot[] {
  if (config.mode === 't2v') return []
  if (config.mode === 'first_frame' || config.mode === 'first_last') {
    const n = config.mode === 'first_last' ? 2 : 1
    return [
      {
        Kind: 'image',
        Label: n === 1 ? '首帧图片' : '首帧与尾帧（按顺序）',
        Min: n,
        Max: n,
      },
    ]
  }
  return t.Slots
}
export const statusLabels: Record<string, string> = {
  reviewed: '已人工核对', cancelled: '远端已取消', missing: '本地记录缺失', queued: '待发送', withdrawn: '已撤回', archived: '已导入历史',
  preparing: '准备素材',
  submitting: '提交中',
  waiting: '生成中',
  downloading: '保存中',
  done: '已完成',
  paused: '待恢复',
  uncertain: '提交待核实',
  failed: '失败',
}
export type JobStatusGroup = 'active' | 'attention' | 'done'

export function jobStatusGroup(status: string): JobStatusGroup {
  if (['done', 'withdrawn', 'archived', 'reviewed', 'cancelled'].includes(status)) return 'done'
  if (['queued', 'preparing', 'submitting', 'waiting', 'downloading'].includes(status)) return 'active'
  return 'attention'
}

export interface Bridge extends PromptAgentBridge {
  setDeveloperMode: (enabled: boolean) => Promise<void>
  requestHistory: () => Promise<import('./developer/model').RequestSummary[]>
  requestExample: (id: number) => Promise<import('./developer/model').RequestExample | null>
  clearRequestHistory: () => Promise<void>
  copyRequestExample: (id: number, code: string) => Promise<void>
  optimizePrompt(input: PromptOptimization): Promise<PromptResult>
  createScript(story: Screenplay): Promise<Script>
  shotDrafts(): Promise<ShotDraft[]>
  freeDrafts(): Promise<FreeDraft[]>
  saveFreeDraft(draft: FreeDraft, picks: Picked[]): Promise<void>
  saveShotDraft(draft: ShotDraft, picks: Picked[]): Promise<void>
  startComparison(inputs: [Start, Start]): Promise<Comparison>
  selectComparison(id: string, jobId: string): Promise<void>
  exportSized(id: string, size: ExportSize, choose: boolean): Promise<{ path: string | null; engine: string; fallback: string }>
  thumbnail(id: string): Promise<string>
  savePerformance(mode: PerformanceMode): Promise<void>
  setFinal(scriptId: string, sceneId: string, kind: MediaKind, jobId: string | null): Promise<Script>
  settings(): Promise<Integrations>
  runtimeInfo(): Promise<{ tray: boolean; logFile: string }>
  openLogFolder(): Promise<void>
  requestQuit(): Promise<void>
  finishWindowClose(saved: boolean): Promise<void>
  saveWriter(input: { base: string; model: string; key: string; id?: string; name?: string; models?: string[]; serviceGroup?: WriterService['serviceGroup']; activate?: boolean }): Promise<void>
  selectWriter(id: string, model: string): Promise<void>
  removeWriter(id: string): Promise<void>
  saveStorage(target: StorageTarget, secret: string): Promise<void>
  uploadImage(id: string): Promise<void>
  copyImage(id: string, link: boolean): Promise<void>
  scripts(): Promise<Script[]>
  generateScript(brief: string, count: number): Promise<Script>
  startScriptRun(brief: string, count: number, target: Pick<WriterService, 'id' | 'base' | 'model'>): Promise<ScriptRun>
  editScript(id: string, story: Screenplay): Promise<Script>
  exportFile(
    id: string,
    resize: { width: number; height: number; fit: 'crop' | 'contain' } | null,
    chooseLocation: boolean,
  ): Promise<string | null>
  link(kind: Kind, url: string): Promise<Picked>
  preview(item: Picked): Promise<string | null>
  state(): Promise<State>
  changedJobs(ids: string[]): Promise<JobView[]>
  save(input: EditProfile): Promise<string>
  remove(id: string): Promise<void>
  models(input: EditProfile): Promise<string[]>
  discoverModels(input: ModelLookup): Promise<ModelCatalog>
  pick(kind: Kind | 'dubbing', multiple: boolean): Promise<Picked[]>
  drop(kind: Kind, paths: string[]): Promise<Picked[]>
  frame(id: string): Promise<Picked>
  start(input: Start): Promise<string>
  resume(id: string): Promise<void>
  copyTaskInfo(id: string): Promise<void>
  reuse(id: string): Promise<Reuse>
  open(id: string): Promise<void>
  folder(): Promise<void>
  web(prompt: string): Promise<void>
  changed(cb: (id?: string) => void): () => void
}
declare global {
  interface Window {
    studio: Bridge
  }
}
