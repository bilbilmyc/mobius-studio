import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { call } from './episode-writing.mjs'

const briefs = [
  '拍一集约60秒的生活轻喜剧。爸爸的照相馆今晚关门，我想看女儿和他拍最后一张合影。温暖一点，别煽情。',
  '拍一集约60秒的轻悬疑短剧。自助洗衣店打烊前，两个人都说那件外套是自己的。结尾要公平，观众回想时能找到线索。',
]
function show(label, story) {
  return [
    '## ' + label + ' · ' + story.title,
    ...story.scenes.flatMap((s, i) => [
      '### 第 ' + (i + 1) + ' 镜 · ' + s.heading,
      s.action,
      s.dialogue || '（无台词）',
      '<details><summary>拍摄提示</summary>\n\n' + s.imagePrompt + '\n\n' + s.videoPrompt + '\n\n</details>',
    ]),
  ].join('\n\n')
}
export async function blindEpisodes(page, out) {
  assert.ok(out, 'Set MOBIUS_EPISODE_EVAL_OUTPUT to a new output directory.')
  await mkdir(out, { recursive: true })
  const existing = await readdir(out)
  const key = existing.includes('揭晓.json')
    ? JSON.parse(await readFile(path.join(out, '揭晓.json'), 'utf8'))
    : []
  assert.ok(Array.isArray(key) && key.length <= briefs.length)
  assert.deepEqual(
    existing.sort(),
    [
      ...(key.length ? ['揭晓.json'] : []),
      ...key.map((record, i) => {
        assert.equal(record.题目, i + 1)
        assert.ok(['A', 'B'].includes(record.新流程))
        return '盲评-' + (i + 1) + '.md'
      }),
    ].sort(),
    'Choose a new directory or resume a matching blind evaluation.',
  )
  for (const [i] of key.entries()) {
    const written = await readFile(path.join(out, '盲评-' + (i + 1) + '.md'), 'utf8')
    assert.ok(written.split('\n').includes(briefs[i]), 'Saved report has a different brief.')
  }
  const target = await page.evaluate(async () => {
    const { id, base, model, hasKey } = (await window.studio.settings()).writer
    if (!hasKey) throw Error('未配置可用的剧本模型')
    return { id, base, model }
  })
  const first = key.length ? Number(key[0].新流程 === 'B') : randomInt(2)
  for (let i = key.length; i < briefs.length; i++) {
    const brief = briefs[i]
    const draft = await call(page, 'plan_episode', {
      target,
      input: { id: randomUUID().replaceAll('-', ''), revision: 0, brief, seconds: 60 },
    })
    console.log('Blind sample ' + (i + 1) + ' outline ready (' + draft.outline.beats.length + ' shots).')
    const old = await page.evaluate(
      ([brief, count]) => window.studio.generateScript(brief, count),
      [brief, draft.outline.beats.length],
    )
    const run = await call(page, 'start_episode_run', { draftId: draft.id, revision: draft.revision, target })
    let fresh
    const deadline = Date.now() + 12 * 60_000
    while (Date.now() < deadline) {
      const status = await page.evaluate(
        async (id) => (await window.studio.state()).scriptRuns.find((r) => r.id === id),
        run.id,
      )
      if (status?.status === 'failed' || status?.status === 'interrupted') throw Error(status.error)
      if (status?.status === 'done') {
        fresh = (await call(page, 'list_scripts')).find((s) => s.id === run.id)
        break
      }
      await pause(600)
    }
    assert.ok(fresh, 'Episode did not finish.')
    assert.equal(old.model, fresh.model)
    assert.equal(old.scenes.length, fresh.scenes.length)
    const flip = (first + i) % 2 === 0,
      [a, b] = flip ? [fresh, old] : [old, fresh]
    const report = [
      '# 单集剧本盲评 · 第 ' + (i + 1) + ' 题',
      brief,
      '两稿使用相同的剧本模型、想法和镜数。读完后可以写下更喜欢的一稿，以及最想修改的一镜。',
      '| 判断 | A | B |\n| --- | --- | --- |\n| 能否用一句话复述主角的选择和结局 | | |\n| 哪句台词听起来不像真人 | | |\n| 开拍前还需要补哪些信息 | | |',
      show('A 稿', a),
      show('B 稿', b),
    ].join('\n\n')
    await writeFile(path.join(out, '盲评-' + (i + 1) + '.md'), report + '\n', {
      encoding: 'utf8',
      flag: 'wx',
    })
    key.push({
      题目: i + 1,
      新流程: flip ? 'A' : 'B',
      分镜: fresh.scenes.length,
      总计划秒数: fresh.scenes.reduce((n, s) => n + s.seconds, 0),
      完成模型审稿: fresh.episode.reviewed,
      待核对项:
        (await call(page, 'episode_checks', { scriptId: fresh.id })).length + fresh.episode.notes.length,
    })
    await writeFile(path.join(out, '揭晓.json'), JSON.stringify(key, null, 2) + '\n', 'utf8')
    console.log('Blind sample ' + (i + 1) + ' pair saved. Review completed: ' + fresh.episode.reviewed)
  }
}
