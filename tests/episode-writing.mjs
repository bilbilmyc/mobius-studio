import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { waitForValue } from './wait-for-value.mjs'

export const call = (page, op, args = {}) =>
  page.evaluate(([name, input]) => window.__TAURI_INTERNALS__.invoke(name, input), [op, args])
const button = (root, name) => root.getByRole('button', { name, exact: true })
const title = '关门前的合影',
  revisedTitle = '最后两张椅子'
const brief = '照相馆今天关门，女儿想和爸爸拍一张合影，别煽情。'
const checkNumber = (screen, id) => screen.scenes.findIndex((s) => s.id === id) + 1

export function episodeFixture() {
  const posts = []
  let pending,
    holdReview = true,
    rejectReview = false
  function handle(req, res, bytes) {
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer episode-fixture-key')
    const body = JSON.parse(bytes)
    assert.equal(body.model, 'episode-writer')
    const system = body.messages[0].content,
      user = JSON.parse(body.messages[1].content)
    const send = (value) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }))
    }
    if (Object.hasOwn(user, 'previous')) {
      posts.push('plan')
      return send({
        title: user.previous ? revisedTitle : title,
        synopsis: '女儿摆下两把椅子，父亲先搬走一把，最后自己坐回来。',
        cast: [
          { name: '女儿', detail: '黄围巾，想留下合影' },
          { name: '爸爸', detail: '灰马甲，总在镜头后' },
        ],
        beats: [
          { turn: '女儿摆椅子', seconds: 10 },
          { turn: '父亲整理衣领', seconds: 20 },
          { turn: '他搬回椅子', seconds: 28 },
        ],
        continuity: ['椅子始终有两把，快门响后才看到照片。'],
      })
    }
    if (user.outline && !user.shots) {
      posts.push('board')
      assert.equal(
        user.outline.beats.reduce((s, b) => s + b.seconds, 0),
        user.seconds,
      )
      return send({
        title: user.outline.title,
        scenes: ['摆椅子', '手入镜', '合影'].map((heading, i) => ({
          heading,
          action: heading,
          dialogue: i === 1 ? '老板：衣领歪了。' : '女儿：等一下。',
          imagePrompt: '黄围巾，旧照相馆。',
          videoPrompt: '视线从椅子移动到相机。',
        })),
      })
    }
    if (system.includes('排演前审核')) {
      posts.push('review')
      assert.equal(user.shots.length, 3)
      assert.ok(user.shots[1].checks.some((m) => m.includes('老板')))
      if (rejectReview) {
        res.writeHead(503)
        res.end()
        return
      }
      const finish = () =>
        send({
          summary: '把解释换成动作。',
          changes: [
            { shot: 1, reason: '用可见动作说明父亲想躲开。', fields: { action: '爸爸把椅子挪到相机背后。' } },
          ],
          notes: [{ shot: 2, message: '核对相框里父亲的位置。' }],
        })
      if (holdReview) {
        holdReview = false
        pending = finish
        return
      }
      return finish()
    }
    posts.push('edit')
    assert.ok(user.shots.length === 3)
    if (user.instruction.includes('两镜')) {
      return send({
        summary: '调整两处动作。',
        changes: [
          { shot: 1, reason: '让摆椅子更具体。', fields: { action: '女儿把两把椅子对齐。' } },
          { shot: 2, reason: '让快门声提前入场。', fields: { action: '快门响了一声。' } },
        ],
        notes: [],
      })
    }
    const shot = user.instruction.includes('非法') ? 3 : 2
    const action = user.instruction.includes('冲突') ? '爸爸按住相框。' : '女儿按下三秒倒计时。'
    return send({
      summary: '调整中段节奏。',
      changes: [{ shot, reason: '省掉重复动作。', fields: { action, videoPrompt: '特写快门按钮被按下。' } }],
      notes: [],
    })
  }
  return {
    posts,
    handle,
    finish() {
      assert.equal(typeof pending, 'function')
      const finish = pending
      pending = undefined
      finish()
    },
    holdNextReview() {
      pending = undefined
      holdReview = true
    },
    failReview() {
      rejectReview = true
    },
  }
}

async function openWizard(page) {
  await button(page, '剧本').click()
  const entry = button(page, '一句话写一集')
  if (!(await entry.isVisible()) && (await button(page, '新建与切换剧本').isVisible()))
    await button(page, '新建与切换剧本').click()
  await entry.click()
  return page.getByRole('dialog', { name: '一句话写一集' })
}

