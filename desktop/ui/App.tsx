import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { convertFileSrc } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { reportScriptError } from './ipc'
import './bridge'
import './studio.css'
import './workspace.css'
import orbit from '../../src/orbit.png'
import {
  defaultConfig,
  plannedDuration,
  profileDurations,
  gifParameters,
  modeLabels,
  officialModes,
  relaySlots,
  defaultTemplate,
  groupProfiles,
  jobStatusGroup,
  isSite,
  mediaKind,
  profileModels,
  profileSizes,
  displaySize,
  serviceRoutes,
  presets,
  siteBase,
  siteTemplate,
  slots,
  statusLabels,
  templates,
  type JobView,
  type ScriptRun,
  type ShotLink,
  type Integrations,
  type Kind,
  type MediaKind,
  type Picked,
  type ProfileView,
  type Slot,
  type Value,
  type Composer,
  type ModelDraft,
  type Start,
  type Comparison,
  type OptimizationMode,
  type PromptOptimization,
} from '../shared'
import { ExpandableText, Modal } from './Editor'
import { ImageExport } from './ImageExport'
import { OutputSpecs, type MediaMetadata } from './MediaDelivery'
import { gifTiming } from './gifInfo'
import { requestedAudio } from './outputSpecs'
import { ParameterField } from './ProtocolSettings'
import arkModels from '../../src/ArkVideoModels.json'
import { ConnectionEditor } from './ConnectionEditor'
import { draftSubmission } from './draftSubmission'
import { ModelFeatures, useFeatures } from './ModelFeatures'
import { MaskEditor } from './MaskEditor'
import { CandidateGallery } from './CandidateGallery'
import { ReferenceCards } from './ReferenceCards'
import { Assets, addAssets, frameOrder } from './Assets'
import { Settings, type SettingsSection } from './Settings'
import { StartupUpdateNotice, useAppUpdates } from './UpdateSettings'
import { RequestHistory } from './RequestHistory'
import { ScriptDesk } from './ScriptDesk'
import { CloudSave } from './CloudSave'
import { JobPreviewState, SubmittingPreview } from './JobPreviewState'
import { BackgroundTasks, jobAction } from './BackgroundTasks'
import { WorkLibrary, defaultLibraryView } from './WorkLibrary'
import { ComfyWorkflow } from './ComfyWorkflow'
import { ComfyControls } from './ComfyControls'
import { useStudioState } from './useStudioState'
import { useShotDrafts } from './useShotDrafts'
import { adoptPrompt, generationCandidate, optimizationModes, PromptOptimizer, promptReferences, usePromptRequests } from './PromptOptimizer'
import { comparisonOptions, comparisonSpecs, peerInput, ComparisonDialog } from './ImageComparison'
import { ServiceError, UsageHelp } from './UsageHelp'
import { taskGuidance } from './taskHelp'
const example = {
  image:
    '一条带有细密刻纹的钛金属带扭转成莫比乌斯环，悬在黑曜石台面上。左侧冰蓝、右侧紫罗兰色的轮廓光勾出曲面，低机位产品摄影。',
  video:
    '镜头从金属带的细纹缓慢拉远，绕着悬浮的莫比乌斯环移动。冰蓝色高光沿扭面滑向紫光，最后停在环身与倒影交叠的一刻。',
}
const icons = {
  create: 'M4 8V4h4m8 0h4v4m0 8v4h-4M8 20H4v-4m4-4h8m-4-4v8',
  library: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  script: 'M5 3h13v18H5zM8 7h7M8 11h7M8 15h4',
  settings: 'M3 6h8m4 0h6M3 12h2m4 0h12M3 18h11m4 0h3M11 3v6M7 9v6m9 0v6',
}
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="23"
      height="23"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
