import { useEffect, useState } from 'react'
import { siteTemplate, type JobView } from '../shared'
import { convertFileSrc, invoke } from './ipc'

interface InputView {
  kind: string
  name: string
  identity: string | null
  link: boolean
  preview: string | null
}
interface WorkInputs { items: InputView[]; mask: InputView | null }
type NamedInput = InputView & { role: string }
const kinds: Record<string, string> = { image: '参考图', video: '参考视频', audio: '参考音频' }

function inputMode(job: JobView) {
  const recorded = job.site?.config.mode ?? job.settings?.mode
  if (recorded) return recorded
  const templateMode = job.site && siteTemplate(job.model)?.Fields.find(f => f.Key === 'mode')?.Default
  if (templateMode) return templateMode
  if (job.protocol === 'wan-frames-video') return 'first_last'
  if (job.legacyFrame || ['wan-i2v-video', 'openai-video', 'ark-video'].includes(job.protocol)) return 'first_frame'
}

function withRoles(job: JobView, items: InputView[]): NamedInput[] {
  const mode = inputMode(job)
  let images = 0
  return items.map(item => {
    let role = kinds[item.kind] ?? '参考素材'
    if (item.kind === 'image' && job.kind === 'video') {
      images++
      if (images === 1 && (mode === 'first_frame' || mode === 'first_last')) role = '首帧'
      if (images === 2 && mode === 'first_last') role = '尾帧'
    }
    return { ...item, role }
  })
}

function inputKey(item: InputView) {
  return JSON.stringify([item.kind, item.link, item.identity])
}

function verdict(a: NamedInput | undefined, b: NamedInput | undefined, sameSet: boolean) {
  if (!a || !b) return a ? '仅版本 A' : '仅版本 B'
  if (!a.identity || !b.identity) return '原件待核对'
  if (inputKey(a) === inputKey(b)) {
    if (a.role !== b.role) return '用途不同'
    return a.link ? '链接相同' : '内容相同'
  }
  if (sameSet) return '顺序不同'
  return a.link || b.link ? '来源不同' : '内容不同'
}

function InputCell({ input }: { input?: NamedInput }) {
  if (!input) return <td>—</td>
  return <td><div className="comparison-input">
    {input.preview && <img src={convertFileSrc(input.preview)} loading="lazy" alt={input.role + '缩略图'} />}
    <strong>{input.role}</strong><span>{input.name || '未命名素材'}</span>
    {!input.identity && <small>原件缺失或无法读取</small>}
    {input.identity && input.kind === 'image' && !input.preview && !input.link && <small>缩略图不可用</small>}
  </div></td>
}

export function ComparisonInputs({ pair: [left, right] }: { pair: [JobView, JobView] }) {
  const [inputs, setInputs] = useState<WorkInputs[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setInputs(undefined)
    setError('')
    void Promise.all([left.id, right.id].map(id => invoke<WorkInputs>('comparison_inputs', { id })))
      .then(data => { if (active) setInputs(data) })
      .catch(e => { if (active) setError('读取输入素材失败。' + String(e)) })
    return () => { active = false }
  }, [left.id, right.id])
  if (error) return <p role="alert">{error}</p>
  if (!inputs) return <p role="status">正在核对输入素材…</p>
  const a = withRoles(left, inputs[0].items), b = withRoles(right, inputs[1].items)
  const sameSet = a.length === b.length && [...a, ...b].every(i => i.identity) &&
    JSON.stringify(a.map(inputKey).sort()) === JSON.stringify(b.map(inputKey).sort())
  const rows = Array.from({ length: Math.max(a.length, b.length) }, (_, i) =>
    ({ label: '素材 ' + (i + 1), a: a[i], b: b[i], result: verdict(a[i], b[i], sameSet) }))
  const [maskA, maskB] = inputs.map(work => work.mask ? { ...work.mask, role: '局部遮罩' } : undefined)
  if (!rows.length && !maskA && !maskB) return <p>两版均未使用参考素材或遮罩。</p>
  return <table className="version-diff inputs-diff">
    <caption>输入素材对比</caption>
    <thead><tr><th scope="col">提交顺序</th><th scope="col">版本 A</th><th scope="col">版本 B</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}<small>{row.result}</small></th>
      <InputCell input={row.a} /><InputCell input={row.b} /></tr>)}
      {(maskA || maskB) && <tr><th scope="row">遮罩<small>{verdict(maskA, maskB, false)}</small></th>
        <InputCell input={maskA} /><InputCell input={maskB} /></tr>}
    </tbody>
  </table>
}