export async function exerciseEpisode({ page, base, fixture, restart, data, shot }) {
  await page.evaluate(
    (base) =>
      window.studio.saveWriter({
        id: '@new',
        name: '短剧验收',
        base,
        model: 'episode-writer',
        key: 'episode-fixture-key',
        activate: true,
      }),
    base,
  )
  await page.reload()
  let wizard = await openWizard(page)
  assert.equal(await wizard.getByLabel('目标片长').inputValue(), '60')
  await wizard.getByLabel('这集想讲什么？').fill(brief)
  await button(wizard, '先看故事').dblclick()
  await wizard.getByRole('heading', { name: title }).waitFor()
  assert.deepEqual(fixture.posts, ['plan'])
  await wizard.getByLabel('想调整哪里？').fill('让爸爸嘴硬一点，保留最后坐下的动作。')
  await button(wizard, '按意见改故事').click()
  await wizard.getByRole('heading', { name: revisedTitle }).waitFor()
  const draft = (await call(page, 'list_episode_drafts')).find((d) => d.outline.title === revisedTitle)
  assert.equal(draft.revision, 2)
  assert.equal(
    draft.outline.beats.reduce((v, b) => v + b.seconds, 0),
    60,
  )
  await wizard.locator('summary').filter({ hasText: '角色与故事节奏' }).click()
  const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 720 })
    assert.ok(
      await wizard.evaluate((el) =>
        [el, ...el.querySelectorAll('.episode-composer,fieldset')].every(
          (area) => area.scrollWidth <= area.clientWidth + 2,
        ),
      ),
      'Episode outline width ' + width,
    )
  }
  await page.setViewportSize(originalSize)
  await shot('短剧故事', wizard)
  await button(wizard, '关闭').click()
  page = await restart()
  wizard = await openWizard(page)
  await wizard.locator('summary').filter({ hasText: '继续已保存的故事' }).click()
  await wizard.getByRole('button', { name: revisedTitle + ' · 60 秒' }).click()
  await button(wizard, '采用故事并生成分镜').dblclick()
  await page.getByRole('heading', { name: '正在审阅短剧分镜' }).waitFor()
  const target = await page.evaluate(async () => {
    const { id, model, base } = (await window.studio.settings()).writer
    return { id, model, base }
  })
  const same = await call(page, 'start_episode_run', { draftId: draft.id, revision: draft.revision, target })
  assert.equal(same.id, draft.id)
  fixture.finish()
  await page.getByRole('heading', { name: revisedTitle, exact: true }).waitFor()
  const script = (await call(page, 'list_scripts')).find((s) => s.id === draft.id)
  assert.equal(script.episode.reviewed, true)
  assert.equal(script.scenes[0].action, '爸爸把椅子挪到相机背后。')
  assert.equal(
    script.scenes.reduce((n, s) => n + s.seconds, 0),
    60,
  )
  const notes = await call(page, 'episode_checks', { scriptId: script.id })
  assert.ok(notes.some((n) => checkNumber(script, n.sceneId) === 2 && n.message.includes('说话人')))
  assert.deepEqual(fixture.posts, ['plan', 'plan', 'board', 'review'])
  assert.ok(!(await call(page, 'list_episode_drafts')).some((d) => d.id === script.id))
  assert.equal(
    (await call(page, 'start_episode_run', { draftId: draft.id, revision: 2, target })).id,
    script.id,
  )
  const read = async () => (await call(page, 'list_scripts')).find((s) => s.id === script.id)
  const ending = script.scenes[2],
    job = randomUUID().replaceAll('-', '')
  const filename = 'episode-test-final.png'
  await writeFile(
    path.join(data, '作品', filename),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQqHkGAAJaAYvrcg4EAAAAAElFTkSuQmCC',
      'base64',
    ),
  )
  await writeFile(
    path.join(data, 'tasks', job + '.json'),
    JSON.stringify({
      Id: job,
      Status: 'done',
      ProtocolId: 'openai-image',
      CreatedUtc: new Date().toISOString(),
      FileName: filename,
      Model: 'test',
      ProfileId: 'test',
      Shot: { scriptId: script.id, sceneId: ending.id },
    }),
  )
  await call(page, 'set_final', { scriptId: script.id, sceneId: ending.id, kind: 'image', jobId: job })
  const voice = await call(page, 'scene_voice', { scriptId: script.id, sceneId: script.scenes[0].id })
  await call(page, 'change_scene_voice', {
    scriptId: script.id,
    sceneId: script.scenes[0].id,
    change: { type: 'role', cueId: voice.cues[0].id, role: '女儿', voice: 'qa-voice' },
  })
  page = await restart()
  await button(page, '剧本').click()
  if (!(await page.getByRole('heading', { name: revisedTitle }).isVisible()))
    await page.locator('.script-history').getByText(revisedTitle, { exact: true }).click()
  await button(page, '局部改稿').click()
  const edit = page.getByRole('dialog', { name: '局部改稿' })
  await edit.locator('summary').filter({ hasText: '可修改的镜头' }).click()
  assert.ok(await edit.getByLabel('允许改第 3 镜').isDisabled())
  await edit.getByLabel('允许改第 1 镜').uncheck()
  await edit.getByLabel('你想怎么改？').fill('非法触碰定稿')
  await button(edit, '预览修改').click()
  await edit.getByRole('alert').filter({ hasText: '受保护' }).waitFor()
  await edit.getByLabel('你想怎么改？').fill('照顾结尾，只加快中段。')
  await button(edit, '预览修改').click()
  await edit.getByText('女儿按下三秒倒计时。', { exact: true }).waitFor()
  assert.equal((await read()).scenes[1].action, '手入镜')
  await edit.getByLabel('采用第 2 镜').uncheck()
  assert.ok(await button(edit, '采用选中修改').isDisabled())
  await edit.getByLabel('采用第 2 镜').check()
  await shot('短剧局部改稿', edit)
  await button(edit, '采用选中修改').click()
  await edit.waitFor({ state: 'hidden' })
  const after = await read()
  assert.deepEqual(after.scenes[2], ending)
  assert.deepEqual(after.scenes[0], script.scenes[0])
  assert.equal(after.scenes[1].id, script.scenes[1].id)
  assert.equal(after.scenes[1].action, '女儿按下三秒倒计时。')
  assert.equal(after.finals[ending.id].image, job)
  assert.equal(after.dubbing.voices['女儿'], 'qa-voice')
  await button(page, '局部改稿').click()
  await edit.getByLabel('你想怎么改？').fill('两镜都给我一些动作建议。')
  await button(edit, '预览修改').click()
  await edit.getByLabel('采用第 2 镜').uncheck()
  await button(edit, '采用选中修改').click()
  await edit.waitFor({ state: 'hidden' })
  const partial = await read()
  assert.equal(partial.scenes[0].action, '女儿把两把椅子对齐。')
  assert.deepEqual(partial.scenes[1], after.scenes[1])
  assert.deepEqual(partial.scenes[2], ending)
  const preview = await call(page, 'preview_episode_revision', {
    scriptId: script.id,
    target,
    instruction: '冲突检查',
    sceneIds: [script.scenes[1].id],
  })
  await page.evaluate(
    (s) =>
      window.studio.editScript(s.id, {
        title: s.title,
        scenes: s.scenes.map((sc, i) => (i === 0 ? { ...sc, action: '手工修改过。' } : sc)),
      }),
    partial,
  )
  await assert.rejects(
    call(page, 'apply_episode_revision', { proposal: preview, sceneIds: [script.scenes[1].id] }),
    /变化/,
  )
  const archive = await call(page, 'export_project', { id: script.id })
  const restored = await call(page, 'import_project', { path: archive, commit: true })
  const copy = (await call(page, 'list_scripts')).find((s) => s.id === restored.id)
  assert.deepEqual(copy.episode, (await read()).episode)
  assert.deepEqual(
    copy.scenes.map((s) => s.seconds),
    after.scenes.map((s) => s.seconds),
  )
  await button(page.locator('.shot-list > li').first(), '用于视频').click()
  await page.getByLabel('生成服务', { exact: true }).selectOption('@site')
  await page.getByLabel('官网模板').selectOption({ index: 0 })
  const duration = page
    .locator('aside.settings')
    .getByLabel(/时长.*秒/)
    .first()
  assert.equal(Number(await duration.inputValue()), script.scenes[0].seconds)
  await duration.selectOption('6')
  await button(page, '剧本').click()
  await button(page.locator('.shot-list > li').first(), '用于视频').click()
  assert.equal(Number(await duration.inputValue()), 6)
  await button(page, '剧本').click()
  await button(page.locator('.shot-list > li').nth(2), '用定稿图生视频').click()
  await page.getByText('分镜计划 '+ending.seconds+' 秒 · 当前时长按所选模型设置',{exact:true}).waitFor()
  const startTestEpisode = async (idea, seconds) => {
    const d = await call(page, 'plan_episode', {
      input: { id: randomUUID().replaceAll('-', ''), revision: 0, brief: idea, seconds },
      target,
    })
    await call(page, 'start_episode_run', { draftId: d.id, revision: d.revision, target })
    return d
  }
  fixture.holdNextReview()
  const reviewsBefore = fixture.posts.filter((v) => v === 'review').length
  const interrupted = await startTestEpisode('保存后从分镜处继续。', 30)
  await waitForValue(
    () => fixture.posts.filter((v) => v === 'review').length > reviewsBefore,
    'start review before exit',
  )
  assert.ok((await call(page, 'list_episode_drafts')).find((d) => d.id === interrupted.id)?.hasBoard)
  const boards = fixture.posts.filter((v) => v === 'board').length
  page = await restart()
  const stopped = await page.evaluate(
    async (id) => (await window.studio.state()).scriptRuns.find((r) => r.id === id),
    interrupted.id,
  )
  assert.equal(stopped.status, 'interrupted')
  await call(page, 'start_episode_run', { draftId: interrupted.id, revision: interrupted.revision, target })
  const recovered = await waitForValue(
    async () => (await call(page, 'list_scripts')).find((s) => s.id === interrupted.id),
    'resume saved board review',
  )
  assert.ok(recovered.episode.reviewed)
  assert.equal(fixture.posts.filter((v) => v === 'board').length, boards)
  fixture.failReview()
  const other = await startTestEpisode('另一种结尾。', 30)
  const fallback = await waitForValue(
    async () => (await call(page, 'list_scripts')).find((s) => s.id === other.id),
    'save usable episode after review failure',
  )
  assert.equal(fallback.episode.reviewed, false)
  assert.equal(fallback.scenes.length, 3)
  console.log(
    'Episode writing passed: outline feedback/restart, exact timing, selective and protected edits, stale proposals, voice and finals, archive restore, video defaults, interrupted review resume without another board request, and failed review recovery.',
  )
}