type Page = 'create' | 'script' | 'library' | 'settings'
const pageNames = {
  create: '创作台',
  library: '作品库',
  script: '剧本',
  settings: '设置',
}
const noJobs: JobView[] = []
const noScriptRuns: ScriptRun[] = []
function App() {
  const updates = useAppUpdates()
  const [notice, say] = useState('就绪'),
    [page, pageTo] = useState<Page>('create')
  const {state: data, refresh} = useStudioState(say)
  const jobs = data?.jobs ?? noJobs
  const [lastSubmitted, setLastSubmitted] = useState('')
  const [helpOpen, setHelpOpen] = useState(false)
  const [kind, setKind] = useState<MediaKind>('image')
  const workspace = useShotDrafts(say)
  const shot = workspace.bindings[kind]
  const promptRequests = usePromptRequests()
  const promptScope = [kind, shot?.scriptId, shot?.sceneId].join('/')
  const [generationReview, setGenerationReview] = useState<{ scope: string; input: PromptOptimization; error: string } | null>(null)
  const composer = workspace.get(kind, shot)
  const [submitIssue, setSubmitIssue] = useState<{ scope: string; message: string }>()
  const change = (edit: (old: Composer) => Composer) => {
    setSubmitIssue(undefined)
    workspace.change(kind, shot, edit)
  }
  const [previews, setPreviews] = useState<Record<MediaKind, string>>({ image: '', video: '' }),
    [chosen, choose] = useState('')
  const shown = previews[kind]
  const previewIntent = useRef({ image: 0, video: 0 })
  const canvas = useRef<HTMLDivElement>(null)
  function show(id: string, tab = kind) {
    previewIntent.current[tab]++
    setPreviews(previous => previous[tab] === id ? previous : { ...previous, [tab]: id })
  }
  const [editor, edit] = useState<{
      official: boolean
      profile?: ProfileView
      addRoutes?: ProfileView[]
      modelKind?: MediaKind
      jobKind?: MediaKind
    } | null>(null),
    [removing, remove] = useState<ProfileView | null>(null),
    [submission, setSubmission] = useState<{ kind: MediaKind; intent: number; prompt: string } | null>(null)
  const busy = !!submission
  const [metadata, setMetadata] = useState<MediaMetadata>()
  const [exporting, setExporting] = useState(false)
  const [unreadable, setUnreadable] = useState('')
  const [section, setSection] = useState<SettingsSection>('media')
  const [editActiveWriter, setEditActiveWriter] = useState(false), [switchingWriter, setSwitchingWriter] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [integrations, setIntegrations] = useState<Integrations>()
  const [openedScripts, setOpenedScripts] = useState(false)
  const [viewedScriptRun, viewScriptRun] = useState<ScriptRun | null>(null)
  const scriptRuns = data?.scriptRuns ?? noScriptRuns
  const currentScriptRun = viewedScriptRun && (scriptRuns.find(r => r.id === viewedScriptRun.id) ?? viewedScriptRun)
  const [libraryView, setLibraryView] = useState(defaultLibraryView)
  const [comparison, compare] = useState<Comparison | null>(null)
  const [scriptRevision, refreshScripts] = useState(0)
  const loadSettings = useCallback(async () => {
    try { setIntegrations(await window.studio.settings()) }
    catch (e) { say(msg(e)); throw e }
  }, [])
  useEffect(() => { void loadSettings().catch(() => {}) }, [loadSettings])
  async function selectWriter(id: string, model: string) {
    if (switchingWriter) return
    setSwitchingWriter(true)
    try {
      await window.studio.selectWriter(id, model)
      await loadSettings()
    } catch (e) { say(msg(e)) }
    finally { setSwitchingWriter(false) }
  }
  function settingsPage(next: SettingsSection) {
    setEditActiveWriter(next === 'writer')
    setSection(next)
    pageTo('settings')
  }
  function shotPrompt(destination: MediaKind, value: string, shot: ShotLink, seconds?:number) {
    if (!workspace.ready) { say('正在读取分镜草稿，请稍后再打开。'); return }
    workspace.open(destination, shot, value, seconds)
    setKind(destination)
    show('', destination)
    pageTo('create')
    say('已打开分镜草稿。')
  }
  const lock = useRef(false)
  const official = data?.official
  const externals = (data?.profiles ?? []).filter(
    (p) => !isSite(p.ProtocolId) || p.BaseUrl !== siteBase,
  )
  const profile = externals.find(
    (p) => p.Id === composer.service && mediaKind(p.ProtocolId) === kind,
  )
  const modelFor = (p: ProfileView, editor = composer) =>
    profileModels(p).includes(editor.models[p.Id]) ? editor.models[p.Id] : p.Model
  const selectedModel = profile && modelFor(profile)
  const mediaServices = serviceRoutes(externals.filter(p => mediaKind(p.ProtocolId) === kind))
  const currentRoutes = profile ? mediaServices.get(profile.ServiceId ?? profile.Id) ?? [] : []
  const staleService = !!data && composer.service !== '@site' && !profile
  const staleModel = !!profile && !isSite(profile.ProtocolId) && !!composer.models[profile.Id]
    && !profileModels(profile).includes(composer.models[profile.Id])
  const id = profile?.Id ?? '@site',
    proto = profile?.ProtocolId ?? (kind === 'image' ? 'rh-image' : 'rh-video'),
    native = isSite(proto)
  const completedModelResults = profile && jobs.filter(j => j.status === 'done' && j.profileId === profile.Id
    && j.model === selectedModel && j.base === profile.BaseUrl).length
  const featureRecord = useFeatures(!native ? profile?.Id : undefined, selectedModel, completedModelResults)
  const features = featureRecord.e?.declared ?? data?.modelFeatures?.[[id, profile?.BaseUrl, selectedModel].join('|')]
  const currentTemplate =
      siteTemplate(composer.templates[id] ?? '') ?? defaultTemplate(kind),
    preset = presets[proto],
    controls = profile?.Controls,
    sizes = profile ? profileSizes(profile, selectedModel!, features?.sizes) : preset.sizes,
    seconds = profileDurations(profile, proto),
    resolutions = controls?.resolutions?.length
      ? controls.resolutions
      : (preset.resolutions ?? []),
    modes = native
      ? [
          ...new Set(
            templates
              .filter((t) => t.Video === (kind === 'video'))
              .flatMap(officialModes),
          ),
        ]
      : [
          ...(preset.modes ?? []),
          ...Object.keys(profile?.Relay?.workflows ?? {}),
        ]
  const dk = JSON.stringify([
    id,
    kind,
    profile?.BaseUrl,
    native ? currentTemplate.Key : selectedModel,
  ])
  const draft: ModelDraft = composer.variants[dk] ?? {
    config: native
      ? defaultConfig(currentTemplate, composer.scriptSeconds)
      : {
          mode: modes[0],
          resolution: resolutions[0] ?? '',
          ratio: controls?.ratios?.[0] ?? '',
        },
    priority: 0,
    size: sizes[0],
    seconds: plannedDuration(seconds, composer.scriptSeconds),
    byMode: {},
  }
  const update = (patch: Partial<ModelDraft>) =>
    change(old => ({ ...old, variants: { ...old.variants, [dk]: { ...(old.variants[dk] ?? draft), ...patch } } }))
  function updateConfig(patch: Record<string, Value>) {
    change(old => {
      const current = old.variants[dk] ?? draft
      return { ...old, variants: { ...old.variants, [dk]: { ...current, config: { ...current.config, ...patch } } } }
    })
  }
  const mixedSite =
    native &&
    !currentTemplate.Video &&
    officialModes(currentTemplate).length > 1
  const mode = String(
    draft.config.mode ??
      (mixedSite ? (draft.intent ?? 't2i') : native ? 'default' : modes[0]),
  )
  const assets = draft.byMode[mode] ?? [],
    setAssets = (v: Picked[]) =>
      update({ byMode: { ...draft.byMode, [mode]: v }, ...(v[0]?.token!==assets[0]?.token?{mask:undefined,sourceJob:undefined}:{}) })
  const frameMode = mode === 'default' ? draft.intent : mode
  const firstFrame = kind === 'video' && (frameMode === 'first_frame' || frameMode === 'first_last') ? frameOrder(assets)[0] : undefined
  const previewFrame = firstFrame?.role === 'last_frame' ? undefined : firstFrame
  const [framePreview, setFramePreview] = useState<{ token: string; url: string }>()
  useEffect(() => {
    let active = true
    if (previewFrame) void window.studio.preview(previewFrame).then(path => {
      if (active && path) setFramePreview({ token: previewFrame.token, url: convertFileSrc(path) })
    }).catch(() => {})
    return () => { active = false }
  }, [previewFrame?.token])
  const frameUrl = previewFrame && framePreview?.token === previewFrame.token ? framePreview.url : ''
  const siteChoices = officialModes(currentTemplate)
  const arkName = (selectedModel ?? '').toLowerCase().replace(/[._]/g, '-') + '-'
  const knownArk = proto === 'ark-video' ? arkModels.find(m => arkName.includes(m.match + '-')) : undefined
  const ark = knownArk ?? (proto === 'ark-video' ? arkModels.find(m => m.id === draft.config.ark_family) : undefined)
  const intent = native
    ? siteChoices.includes(mode)
      ? mode
      : (draft.intent ??
        (siteChoices.includes('i2i') && assets.length ? 'i2i' : siteChoices[0]))
    : mode
  const fileSlots = native
    ? (mixedSite && intent === 't2i'
        ? []
        : slots(currentTemplate, draft.config)
      ).map((s) =>
        intent === 'i2i' && s.Kind === 'image'
          ? { ...s, Min: Math.max(1, s.Min) }
          : s,
      )
    : relaySlots(
        mode,
        ark ? Math.min(ark.images, features?.maxImages ?? ark.images) : features?.maxImages ?? preset.maxImages ?? 1,
        profile?.Relay?.workflows?.[mode]?.body,
        ark,
      )
  const mappedBody =
    profile?.Relay?.workflows?.[mode]?.body ?? profile?.Relay?.body
  const uses = (...keys: string[]) =>
    !mappedBody || keys.some((k) => mappedBody.includes('{{' + k + '}}'))
  const [graphKey,setGraphKey]=useState('')
  const customGraph=proto==='comfy-image'&&graphKey===dk
  const showSize = !customGraph && (uses('size','width','height') || (!controls?.ratios?.length && uses('ratio')))
  const paired = mode === 'first_last'
  const fixedRatio =
    !native &&
    (proto === 'wan-i2v-video' ||
      proto === 'wan-frames-video' ||
      (proto === 'ark-video' && ['first_frame', 'first_last'].includes(mode)))
  function switchMode(next: string) {
    if (!native) {
      updateConfig({ mode: next })
      return
    }
    const t = siteChoices.includes(next)
      ? currentTemplate
      : templates.find(
          (t) =>
            t.Video === (kind === 'video') && officialModes(t).includes(next),
        )!
    const key = JSON.stringify([id, kind, profile?.BaseUrl, t.Key])
    const previous = composer.variants[key] ?? {
      config: defaultConfig(t, composer.scriptSeconds),
      priority: 0,
      size: sizes[0],
      seconds: plannedDuration(seconds, composer.scriptSeconds),
      byMode: {},
    }
    const cfg = { ...previous.config }
    if ('mode' in cfg) cfg.mode = next
    change(old => ({ ...old, templates: { ...old.templates, [id]: t.Key },
      variants: { ...old.variants, [key]: { ...previous, config: cfg, intent: next } } }))
    if (!foregroundActive && !pendingPreview) show('')
  }
  const prompt = composer.prompt,
    text = (s: string) => change(old => ({ ...old, prompt: s })),
    hasPrompt = !native || !!currentTemplate.Text
  const pendingPreview = submission?.kind === kind && submission.intent === previewIntent.current[kind] ? submission : null
  const needsKey = native && !(profile ?? official)?.hasKey,
    job = !pendingPreview && shown ? jobs.find((j) => j.id === shown) : undefined,
    recent = lastSubmitted ? jobs.find((j) => j.id === lastSubmitted) : undefined
  const foregroundActive = !!job && jobStatusGroup(job.status) === 'active'
  function continueCreating() {
    show('')
    if (foregroundActive || pendingPreview || comparison) say('任务已转入后台，可继续创作。')
    const focusComposer = () => (document.getElementById('prompt') ?? document.querySelector<HTMLElement>('.settings select'))?.focus()
    if (document.querySelector('dialog[open]')) requestAnimationFrame(focusComposer)
    else focusComposer()
  }
  const checkProviderKey = profile && !native && !profile.hasKey && proto !== 'comfy-image'
    && profile.Relay?.auth !== 'none' && profile.BaseUrl.startsWith('https://')
  const recentIssue = recent && ['failed', 'uncertain', 'paused'].includes(recent.status) ? taskGuidance(recent, Date.now()) : undefined
  const comparisons = data?.comparisons ?? []
  const pictureOptions = kind === 'image' ? comparisonOptions(externals, official, id,
    native ? currentTemplate.Key : selectedModel!, intent, assets, draft, data?.modelFeatures) : []
  const peer = pictureOptions.find(option => option.key === composer.compare)
  const count=kind==='image'&&!peer?draft.count??1:1
  const nativeMulti=count>1 && ['openai-image','wan-image'].includes(proto) && (features?.multi??1)>=count
  const mask=mode==='i2i'?draft.mask:undefined
  const gif = proto === 'openai-image' && draft.config.output_format === 'gif'
  const gifFrames = Number(draft.config.frame_count ?? gifParameters[0].default)
  const gifDelay = Number(draft.config.frame_duration_ms ?? gifParameters[1].default)
  const invalidGifField = gif && gifParameters.find(field => {
    const value = draft.config[field.key] ?? field.default
    return typeof value !== 'number' || !Number.isInteger(value) || value < field.min || value > field.max
  })
  const mismatches=[
    proto === 'ark-video' && mode === 'reference' && assets.length > 0 && !ark?.audioOnly && assets.every(a => a.kind === 'audio')
      ? '此方舟模型需要同时添加图片或视频；使用 2.5 接入点时请选择对应模型版本。' : '',
    ark && mode === 'reference' && fileSlots.some(slot => assets.filter(a => a.kind === slot.Kind).length > slot.Max)
      ? '参考素材数量超过所选方舟模型的上限。' : '',
    features?.sizes.length&&!features.sizes.includes(draft.size)?'尺寸 '+draft.size+' 不适用于此模型。':'',
    features?.maxImages!=null&&assets.filter(a=>a.kind==='image').length>features.maxImages?'参考图超过此模型上限，请移除多余图片。':'',
    features?.firstLast===false&&mode==='first_last'?'此模型不支持首尾帧，请调整创作方式。':'',
    mask&&(!features?.mask||proto!=='openai-image'||peer)?'此遮罩仅适用于已声明支持的单模型图片编辑，请调整模型或移除遮罩。':'',
    gif && mask ? 'GIF 动图不支持遮罩，请先移除遮罩。' : '',
    invalidGifField ? `${invalidGifField.label}须为 ${invalidGifField.min}–${invalidGifField.max} 之间的整数。` : '',
  ].filter(Boolean)
  const mediaAction = count>1?'生成 '+count+' 张候选':peer ? '用两个模型生成' : kind === 'video' ? '生成视频' : '生成图片'
  const generationMode = hasPrompt ? composer.generationOptimization : undefined
  const references = promptReferences(kind, intent, assets)
  const review = generationReview?.scope === promptScope && page === 'create' && hasPrompt ? generationReview : null
  function requestOptimization(input: PromptOptimization) {
    void promptRequests.start(promptScope, input,
      suggestion => workspace.change(kind, shot, old => ({ ...old, suggestion }), true))
  }
  function optimizeCurrent(mode: OptimizationMode) {
    requestOptimization({ kind, prompt, mode, references })
  }
  function editOptimization(edit: (old: Composer) => Composer) {
    promptRequests.clear(promptScope)
    change(edit)
    const nextPrompt = workspace.get(kind, shot).prompt
    setGenerationReview(current => {
      if (current?.scope !== promptScope || (current.input.prompt === nextPrompt && !current.error)) return current
      return { ...current, input: { ...current.input, prompt: nextPrompt }, error: '' }
    })
  }
  const attempt = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e) {
      say(msg(e))
    }
  }
  function attach(slot: Slot, more: Picked[], role?: string) {
    setAssets(addAssets(assets, more, slot, paired, role))
  }
  const dropHandler = useRef<(paths: string[], x: number, y: number) => void>(
    () => {},
  )
  dropHandler.current = (paths, x, y) => {
    const hit = document.elementFromPoint(
      x / window.devicePixelRatio,
      y / window.devicePixelRatio,
    )
    const k = hit?.closest<HTMLElement>('[data-slot]')?.dataset.slot
    const role = hit?.closest<HTMLElement>('[data-role]')?.dataset.role
    const slot = fileSlots.find((s) => s.Kind === k)
    if (ark && k === 'video') {
      say('方舟参考视频请使用公网 HTTPS 链接。')
      return
    }
    if (slot)
      void attempt(async () =>
        attach(slot, await window.studio.drop(slot.Kind, paths), role),
      )
  }
  useEffect(() => {
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'drop')
        dropHandler.current(
          payload.paths,
          payload.position.x,
          payload.position.y,
        )
    })
    return () => {
      void off.then((f) => f())
    }
  }, [])
  async function generate(choice?: 'original' | 'suggestion') {
    if (lock.current || foregroundActive || !data) return
    if (choice && !review) return
    setSubmitIssue(undefined)
    const fail = (message: string) => {
      if (choice) setGenerationReview(current => current && current.input === review?.input ? { ...current, error: message } : current)
      else setSubmitIssue({ scope: promptScope, message })
    }
    if (choice && review && (review.input.prompt !== prompt || review.input.references !== references || review.input.mode !== generationMode)) {
      fail('当前草稿或参考素材已改变，请返回创作台重新生成。')
      return
    }
    const candidate = choice === 'suggestion' && review ? generationCandidate(workspace.get(kind, shot), review.input) : undefined
    if (choice === 'suggestion' && !candidate?.text.trim()) { fail('请先完成当前草稿的提示词优化。'); return }
    const generationPrompt = candidate?.text ?? prompt
    if (staleService || staleModel) { fail('草稿原先的服务或模型已移除，请重新选择。'); return }
    if (needsKey) {
      if (choice) { fail('请返回创作台配置生成服务的 Key。'); return }
      edit({ official: id === '@site', profile: profile ?? official })
      return
    }
    if (hasPrompt && !generationPrompt.trim()) {
      fail('请先写下希望生成的内容。')
      document.querySelector<HTMLTextAreaElement>('#prompt')?.focus()
      return
    }
    for (const slot of fileSlots) {
      const n = assets.filter((a) => a.kind === slot.Kind).length
      if (n < slot.Min || n > slot.Max) {
        fail(slot.Label + '需要 ' + slot.Min + '–' + slot.Max + ' 个素材。')
        return
      }
    }
    if (
      intent === 'reference' &&
      (!native || currentTemplate.AnyReference) &&
      !assets.length
    ) {
      fail('请添加参考素材。')
      return
    }
    if (kind === 'image' && composer.compare && !peer) { fail('第二个模型不适用当前输入，请重新选择。'); return }
    if (generationMode && !choice) {
      const input = { kind, prompt, mode: generationMode, references }
      say('')
      promptRequests.supersedeIfChanged(promptScope, input)
      setGenerationReview({ scope: promptScope, input, error: '' })
      if (!generationCandidate(composer, input) && integrations?.writer.hasKey) requestOptimization(input)
      return
    }
    lock.current = true
    const intentAtSubmit = ++previewIntent.current[kind]
    setSubmission({ kind, intent: intentAtSubmit, prompt: hasPrompt ? generationPrompt : currentTemplate.Name })
    requestAnimationFrame(() => {
      if (previewIntent.current[kind] === intentAtSubmit && canvas.current?.dataset.kind === kind) canvas.current.scrollIntoView({ block: 'nearest' })
    })
    try {
      const input: Start = {
        shot,
        profileId: id,
        model: native ? undefined : selectedModel,
        kind,
        template: currentTemplate.Key,
        prompt: hasPrompt ? generationPrompt : '',
        size: draft.size,
        seconds: draft.seconds,
        config: draft.config,
        priority: draft.priority,
        ...draftSubmission(draft,mode,paired ? frameOrder(assets) : assets,count,proto,features?.multi),
      }
      const group = peer ? await window.studio.startComparison([input, peerInput(input, peer)]) : undefined
      const next = group ? group.jobIds[0] : await window.studio.start(input)
      if (candidate) change(old => adoptPrompt(old, candidate))
      if (choice) setGenerationReview(null)
      setLastSubmitted(next)
      if (previewIntent.current[kind] === intentAtSubmit && canvas.current?.dataset.kind === kind) say(group ? '已提交两份图片候选。' : '已提交' + (kind === 'image' ? '图片' : '视频') + '任务。')
      await refresh(group ? undefined : [next]).catch(e => say('任务已保存，读取进度时出错。' + msg(e)))
      if (previewIntent.current[kind] === intentAtSubmit) {
        setUnreadable('')
        show(next, kind)
        if (canvas.current?.dataset.kind === kind) {
          canvas.current.scrollIntoView({ block: 'nearest' })
          if (group) compare(group)
        }
      }
    } catch (e) {
      fail(msg(e))
    } finally {
      lock.current = false
      setSubmission(null)
    }
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key === 'Enter' &&
        !e.isComposing &&
        page === 'create' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        if (!e.repeat) void generate()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })
  function inspect(j: JobView, keepDraft = false) {
    setUnreadable('')
    show(j.id, keepDraft ? kind : j.kind)
    choose(j.id)
    if (!keepDraft) setKind(j.kind)
    pageTo('create')
  }
  function jobConnection(j: JobView) {
    if (isSite(j.protocol) && j.base === siteBase) return official
    return externals.find(p => p.Id === j.profileId && p.BaseUrl === j.base && p.ProtocolId === j.protocol)
  }
  function needsNewModel(j: JobView) {
    const p = jobConnection(j)
    return !p || (!isSite(j.protocol) && !profileModels(p).includes(j.model))
  }
  function editJobConnection(j: JobView) {
    const original = jobConnection(j)
    if (original) edit({ official: isSite(j.protocol) && j.base === siteBase, profile: original, jobKind: j.kind })
    else {
      settingsPage('media')
      say('原任务使用的连接已移除或改过地址，请核对「' + j.profileName + '」的配置。')
    }
  }
  async function reuse(j: JobView) {
    const sourceShot = j.shot ?? undefined
    const primary = isSite(j.protocol) && j.base === siteBase
    const p = primary ? undefined : jobConnection(j)
    if (j.status === 'failed' && needsNewModel(j)) {
      setKind(j.kind)
      workspace.select(j.kind, sourceShot)
      workspace.change(j.kind, sourceShot, old => ({
        ...old, prompt: j.prompt, service: p?.Id ?? old.service, models: p ? { ...old.models, [p.Id]: p.Model } : old.models,
        suggestion: undefined, appliedOptimization: undefined, promptBeforeOptimization: undefined, compare: '',
      }))
      show('', j.kind); pageTo('create')
      say('原模型配置已变更，已取回提示词。请重新确认生成服务、素材和参数。')
      return
    }
    if (!primary && !p) throw Error('原模型服务已移除或地址已修改，请先恢复连接。')
    const record = await window.studio.reuse(j.id)
    const next = p?.Id ?? '@site',
      t = isSite(j.protocol) ? siteTemplate(j.model) : undefined,
      key = JSON.stringify([next, j.kind, p?.BaseUrl, j.model])
    if (p && !t && !profileModels(p).includes(j.model))
      throw Error(`请先将原模型 ${j.model} 加回此连接，再复用这条任务。`)
    const restoredIntent =
      t && !t.Video && officialModes(t).length > 1
        ? record.assets.length
          ? 'i2i'
          : 't2i'
        : undefined
    const conf = t
      ? { ...defaultConfig(t), ...j.site?.config }
      : {
          ...j.settings,
          mode:
            j.settings?.mode ??
            (j.legacyFrame
              ? 'first_frame'
              : (presets[j.protocol].modes?.[0] ?? 'default')),
        }
    if (t && !j.site) {
      if ('aspect' in conf) conf.aspect = j.size
      if ('ratio' in conf) conf.ratio = j.size
      if ('duration' in conf) conf.duration = j.seconds
    }
    setKind(j.kind)
    workspace.select(j.kind, sourceShot)
    workspace.change(j.kind, sourceShot, old => ({
      ...old, service: next, prompt: j.prompt, compare: '', suggestion: undefined, appliedOptimization: undefined, promptBeforeOptimization: undefined,
      templates: t ? { ...old.templates, [next]: t.Key } : old.templates,
      models: p && !t ? { ...old.models, [p.Id]: j.model } : old.models,
      variants: { ...old.variants, [key]: {
        config: conf, mask:record.mask, sourceJob:j.sourceJob,
        intent: restoredIntent,
        priority: j.site?.priority ?? 0,
        size: j.size,
        seconds: j.seconds,
        byMode: {
          [String(conf.mode ?? restoredIntent ?? 'default')]: record.assets,
        },
      } },
    }))
    show('', j.kind)
    pageTo('create')
    say('已恢复提示词、所选参数和素材顺序。')
  }
  async function continueWithImage(j: JobView, destination: MediaKind, motion?: string, picked?: Picked, targetShot?: ShotLink, plannedSeconds?: number) {
    const wanted = destination === 'image' ? 'i2i' : 'first_frame'
    const candidates = externals.filter(p => mediaKind(p.ProtocolId) === destination)
    const sourceShot = targetShot ?? j.shot ?? undefined
    const target = workspace.get(destination, sourceShot)
    const shotSeconds = destination === 'video' ? plannedSeconds ?? target.scriptSeconds : undefined
    let p = candidates.find(p => p.Id === target.service)
    function imageMode(connection?: ProfileView) {
      if (!connection || isSite(connection.ProtocolId)) return wanted
      const choices = [...(presets[connection.ProtocolId].modes ?? []), ...Object.keys(connection.Relay?.workflows ?? {})]
      if (choices.includes(wanted)) return wanted
      return destination === 'video' && choices.includes('first_last') ? 'first_last' : ''
    }
    const siteNeedsKey = (!p || isSite(p.ProtocolId)) && !(p ?? official)?.hasKey
    if (destination === 'video' && (!imageMode(p) || siteNeedsKey)) {
      p = candidates.find(c => c.hasKey && imageMode(c)) ??
        (official?.hasKey ? undefined : candidates.find(c => !isSite(c.ProtocolId) && imageMode(c)) ?? (imageMode(p) ? p : undefined))
    }
    const actual = imageMode(p), site = !p || isSite(p.ProtocolId), next = p?.Id ?? '@site'
    if (!actual)
      throw Error(
        '当前生成服务未配置带图方式，请在创作台为该媒体类型选择支持参考图的连接。',
      )
    const prev = siteTemplate(target.templates[next] ?? '')
    const t = site
      ? prev && officialModes(prev).includes(wanted)
        ? prev
        : wanted === 'first_frame'
          ? templates.find((t) => t.Key.startsWith('rh-sd20-mini-'))
          : templates.find((t) => officialModes(t).includes(wanted))
      : undefined
    const a = picked ?? await window.studio.frame(j.id)
    const key = JSON.stringify([
      p?.Id ?? '@site',
      destination,
      p?.BaseUrl,
      t?.Key ?? (p && modelFor(p, target)),
    ])
    const old = target.variants[key],
      cfg = t
        ? { ...defaultConfig(t, shotSeconds), ...old?.config }
        : { resolution: p?.Controls?.resolutions?.[0] ?? (p && presets[p.ProtocolId].resolutions?.[0]) ?? '',
            ratio: p?.Controls?.ratios?.[0] ?? '', ...old?.config, mode: actual }
    if ('mode' in cfg) cfg.mode = actual
    const label = String(
        cfg.mode ??
          (t && !t.Video && officialModes(t).length > 1 ? actual : 'default'),
      ),
      size =
        p?.Relay?.sizes[0] ??
        p?.Controls?.sizes?.[0] ??
        (p ? presets[p.ProtocolId].sizes[0] : '')
    setKind(destination)
    workspace.select(destination, sourceShot)
    workspace.change(destination, sourceShot, current => ({
      ...current, service: next, prompt: motion ?? current.prompt, compare: '',
      ...(sourceShot && motion ? { scriptPrompt: motion, scriptSeconds: shotSeconds } : {}),
      templates: t ? { ...current.templates, [next]: t.Key } : current.templates,
      variants: { ...current.variants, [key]: {
        ...old, sourceJob:j.id, mask:undefined,
        config: cfg,
        priority: old?.priority ?? 0,
        intent: actual,
        size: old?.size ?? size,
        seconds: old?.seconds ?? plannedDuration(
          profileDurations(p, p?.ProtocolId ?? (destination === 'image' ? 'rh-image' : 'rh-video')),
          shotSeconds,
        ),
        byMode: { ...old?.byMode, [label]: actual === 'first_last'
          ? [{ ...a, role: 'first_frame' }, ...frameOrder(old?.byMode[label] ?? []).filter(v => v.role === 'last_frame')] : [a] },
      } },
    }))
    show('', destination)
    pageTo('create')
    requestAnimationFrame(() => document.getElementById('prompt')?.focus({ preventScroll: true }))
    say(
      destination === 'image'
        ? '已设为图生图的参考图片。'
        : '已设为首帧，请确认视频参数。',
    )
  }
  async function saved(savedId: string, addedModel?: string) {
    const isOfficial = editor?.official
    const s = await refresh()
    if (!isOfficial && !editor?.jobKind) {
      const p = s.profiles.find((x) => x.Id === savedId)
      if (p) {
        const k = mediaKind(p.ProtocolId)
        setKind(k)
        workspace.change(k, workspace.bindings[k], old => ({ ...old, service: p.Id, compare: '',
          models: addedModel ? { ...old.models, [p.Id]: addedModel } : old.models }))
      }
    }
    edit(null)
    say(addedModel ? '模型已添加。' : '连接已保存。')
  }
  const customPixels = !!controls?.customSize && !fixedRatio
  const listedSize = sizes.includes(draft.size)
  const manualSize = customPixels && (draft.manualSize ?? !listedSize)
  const previewUrl =
    job?.file && job.mediaPath
      ? (job.mediaUrl ?? convertFileSrc(job.mediaPath))
      : ''
  const previewKey = job ? job.id + ':' + previewUrl : ''
  const jobComparison = job && comparisons.find(group => group.jobIds.includes(job.id))
  return (
    <div className="shell" data-performance={integrations?.performance ?? 'auto'}>
      <aside className="rail">
        <div className="brand">
          <span className="brand-mark">∞</span>
          <b>莫比环</b>
        </div>
        <nav aria-label="工作区">
          {(['create', 'script', 'library'] as const).map((k) => (
            <button
              key={k}
              className={page === k ? 'nav active' : 'nav'}
              aria-current={page === k ? 'page' : undefined}
              onClick={() => { if (k === 'script') setOpenedScripts(true); pageTo(k) }}
            >
              <Icon name={k} />
              {pageNames[k]}
            </button>
          ))}
        </nav>
        <button
          className={'nav rail-settings' + (page === 'settings' ? ' active' : '')}
          aria-current={page === 'settings' ? 'page' : undefined}
          onClick={() => { setEditActiveWriter(false); pageTo('settings') }}
        >
          <Icon name="settings" />
          设置
        </button>
      </aside>
      <main>
        <header className="top">
          <h1>{pageNames[page]}</h1>
          {page === 'create' && <div className="segments media-switch" aria-label="创作类型">
            {(['image', 'video'] as const).map(k =>
              <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); if (!foregroundActive && !pendingPreview) show('') }}>
                {k === 'image' ? '图片' : '视频'}</button>)}
          </div>}
          <div className="top-tools">
            {integrations?.developerMode && <button onClick={() => setHistoryOpen(true)}>请求记录</button>}
            <button className="help-launcher" aria-label="使用帮助" title="使用帮助" onClick={() => setHelpOpen(true)}>?</button>
            <BackgroundTasks jobs={jobs} scriptRuns={scriptRuns} inspect={j => inspect(j, true)}
              inspectScript={run => { setOpenedScripts(true); viewScriptRun(run); pageTo('script') }} />
          </div>
        </header>
        {(page !== 'settings' || section !== 'updates') &&
          <StartupUpdateNotice updates={updates} openSettings={() => settingsPage('updates')}/>}
        {openedScripts && <ScriptDesk active={page === 'script'} integrations={integrations} selectWriter={selectWriter} switchingWriter={switchingWriter}
          runs={scriptRuns} viewedRun={currentScriptRun} viewRun={viewScriptRun}
          configure={() => settingsPage('writer')} usePrompt={shotPrompt} jobs={data?.jobs ?? []} inspect={inspect}
          useFrame={(image, motion, picked, target, seconds) => continueWithImage(image, 'video', motion, picked, target, seconds)}
          imported={async()=>{await workspace.reload();await refresh()}}
          revision={scriptRevision} comparisons={comparisons} compare={compare}
          beforeEdit={workspace.flush} edited={workspace.syncScript} />}
        {page === 'create' && !workspace.ready ? <div className="empty" role="status">
          {workspace.loadError || '正在读取创作草稿…'}
          {workspace.loadError && <button onClick={() => void workspace.loadDrafts()}>重新读取草稿</button>}
        </div> : page === 'create' ? (
          <div className="work">
            <section className="canvas-col">
              <div className="canvas" ref={canvas} data-kind={kind}>
                {pendingPreview ? <SubmittingPreview kind={pendingPreview.kind} background={continueCreating} /> : job ? (
                  previewUrl && unreadable !== previewKey ? (
                    job.kind === 'video' ? (
                      <video
                        key={job.id}
                        src={previewUrl}
                        onError={() => setUnreadable(previewKey)}
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget
                          setMetadata({
                            id: job.id,
                            w: v.videoWidth,
                            h: v.videoHeight,
                            duration: v.duration,
                          })
                        }}
                        controls
                        muted={requestedAudio(job) === false}
                        preload="metadata"
                      />
                    ) : (
                      <img
                        key={job.id}
                        src={previewUrl}
                        alt="作品预览"
                        onError={() => setUnreadable(previewKey)}
                        onLoad={(e) => {
                          const im = e.currentTarget
                          setMetadata({
                            id: job.id,
                            w: im.naturalWidth,
                            h: im.naturalHeight,
                          })
                        }}
                      />
                    )
                  ) : (
                    <JobPreviewState key={job.id} job={job} background={continueCreating} promptOnly={needsNewModel(job)} configure={() => editJobConnection(job)} reuse={() => reuse(job)}
                      retry={previewUrl && unreadable === previewKey ? () => setUnreadable('') : undefined} />
                  )
                ) : (
                  <>
                    <img src={frameUrl || orbit} alt={frameUrl ? '视频首帧预览' : '折光回环示例'} />
                    <span className="badge">
                      {frameUrl ? '视频首帧' : kind === 'video' ? '镜头参考' : '图片示例'}
                    </span>
                    <div className="sample-caption">
                      <i />
                      {frameUrl ? previewFrame?.name : '折光回环'}
                    </div>
                  </>
                )}
              </div>
              <div className="detail panel">
                <div className="detail-heading">
                  <b>
                    {pendingPreview ? pendingPreview.prompt : job
                      ? job.prompt || siteTemplate(job.model)?.Name || '作品'
                      : frameUrl ? '视频首帧已就绪' : kind === 'video'
                        ? '示例镜头提示词'
                        : '示例提示词'}
                  </b>
                  {job && !foregroundActive && !pendingPreview && <button className="link" onClick={continueCreating}>继续创作</button>}
                  {!pendingPreview && !job && !frameUrl && (
                    <button
                      className="link"
                      onClick={() => {
                        text(example[kind])
                        document.getElementById('prompt')?.focus()
                      }}
                    >
                      填入提示词 →
                    </button>
                  )}
                </div>
                <p>
                  {pendingPreview ? '正在建立任务记录。' : job
                    ? [
                        statusLabels[job.status],
                        siteTemplate(job.model)?.Name ?? job.profileName,
                        job.size,
                        job.seconds ? job.seconds + ' 秒' : '',
                        previewUrl && unreadable !== previewKey ? job.detail : '',
                        job.remoteId ? '任务 ' + job.remoteId : '',
                      ]
                        .filter(Boolean)
                        .join('　·　')
                    : frameUrl ? '填写镜头运动或画面变化，确认参数后即可生成视频。' : example[kind]}
                </p>
                {!!job?.candidateIds?.length&&<CandidateGallery ids={job.candidateIds} jobs={jobs} inspect={inspect}/>}
                {job?.sourceJob&&<small>素材来源 · {job.sourceJob}</small>}
                {job?.file && <OutputSpecs key={'specs-' + job.id} job={job} metadata={metadata?.id === job.id ? metadata : undefined} />}
                {job && (
                  <CloudSave job={job} settings={integrations} configure={() => settingsPage('storage')} report={say} />
                )}
                {job && (
                  <div className="inline-actions">
                    {job.file && (
                      <button
                        onClick={() =>
                          void attempt(async () => {
                            const f = await window.studio.exportFile(
                              job.id,
                              null,
                              true,
                            )
                            if (f) say('原文件已另存到 ' + f)
                          })
                        }
                      >
                        另存原文件
                      </button>
                    )}
                    {job.kind === 'image' && metadata?.id === job.id && (
                      <button onClick={() => setExporting(true)}>
                        按尺寸导出
                      </button>
                    )}
                    {job.file && (
                      <button
                        onClick={() =>
                          void attempt(() => window.studio.open(job.id))
                        }
                      >
                        打开原文件
                      </button>
                    )}
                    {!foregroundActive && job.status !== 'failed' && <button onClick={() => void attempt(() => reuse(job))}>复用参数</button>}
                    {jobComparison && <button onClick={() => compare(jobComparison)}>查看双模型对比</button>}
                    {job.file && job.kind === 'image' && (
                      <>
                        <button
                          onClick={() =>
                            void attempt(() => continueWithImage(job, 'image'))
                          }
                        >
                          用作图生图参考
                        </button>
                        <button
                          onClick={() =>
                            void attempt(() => continueWithImage(job, 'video'))
                          }
                        >
                          作为视频首帧
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </section>
            <aside className="settings panel">
              <div className="settings-scroll">
                <h2>生成设置</h2>
                <label>生成服务</label>
                <div className="service-row">
                  <select
                    aria-label="生成服务"
                    value={staleService ? composer.service : currentRoutes[0]?.Id ?? id}
                    onChange={(e) => {
                      const value = e.target.value
                      change(old => ({ ...old, service: value, compare: '' }))
                      if (!foregroundActive && !pendingPreview) show('')
                    }}
                  >
                    <optgroup label="内置官网">
                      <option value="@site">AIGC 创作空间 · 官网</option>
                    </optgroup>
                    {staleService && <option value={composer.service} disabled>原服务已移除，请重新选择</option>}
                    {groupProfiles(Array.from(mediaServices.values(), routes => routes[0])).map(group =>
                      <optgroup key={group.id} label={group.name}>
                        {group.profiles.map(p => <option key={p.Id} value={p.Id}>{p.Name}</option>)}
                      </optgroup>)}
                  </select>
                  <button
                    title="管理模型连接"
                    aria-label="管理模型连接"
                    onClick={() => settingsPage('media')}
                  >
                    <Icon name="settings" />
                  </button>
                </div>
                {data && (staleService || staleModel || needsKey || checkProviderKey) && <div className="connection-note">
                  {staleService ? '草稿使用的服务已移除。请在上方选一个可用连接，再确认它支持的素材和参数。'
                    : staleModel ? '草稿原先的模型已移除。请重新选择生成模型，或在连接中加回原模型 ID。'
                    : needsKey ? '当前生成服务还没有配置 Key。使用官网可连接 OpenAPI Key，也可以选择自己的模型服务。'
                    : '这个连接还没有保存 API Key。如果服务商要求鉴权，请填写它签发的 Key。免鉴权的服务可直接生成。'}
                  {checkProviderKey && !staleModel ? <button className="link" onClick={() => edit({ official: false, profile })}>编辑当前连接</button>
                    : <button className="link" onClick={() => settingsPage('media')}>设置图片与视频</button>}
                </div>}
                <label>
                  创作方式
                  <select
                    aria-label="创作方式"
                    value={intent}
                    onChange={(e) => switchMode(e.target.value)}
                  >
                    {modes.map((m) => (
                      <option key={m} value={m}>
                        {modeLabels[m] ?? m}
                      </option>
                    ))}
                  </select>
                </label>
                {native ? (
                  <label>
                    官网模板
                    <select
                      value={currentTemplate.Key}
                      onChange={(e) => {
                        const value = e.target.value
                        change(old => ({ ...old, compare: '', templates: { ...old.templates, [id]: value } }))
                        if (!foregroundActive && !pendingPreview) show('')
                      }}
                    >
                      {templates
                        .filter((t) => t.Video === (kind === 'video'))
                        .map((t) => (
                          <option key={t.Key} value={t.Key}>
                            {t.Name}
                          </option>
                        ))}
                    </select>
                  </label>
                ) : profile && currentRoutes.length > 1 ? (
                  <label>生成模型
                    <select aria-label="生成模型" value={JSON.stringify([id, staleModel ? composer.models[id] : selectedModel])} onChange={e => {
                      const [routeId, model] = JSON.parse(e.target.value) as [string, string]
                      change(old => ({ ...old, service: routeId, compare: '', models: { ...old.models, [routeId]: model } }))
                    }}>
                      {staleModel && <option disabled value={JSON.stringify([id, composer.models[id]])}>原模型已移除，请重新选择</option>}
                      {currentRoutes.map(route => <optgroup key={route.Id} label={presets[route.ProtocolId].title}>
                        {profileModels(route).map(model => <option key={model} value={JSON.stringify([route.Id, model])}>{model}</option>)}
                      </optgroup>)}
                    </select>
                  </label>
                ) : profile && (profileModels(profile).length > 1 || staleModel) ? (
                  <label>
                    生成模型
                    <select aria-label="生成模型" value={staleModel ? composer.models[profile.Id] : selectedModel} onChange={(e) => {
                      const value = e.target.value
                      const nextKey=JSON.stringify([id,kind,profile.BaseUrl,value])
                      const declared = data?.modelFeatures?.[[id, profile.BaseUrl, value].join('|')]?.sizes
                      const options = profileSizes(profile, value, declared)
                      const keepSize = options.includes(draft.size) ||
                        (controls?.customSize && !declared?.length && /^\d+x\d+$/.test(draft.size))
                      change(old => ({ ...old, compare: '', models: { ...old.models, [id]: value },
                        variants:{...old.variants,[nextKey]:old.variants[nextKey]??{...draft, size:keepSize ? draft.size : options[0]}} }))
                      if (!foregroundActive && !pendingPreview) show('')
                    }}>
                      {staleModel && <option disabled value={composer.models[profile.Id]}>原模型已移除，请重新选择</option>}
                      {profileModels(profile).map((model) => (
                        <option key={model}>{model}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <small>
                    {selectedModel} · {preset.title}
                  </small>
                )}
                {profile&&!native&&selectedModel&&<ModelFeatures key={dk} profileId={id} model={selectedModel} record={featureRecord} saved={refresh}/>}
                {mismatches.map(m=><p role="alert" key={m}>{m}</p>)}
                {shot ? <div className="bound-shot"><span>{shot.label}</span>
                  {kind==='video' && composer.scriptSeconds && <small>分镜计划 {composer.scriptSeconds} 秒 · 当前时长按所选模型设置</small>}
                  <small role="status">{workspace.status}</small>
                  {composer.scriptPrompt && composer.scriptPrompt !== prompt &&
                    <button className="link" onClick={() => text(composer.scriptPrompt!)}>使用剧本提示词</button>}
                  {workspace.status === '草稿保存失败' && <button className="link" onClick={() => void attempt(workspace.flush)}>重试保存</button>}
                  <button className="link" onClick={() => {
                    workspace.change(kind, undefined, () => ({ ...composer, suggestion: undefined, appliedOptimization: undefined, promptBeforeOptimization: undefined }))
                    workspace.select(kind)
                  }}>解除关联</button></div>
                  : workspace.latest && <button className="link resume-shot" onClick={() => {
                    const item = workspace.latest!
                    workspace.select(item.kind, item.shot)
                    setKind(item.kind); show('', item.kind); pageTo('create')
                  }}>继续上次分镜 · {workspace.latest.shot.label}</button>}
                {!shot && workspace.status === '草稿保存失败' && <button onClick={() => void attempt(workspace.flush)}>重试保存自由创作草稿</button>}
                {hasPrompt && (
                  <ExpandableText
                    id="prompt" label="提示词" autoGrow
                    value={prompt}
                    change={text}
                    tools={<PromptOptimizer key={promptScope} kind={kind} shot={shot} assets={assets} composer={composer} references={references}
                      writer={integrations?.writer} activity={promptRequests.entries.get(promptScope)} change={editOptimization}
                      configure={() => settingsPage('writer')} start={optimizeCurrent}
                      generation={review ? {
                        input: review.input, models: [native ? currentTemplate.Name : selectedModel, peer?.name].filter(Boolean).join(' / '),
                        action: mediaAction, submitting: busy, error: review.error,
                        submit: choice => void generate(choice), close: () => setGenerationReview(null),
                      } : undefined} />}
                    placeholder={
                      (native && currentTemplate.Text?.Hint) ||
                      (kind === 'video'
                        ? '描述场景、动作和镜头运动…'
                        : '描述主体、光线和画面构图…')
                    }
                  />
                )}
                <div className="two options">
                  {native ? (
                    currentTemplate.Fields.filter(
                      (f) =>
                        f.Key !== 'mode' &&
                        f.Type !== 'boolean' &&
                        f.Options?.length !== 1,
                    ).map((f) => (
                      <label
                        key={f.Key}
                        className={f.Key === 'mode' ? 'span' : ''}
                      >
                        {f.Label}
                        <select
                          value={String(draft.config[f.Key])}
                          onChange={(e) =>
                            updateConfig({ [f.Key]: f.Type === 'number' ? Number(e.target.value) : e.target.value })
                          }
                        >
                          {f.Type === 'number'
                            ? Array.from(
                                {
                                  length:
                                    Math.floor((f.Max! - f.Min!) / f.Step!) + 1,
                                },
                                (_, i) => f.Min! + i * f.Step!,
                              ).map((n) => <option key={n}>{n}</option>)
                            : f.Options?.map((o) => (
                                <option value={o.Value} key={o.Value}>
                                  {o.Label}
                                </option>
                              ))}
                        </select>
                      </label>
                    ))
                  ) : (
                    <>
                      {showSize &&
                        (fixedRatio ? (
                          <label>
                            画幅
                            <input value="跟随首帧" readOnly />
                          </label>
                        ) : (
                          <label>
                            {sizes.some((s) => s.includes('x'))
                              ? '输出尺寸'
                              : '画幅'}
                            <select
                              aria-label="输出尺寸或画幅"
                              value={manualSize ? 'custom' : draft.size}
                              onChange={(e) =>
                                update({
                                  size:
                                    e.target.value === 'custom'
                                      ? '1280x1280'
                                      : e.target.value,
                                })
                              }
                            >
                              {sizes.map((s) => (
                                <option key={s} value={s}>
                                  {displaySize(s, proto)}
                                </option>
                              ))}
                              {customPixels && (
                                <option value="custom">自定义像素</option>
                              )}
                            </select>
                          </label>
                        ))}
                      {showSize && manualSize && (
                        <label>
                          宽 × 高（像素）
                          <input
                            aria-label="自定义像素尺寸"
                            value={draft.size}
                            onChange={(e) =>
                              update({
                                size: e.target.value.replace(/[×*]/g, 'x'),
                              })
                            }
                            placeholder="例如 1344x768"
                          />
                        </label>
                      )}
                      {!native &&
                        uses('ratio') &&
                        !!controls?.ratios?.length && (
                          <label>
                            输出画幅
                            <select
                              aria-label="输出画幅"
                              value={String(
                                draft.config.ratio ?? controls.ratios[0],
                              )}
                              onChange={(e) =>
                                updateConfig({ ratio: e.target.value })
                              }
                            >
                              {controls.ratios.map((r) => (
                                <option key={r}>{r}</option>
                              ))}
                            </select>
                          </label>
                        )}
                      {uses('resolution') && !!resolutions.length && (
                        <label>
                          分辨率
                          <select
                            aria-label="分辨率"
                            value={String(
                              draft.config.resolution ?? resolutions[0],
                            )}
                            onChange={(e) =>
                              updateConfig({ resolution: e.target.value })
                            }
                          >
                            {resolutions.map((r) => (
                              <option key={r}>{r}</option>
                            ))}
                          </select>
                        </label>
                      )}
                      {proto === 'ark-video' && !knownArk && <label>方舟模型版本<select value={String(draft.config.ark_family ?? '')}
                        onChange={e => updateConfig({ ark_family:e.target.value })}>
                        <option value="">服务默认</option>{arkModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </select></label>}
                      {ark && <label className="check-line"><input type="checkbox" checked={draft.config.generate_audio !== false}
                        onChange={e => updateConfig({ generate_audio:e.target.checked })} />生成同步音频</label>}
                      {ark && mode === 'reference' && <small>音频可选 WAV 或 MP3，每段 2–{ark.audioSeconds} 秒，合计最多 {ark.audioSeconds} 秒。参考视频请使用公网 HTTPS 链接。</small>}
                      {proto === 'openai-image' && (
                        <label>
                          图片质量
                          <select
                            aria-label="图片质量"
                            value={String(draft.config.quality ?? '')}
                            onChange={(e) =>
                              updateConfig({ quality: e.target.value })
                            }
                          >
                            <option value="">模型默认</option>
                            <option value="low">低</option>
                            <option value="medium">中</option>
                            <option value="high">高</option>
                          </select>
                        </label>
                      )}
                      {proto === 'openai-image' && (
                        <label>
                          输出格式
                          <select
                            aria-label="输出格式"
                            value={String(draft.config.output_format ?? '')}
                            onChange={e => updateConfig({ output_format: e.target.value })}
                          >
                            <option value="">静态图片（模型默认）</option>
                            <option value="gif">GIF 动图</option>
                          </select>
                        </label>
                      )}
                      {gif && gifParameters.map(field => (
                        <label key={field.key}>
                          {field.label}
                          <input
                            type="number" min={field.min} max={field.max} step={1}
                            value={String(draft.config[field.key] ?? field.default)}
                            onChange={e => updateConfig({ [field.key]: e.target.value === '' ? '' : Number(e.target.value) })}
                          />
                        </label>
                      ))}
                      {gif && <div className="gif-preset">
                        <button type="button" aria-pressed={gifFrames === 16 && gifDelay === 40}
                          onClick={() => updateConfig({ frame_count: 16, frame_duration_ms: 40 })}>流畅预设</button>
                        {!invalidGifField && <small>{gifTiming(gifFrames, gifFrames * gifDelay)}</small>}
                      </div>}
                      {kind === 'video' && uses('seconds') && (
                        <label>
                          时长（秒）
                          <select
                            aria-label="时长（秒）"
                            value={draft.seconds}
                            onChange={(e) =>
                              update({ seconds: +e.target.value })
                            }
                          >
                            {seconds.map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </select>
                        </label>
                      )}
                    </>
                  )}
                </div>
                {native && (
                  <div className="toggles">
                    {currentTemplate.Fields.filter(
                      (f) => f.Type === 'boolean',
                    ).map((f) => (
                      <label key={f.Key}>
                        <input
                          type="checkbox"
                          checked={draft.config[f.Key] === true}
                          onChange={(e) =>
                            updateConfig({ [f.Key]: e.target.checked })
                          }
                        />
                        {f.Label}
                      </label>
                    ))}
                  </div>
                )}
                {!native &&
                  profile?.Relay?.parameters
                    ?.filter((p) =>
                      (
                        profile.Relay?.workflows?.[mode]?.body ??
                        profile.Relay?.body ??
                        ''
                      ).includes('{{params.' + p.key + '}}'),
                    )
                    .map((p) => (
                      <ParameterField
                        key={p.key}
                        spec={p}
                        value={draft.config['params.' + p.key] ?? p.default}
                        change={(v) =>
                          updateConfig({ ['params.' + p.key]: v })
                        }
                      />
                    ))}
                {fileSlots.some(slot => slot.Kind === 'image') && <ReferenceCards items={assets} apply={(references, description) => {
                  const slot = fileSlots.find(s => s.Kind === 'image')!
                  if (references.length > slot.Max) throw Error('这张卡片的参考图数量超过当前模型上限。')
                  const images = references.map((p,i) => ({...p, role: paired ? (i ? 'last_frame' : 'first_frame') : undefined}))
                  setAssets([...assets.filter(a => a.kind !== 'image'), ...images])
                  if (description) text([prompt, description].filter(Boolean).join('\n'))
                }} />}
                {fileSlots.map((slot) => (
                  <Assets
                    key={[shot?.scriptId, shot?.sceneId, dk, mode, slot.Kind].join('/')}
                    slot={slot}
                    items={assets}
                    paired={paired}
                    allowLink={proto !== 'openai-video' && proto !== 'comfy-image'}
                    linkOnly={!!ark && slot.Kind === 'video'}
                    jobs={data?.jobs ?? []}
                    performance={integrations?.performance ?? 'auto'}
                    add={(v, role) => attach(slot, v, role)}
                    change={setAssets}
                    report={say}
                  />
                ))}
                {profile&&proto==='comfy-image'&&<ComfyWorkflow key={dk} profileId={id} model={selectedModel!} changed={enabled=>setGraphKey(enabled?dk:'')}/>}
                {proto === 'openai-image' && mode === 'i2i' && assets[0] && (
                  gif
                    ? mask && <button onClick={() => update({ mask: undefined })}>移除遮罩</button>
                    : (features?.mask || mask) && <MaskEditor image={assets[0]} mask={mask} save={m => update({ mask: m })} />
                )}
                {kind==='image'&&!peer&&<label>同模型候选数<select value={count} onChange={e=>update({count:Number(e.target.value)})}>{[1,2,4].map(n=><option key={n} value={n}>{n} 张</option>)}</select></label>}
                {count > 1 && <p>{nativeMulti ? '1 次生成请求，服务商返回多张结果' : count + ' 次独立生成请求'}</p>}
                {customGraph&&<small>尺寸、采样与种子由已导入的工作流决定。</small>}
                {proto === 'comfy-image' && !customGraph && <ComfyControls config={draft.config} imageInput={mode === 'i2i'}
                  change={updateConfig} />}
                {kind === 'image' && <label>对比模型
                  <select aria-label="对比模型" value={composer.compare} onChange={e => {
                    const value = e.target.value
                    change(old => ({ ...old, compare: value }))
                  }}>
                    <option value="">仅用当前模型</option>
                    {composer.compare && !peer && <option value={composer.compare} disabled>请重选兼容模型</option>}
                    {pictureOptions.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
                  </select></label>}
                {native && currentTemplate.Hint && (
                  <p className="help">{currentTemplate.Hint}</p>
                )}
                {native &&
                  currentTemplate.Rate !== currentTemplate.FastRate && (
                    <label>
                      任务队列
                      <select
                        value={draft.priority}
                        onChange={(e) => update({ priority: +e.target.value })}
                      >
                        <option value="0">普通队列</option>
                        <option value="1">高优先级队列</option>
                      </select>
                    </label>
                  )}
              </div>
              <div className="generate-foot">
                {recent && shown !== recent.id && <div className="latest-task" role="group" aria-label="最近提交的任务">
                  <div aria-live="polite" aria-atomic="true">
                    <small>最近提交 · {statusLabels[recent.status] || recent.status}</small>
                    <span title={recent.prompt}>{recentIssue?.title || recent.prompt || siteTemplate(recent.model)?.Name || recent.model}</span>
                  </div>
                  <button className="link" onClick={() => inspect(recent, true)}>{jobAction(recent)}</button>
                </div>}
                {peer && <small>
                  2 个生成任务<br />
                  当前模型　{native ? currentTemplate.Name : selectedModel} · {comparisonSpecs(draft, native)}<br />
                  对比模型　{peer.name} · {comparisonSpecs(peer.parameters, !!peer.template)}
                  {comparisonSpecs(draft, native) !== comparisonSpecs(peer.parameters, !!peer.template) && <><br />两侧参数不同，请确认后生成。</>}
                </small>}
                {!peer && proto === 'comfy-image' && <small>由所连 ComfyUI 运行</small>}
                {submitIssue?.scope === promptScope && <ServiceError message={submitIssue.message}
                  configure={() => edit({ official: id === '@site', profile: profile ?? official })} />}
                {hasPrompt && <label className="generation-prompt-mode">生成前优化
                  <select aria-label="生成前优化" value={generationMode ?? ''} onChange={e => {
                    const value = e.target.value
                    change(old => ({ ...old, generationOptimization: value === 'polish' || value === 'enrich' ? value : undefined }))
                  }}>
                    <option value="">直接生成</option>
                    <option value="polish">{optimizationModes.polish}</option>
                    <option value="enrich">{optimizationModes.enrich}</option>
                  </select>
                </label>}
                <button
                  className="primary generate"
                  disabled={busy || foregroundActive || !data || mismatches.length>0 || staleService || staleModel || (kind === 'image' && !!composer.compare && !peer)}
                  onClick={e => { if (e.detail <= 1) void generate() }}
                >
                  {busy
                    ? '正在添加任务…'
                    : foregroundActive ? '正在' + (job.kind === 'image' ? '生成图片' : '生成视频') + '…'
                    : needsKey
                      ? '连接官网 Key'
                      : !hasPrompt ? '处理视频'
                      : generationMode ? '优化后' + mediaAction : mediaAction}
                </button>
              </div>
            </aside>
          </div>
        ) : page === 'library' ? (
          <WorkLibrary jobs={data?.jobs ?? []} view={libraryView} setView={setLibraryView}
            selectedId={chosen} select={choose} inspect={inspect} makeVideo={j => continueWithImage(j, 'video')}
            settings={integrations} configureStorage={() => settingsPage('storage')} report={say} attempt={attempt}/>
        ) : page === 'settings' ? (
          <Settings updates={updates} section={section} select={next => { setEditActiveWriter(false); setSection(next) }} integrations={integrations} reload={loadSettings}
            editActiveWriter={editActiveWriter} selectWriter={selectWriter} switchingWriter={switchingWriter}
            profiles={externals} official={official} edit={(official, profile) => edit({ official, profile })}
            addModel={(addRoutes, modelKind) => edit({ official: false, addRoutes, modelKind })}
            remove={remove} keyStorage={data?.keyStorage ?? ''}
            folder={() => void attempt(() => window.studio.folder())}
            website={() => void attempt(async () => {
              await window.studio.web(prompt)
              say(prompt ? '提示词已复制，已打开官网工作台。' : '已打开官网工作台。')
            })} />
        ) : null}
        <footer className="status">
          <span role="status" title={notice}>
            {notice}
          </span>
          {page === 'create' && <small>Ctrl / ⌘ + Enter　生成</small>}
        </footer>
      </main>
      {exporting && job && metadata?.id === job.id && (
        <ImageExport
          job={job}
          url={previewUrl}
          w={metadata.w}
          h={metadata.h}
          close={() => setExporting(false)}
          saved={(path, engine, reason) => say(`${engine} 已导出到 ${path}${reason ? '（GPU 回退原因 ' + reason + '）' : ''}`)}
        />
      )}
      {helpOpen && <UsageHelp close={() => setHelpOpen(false)} settings={target => { setHelpOpen(false); settingsPage(target) }} />}
      {historyOpen && integrations?.developerMode && <RequestHistory close={() => setHistoryOpen(false)} />}
      {comparison && <ComparisonDialog group={comparisons.find(g => g.id === comparison.id) ?? comparison}
        background={() => {
          compare(null)
          if (comparison.jobIds.includes(shown)) continueCreating()
          else say('对比任务已转入后台。')
        }}
        inspect={j => { compare(null); inspect(j, true) }}
        jobs={jobs} close={() => compare(null)} selected={() => {
          refreshScripts(n => n + 1)
          void refresh().catch(e => say(msg(e)))
        }} />}
      {editor && (
        <ConnectionEditor
          {...editor}
          linked={!!editor.profile && externals.some(p => p.Id !== editor.profile!.Id && p.ServiceId && p.ServiceId === editor.profile!.ServiceId)}
            kind={editor.modelKind ?? editor.jobKind ?? kind}
          storage={data?.keyStorage ?? ''}
          close={() => edit(null)}
          saved={saved}
        />
      )}
      {removing && (
        <Modal title="移除模型服务" close={() => remove(null)}>
          <p>移除「{removing.Name}」的「{presets[removing.ProtocolId]?.title}」及其模型？作品仍可在作品库打开。</p>
          <footer className="modal-actions">
            <button onClick={() => remove(null)}>取消</button>
            <button
              onClick={() =>
                void attempt(async () => {
                  await window.studio.remove(removing.Id)
                  remove(null)
                  await refresh()
                })
              }
            >
              移除连接
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!, {
  onUncaughtError: error => { reportScriptError('react', error); console.error(error) },
  onRecoverableError: error => { reportScriptError('react', error); console.error(error) },
}).render(<App />)
