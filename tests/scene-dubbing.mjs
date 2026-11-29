import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { waitForValue } from './wait-for-value.mjs'

const title = '配音验收 · 雨后'
const id = () => randomUUID().replaceAll('-', '')
const button = (root, name) => root.getByRole('button', { name, exact: true })
const call = (page, op, args) =>
  page.evaluate(([op, args]) => window.__TAURI_INTERNALS__.invoke(op, args), [op, args])
const ffmpeg = (...args) =>
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { windowsHide: true })
const sine = (hz, seconds) => [
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=' + hz + ':duration=' + seconds + ':sample_rate=48000',
]

async function prepare(data, temp) {
  for (const name of ['作品', 'tasks', '剧本']) await mkdir(path.join(data, name), { recursive: true })
  const story = id(),
    scenes = [id(), id()],
    jobs = [id(), id()]
  const movie = path.join(data, '作品', 'dubbing-tone.mp4')
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'color=c=navy:size=160x90:rate=30:duration=2',
    ...sine(300, 2),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    movie,
  )
  for (const [i, key] of jobs.entries()) {
    const job = {
      Id: key,
      CreatedUtc: new Date().toISOString(),
      Status: 'done',
      FileName: path.basename(movie),
      ProtocolId: 'ark-video',
      ProfileId: 'test',
      ProfileName: '本机测试',
      Model: 'test',
      Size: '16:9',
      Seconds: 2,
      Prompt: '雨后',
      Settings: { mode: 't2v', generate_audio: true },
      Shot: { scriptId: story, sceneId: scenes[i] },
    }
    await writeFile(path.join(data, 'tasks', key + '.json'), JSON.stringify(job))
  }
  const script = {
    id: story,
    title,
    brief: '',
    model: '手工分镜',
    created: Date.now(),
    scenes: scenes.map((key, i) => ({
      id: key,
      heading: ['出门', '街角'][i],
      action: '雨停了',
      imagePrompt: '蓝',
      videoPrompt: '街灯',
      dialogue: ['小雨：周六上线。请留意！', '小雨：到了。'][i],
    })),
    finals: Object.fromEntries(scenes.map((key, i) => [key, { video: jobs[i] }])),
  }
  await writeFile(path.join(data, '剧本', story + '.json'), JSON.stringify(script))
  const wav = path.join(temp, '用户录音.wav'),
    mp3 = path.join(temp, '街角录音.mp3')
  ffmpeg(...sine(1250, 0.5), wav)
  ffmpeg(...sine(1050, 2.8), '-c:a', 'libmp3lame', mp3)
  const arkSound = path.join(temp, '方舟参考.mp3'),
    longSound = path.join(temp, '长参考.wav')
  await copyFile(mp3, arkSound)
  ffmpeg(...sine(450, 16), longSound)
  return { story, scenes, jobs, movie, wav, mp3, arkSound, longSound }
}

async function localServices(f) {
  const speech = [],
    ark = [],
    errors = []
  const sounds = new Map()
  for (const [name, hz] of [
    ['周六上线。', 600],
    ['周日上线。', 800],
    ['请留意！', 900],
  ]) {
    sounds.set(name, ffmpeg(...sine(hz, 0.52), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'))
  }
  sounds.set(
    '到了。',
    process.env.MOBIUS_TEST_ZH_WAV
      ? await readFile(process.env.MOBIUS_TEST_ZH_WAV)
      : sounds.get('周六上线。'),
  )
  const movie = await readFile(f.movie)
  let failNext = false
  const server = createServer(async (req, res) => {
    const json = (value) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(value))
    }
    try {
      const parts = []
      for await (const part of req) parts.push(part)
      if (req.url === '/v1/audio/speech' && req.method === 'POST') {
        assert.equal(req.headers.authorization, 'Bearer fixture-speech-key')
        const body = JSON.parse(Buffer.concat(parts))
        speech.push(body)
        if (failNext) {
          failNext = false
          res.writeHead(503)
          res.end()
          return
        }
        assert.equal(body.model, 'test-zh')
        assert.equal(body.voice, 'yuxia')
        assert.equal(body.response_format, 'wav')
        assert.ok(sounds.has(body.input), body.input)
        res.writeHead(200, { 'content-type': 'audio/wav' })
        res.end(sounds.get(body.input))
      } else if (req.url === '/v1/contents/generations/tasks' && req.method === 'POST') {
        assert.equal(req.headers.authorization, 'Bearer fixture-ark-key')
        ark.push(JSON.parse(Buffer.concat(parts)))
        json({ id: 'local-' + ark.length })
      } else if (req.url.startsWith('/v1/contents/generations/tasks/local-')) {
        json({
          status: 'succeeded',
          content: { video_url: 'http://127.0.0.1:' + server.address().port + '/movie.mp4' },
        })
      } else if (req.url === '/movie.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        res.end(movie)
      } else {
        throw Error('Unexpected fixture request ' + req.method + ' ' + req.url)
      }
    } catch (e) {
      errors.push(String(e))
      res.writeHead(500)
      res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    base: 'http://127.0.0.1:' + server.address().port + '/v1',
    speech,
    ark,
    errors,
    fail: () => {
      failNext = true
    },
    close: async () => {
      const stopped = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await stopped
    },
  }
}

async function chooseScript(page) {
  await button(page, '剧本').click()
  if (!(await page.getByRole('heading', { name: title, exact: true }).isVisible())) {
    const entry = page.locator('.script-history').getByText(title, { exact: true })
    const history = button(page, '新建与切换剧本')
    if (!(await entry.isVisible()) && (await history.isVisible())) await history.click()
    await entry.click()
  }
}
async function sceneDialog(page, i) {
  await button(page.locator('.shot-list > li').nth(i), '生成配音').click()
  return page.getByRole('dialog', { name: '分镜配音' })
}
const readScript = async (page, scriptId) => (await call(page, 'list_scripts')).find((s) => s.id === scriptId)
const line = (dialog, text) => dialog.locator('.dub-cue').filter({ hasText: text })

async function supplyPicker(page, file, expectedKind, expectedMultiple) {
  // Supply a real native file token while keeping the release's modal picker unattended.
  await page.evaluate(
    async ([file, expectedKind, expectedMultiple]) => {
      const item = await window.studio.drop('audio', [file])
      const previous = window.studio.pick
      window.studio.pick = async (kind, multiple) => {
        window.studio.pick = previous
        if (kind !== expectedKind || multiple !== expectedMultiple) throw Error('Wrong audio picker')
        return item
      }
    },
    [file, expectedKind, expectedMultiple],
  )
}

async function importFromPicker(page, dialog, file) {
  await supplyPicker(page, file, 'dubbing', false)
  await button(dialog, '导入 WAV / MP3').click()
  await dialog.getByText('已导入 ' + path.basename(file), { exact: false }).waitFor()
}

async function setRange(slider, value) {
  await slider.evaluate((input, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
}

// A projection onto the original and recorded tones distinguishes the two tracks after AAC encoding.
function levels(file, from, tones) {
  const raw = ffmpeg('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1')
  const start = Math.round(from * 8000),
    count = 1200
  assert.ok(raw.length >= 2 * (start + count))
  return tones.map((hz) => {
    let real = 0,
      imag = 0
    for (let i = 0; i < count; i++) {
      const sample = raw.readInt16LE((start + i) * 2) / 32768,
        angle = (2 * Math.PI * hz * i) / 8000
      real += sample * Math.cos(angle)
      imag += sample * Math.sin(angle)
    }
    return (2 * Math.hypot(real, imag)) / count
  })
}

async function exerciseArk(page, mock, done, f) {
  const models = [
    'doubao-seedance-2-5-260628',
    'doubao-seedance-2-5-flash-261115',
    'seedance-2-0',
    'ep-123456',
  ]
  const profileId = await page.evaluate((input) => window.studio.save(input), {
    name: '方舟有声验收',
    protocol: 'ark-video',
    model: models[0],
    models,
    key: 'fixture-ark-key',
    base: mock.base,
    controls: { sizes: [], seconds: [], ratios: [], resolutions: [], customSize: true },
  })
  const assets = await page.evaluate(async () =>
    Promise.all(
      Array.from({ length: 11 }, (_, i) =>
        window.studio.link('audio', 'https://example.invalid/voice-' + i + '.wav'),
      ),
    ),
  )
  const start = (model, n, settings, references = assets.slice(0, n)) =>
    page.evaluate((input) => window.studio.start(input), {
      kind: 'video',
      profileId,
      model,
      template: '',
      prompt: '配音验收',
      size: '9:16',
      seconds: 5,
      priority: 0,
      assets: references,
      config: { mode: 'reference', ...settings },
    })
  for (const [model, n] of [
    [models[0], 11],
    [models[1], 6],
    [models[2], 1],
    [models[3], 1],
  ])
    await assert.rejects(start(model, n, {}))
  const [short, long] = await page.evaluate(
    (paths) => window.studio.drop('audio', paths),
    [f.wav, f.longSound],
  )
  await assert.rejects(start(models[0], 1, {}, [short]), /时长要求/)
  await assert.rejects(start(models[1], 2, {}, [long, long]), /时长要求/)
  assert.equal(mock.ark.length, 0)
  for (const [model, n, settings, want] of [
    [models[0], 10, { generate_audio: false }, false],
    [models[1], 5, {}, true],
    [models[3], 2, { ark_family: '2.5', generate_audio: true }, true],
  ]) {
    await done(await start(model, n, settings))
    const body = mock.ark.at(-1)
    assert.equal(body.model, model)
    assert.equal(body.generate_audio, want)
    assert.deepEqual(
      body.content.slice(1).map((v) => [v.role, v.audio_url.url]),
      Array.from({ length: n }, (_, i) => ['reference_audio', 'https://example.invalid/voice-' + i + '.wav']),
    )
  }
  await button(page, '创作台').click()
  await button(page, '视频').click()
  await page.getByLabel('生成服务', { exact: true }).selectOption(profileId)
  const modelPicker = page.getByLabel('生成模型', { exact: true })
  await modelPicker.selectOption({ label: models[1] })
  await page.getByLabel('创作方式', { exact: true }).selectOption('reference')
  const audioSlot = page.locator('.slot[data-slot="audio"]')
  await audioSlot.getByText('0/5', { exact: true }).waitFor()
  const videoSlot = page.locator('.slot[data-slot="video"]')
  assert.equal(await videoSlot.getByRole('button', { name: /选择本地文件/ }).count(), 0)
  assert.ok(await button(videoSlot, '使用链接').isEnabled())
  await modelPicker.selectOption({ label: models[3] })
  await page.getByLabel('方舟模型版本').selectOption('2.5')
  await audioSlot.getByText('0/10', { exact: true }).waitFor()
  await page.getByRole('checkbox', { name: '生成同步音频' }).uncheck()
  await supplyPicker(page, f.arkSound, 'audio', true)
  await audioSlot.getByRole('button', { name: /选择本地文件/ }).click()
  await audioSlot.getByText('1/10', { exact: true }).waitFor()
  await page.getByLabel('生成前优化', { exact: true }).selectOption('')
  const prompt = '创作台纯音频实测'
  await page.locator('#prompt').fill(prompt)
  await button(page, '生成视频').click()
  const started = await waitForValue(async () => {
    const error = page.locator('aside.settings [role="alert"]').filter({ visible: true }).first()
    if (await error.isVisible()) throw Error(await error.innerText())
    return page.evaluate(async needle => (await window.studio.state()).jobs.find(j => j.prompt === needle)?.id, prompt)
  }, prompt)
  await done(started)
  assert.equal(mock.ark.length, 4)
  const last = mock.ark.at(-1)
  assert.equal(last.model, models[3])
  assert.equal(last.generate_audio, false)
  assert.equal(last.content[1].role, 'reference_audio')
  assert.equal(
    last.content[1].audio_url.url,
    'data:audio/mp3;base64,' + (await readFile(f.arkSound)).toString('base64'),
  )
}

export async function exerciseDubbing({ data, temp, open, restart, done }) {
  const f = await prepare(data, temp),
    mock = await localServices(f)
  const args = (i) => ({ scriptId: f.story, sceneId: f.scenes[i] })
  try {
    let page = await open()
    await button(page, '设置').click()
    await button(page, '配音服务').click()
    await page.getByLabel('语音服务根地址').fill(mock.base)
    await page.getByLabel('语音模型 ID').fill('test-zh')
    await page.getByLabel('默认音色 ID').fill('default-zh')
    await page.getByLabel('语音服务 API Key').fill('fixture-speech-key')
    await button(page, '保存配音服务').click()
    await page.getByText('配音服务已保存。', { exact: true }).waitFor()
    await chooseScript(page)
    let dialog = await sceneDialog(page, 0)
    await line(dialog, '周六上线。').waitFor()
    const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    for (const width of [320, 768]) {
      await page.setViewportSize({ width, height: 720 })
      assert.ok(
        await dialog.evaluate((el) =>
          [el, ...el.querySelectorAll('fieldset,.dialog-body')].every(
            (area) => area.scrollWidth <= area.clientWidth + 2,
          ),
        ),
        'Dubbing dialog width ' + width,
      )
    }
    await page.setViewportSize(originalSize)
    await line(dialog, '周六上线。').getByLabel('角色音色 ID').fill('yuxia')
    await button(line(dialog, '周六上线。'), '保存角色音色').click()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.dub-cue input[list$="-voices"]')].every((i) => i.value === 'yuxia'),
    )
    for (const sentence of ['周六上线。', '请留意！']) {
      const row = line(dialog, sentence)
      await button(row, '生成这一句').click()
      await button(row, '试听这一句').waitFor()
    }
    const info = await call(page, 'scene_voice', args(0))
    const original = (await readScript(page, f.story)).dubbing.shots[f.scenes[0]]
    assert.equal(original.source, 'lines')
    const retained = original.takes[info.cues[1].id]
    await button(line(dialog, '请留意！'), '试听这一句').click()
    await page.waitForFunction(() => document.querySelector('.dubbing-panel audio')?.readyState >= 2)
    await dialog.getByLabel('本镜台词').fill('小雨：周日上线。请留意！')
    await button(dialog, '保存台词').click()
    await button(line(dialog, '周日上线。'), '生成这一句').waitFor()
    assert.deepEqual((await readScript(page, f.story)).dubbing.shots[f.scenes[0]].takes, {
      [info.cues[1].id]: retained,
    })
    const partial = await call(page, 'deliver_film', { scriptId: f.story, combine: false })
    assert.match(
      await readFile(path.join(partial, '缺片清单.tsv'), 'utf8'),
      /001\t出门\t配音\t第 1 段尚未配音/,
    )
    await assert.rejects(call(page, 'deliver_film', { scriptId: f.story, combine: true }), /第 1 段尚未配音/)
    await button(line(dialog, '周日上线。'), '生成这一句').click()
    await button(line(dialog, '周日上线。'), '试听这一句').waitFor()
    assert.deepEqual(
      mock.speech.map((s) => s.input),
      ['周六上线。', '请留意！', '周日上线。'],
    )
    mock.fail()
    await button(line(dialog, '请留意！'), '重做这一句').click()
    await dialog.getByText(/HTTP 503/).waitFor()
    assert.deepEqual(
      (await readScript(page, f.story)).dubbing.shots[f.scenes[0]].takes[info.cues[1].id],
      retained,
    )
    await setRange(dialog.getByLabel('原声音量', { exact: true }), 25)
    await setRange(dialog.getByLabel('配音音量', { exact: true }), 75)
    await button(dialog, '应用音量').click()
    await button(dialog, '应用音量').waitFor({ state: 'hidden' })
    await button(dialog, '关闭').click()
    dialog = await sceneDialog(page, 1)
    assert.equal(await line(dialog, '到了。').getByLabel('角色音色 ID').inputValue(), 'yuxia')
    await importFromPicker(page, dialog, f.wav)
    await importFromPicker(page, dialog, f.mp3)
    await unlink(f.mp3)
    await button(line(dialog, '到了。'), '生成这一句').click()
    await button(line(dialog, '到了。'), '试听这一句').click()
    await page.waitForFunction(() => document.querySelector('.dubbing-panel audio')?.readyState >= 2)
    assert.equal(await dialog.getByLabel('配音来源').inputValue(), 'imported')
    await button(dialog, '试听本镜配音').click()
    await page.waitForFunction(() => document.querySelector('.dubbing-panel audio')?.duration > 2.7)
    await button(dialog, '关闭').click()
    await button(page, '整片预览与交付').click()
    const film = page.getByRole('dialog', { name: '整片预览与交付' })
    await film.getByText('总时长 4.00 秒', { exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('video.film-player')?.readyState >= 2)
    const preview = await call(page, 'preview_scene_mix', { ...args(0), jobId: f.jobs[0] })
    const [nativeOriginal, nativeDub] = levels(preview.location, 0.18, [300, 800])
    assert.ok(
      nativeOriginal > 0.012 && nativeDub / nativeOriginal > 2.5 && nativeDub / nativeOriginal < 3.5,
      'Expected 25% original and 75% recorded, decoded ' + [nativeOriginal, nativeDub],
    )
    const atSecond = film.getByRole('button', { name: /街角 ·/ })
    await atSecond.click()
    const keep = film.getByRole('checkbox', { name: '第 2 镜保留原声' })
    await keep.focus()
    await keep.press('Space')
    await film.getByText(/成片在镜尾截断/).waitFor()
    await page.waitForFunction(() => document.querySelector('video.film-player')?.readyState >= 2)
    await film.locator('video').evaluate((v) => {
      v.currentTime = 1.5
    })
    await page.waitForFunction(
      () => Math.abs(document.querySelector('video.film-player').currentTime - 1.5) < 0.1,
    )
    await button(film, '合成 MP4').click()
    const result = film.getByRole('status').filter({ hasText: /已导出.*至 / })
    await result.waitFor()
    const dir = (await result.innerText()).split('至 ').at(-1),
      mp4 = path.join(dir, '整片.mp4')
    const files = await readdir(dir)
    for (const name of ['配音清单.tsv', '001-配音-01.wav', '001-配音-02.wav', '001-配音.wav', '002-配音.wav'])
      assert.ok(files.includes(name), name)
    assert.match(
      await readFile(path.join(dir, '配音清单.tsv'), 'utf8'),
      /小雨\t周日上线。\t001-配音-01.wav\t25\t75/,
    )
    const [outOriginal, outDub] = levels(mp4, 0.18, [300, 800])
    assert.ok(Math.abs(outOriginal - nativeOriginal) < 0.006 && Math.abs(outDub - nativeDub) < 0.009)
    const [afterLine, residual] = levels(mp4, 1.5, [300, 800])
    assert.ok(afterLine > 0.015 && residual < 0.002)
    const [muted, imported] = levels(mp4, 3.55, [300, 1050])
    assert.ok(muted < 0.002 && imported > 0.06)
    const duration = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4],
      { encoding: 'utf8', windowsHide: true },
    )
    assert.ok(Math.abs(Number(duration) - 4) < 0.08)
    const packets = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'a:0',
          '-show_packets',
          '-show_entries',
          'packet=pts',
          '-of',
          'json',
          mp4,
        ],
        { encoding: 'utf8', windowsHide: true },
      ),
    ).packets
    assert.ok(
      packets.length > 180 && packets.slice(1).every((p, i) => p.pts - packets[i].pts === 1024),
      'AAC packet timestamps must remain continuous across the cut',
    )
    await button(film, '第 2 镜配音').click()
    dialog = page.getByRole('dialog', { name: '分镜配音' })
    assert.equal(await dialog.getByLabel('配音来源').inputValue(), 'imported')
    await button(dialog, '关闭').click()
    await button(film, '关闭').click()
    const originalDubs = (await readScript(page, f.story)).dubbing
    const archive = await call(page, 'export_project', { id: f.story })
    const expectedFile = path.join(data, '参考素材', originalDubs.shots[f.scenes[1]].imported.file)
    const expectedBytes = await readFile(expectedFile)
    await unlink(expectedFile)
    const restored = await call(page, 'import_project', { path: archive, commit: true })
    const other = await readScript(page, restored.id)
    assert.notEqual(other.id, f.story)
    assert.deepEqual(other.dubbing.voices, originalDubs.voices)
    for (const [i, scene] of other.scenes.entries())
      assert.deepEqual(other.dubbing.shots[scene.id], originalDubs.shots[f.scenes[i]])
    assert.deepEqual(await readFile(expectedFile), expectedBytes)
    page = await restart()
    assert.deepEqual((await readScript(page, f.story)).dubbing, originalDubs)
    const saved = await call(page, 'speech_settings')
    assert.ok(saved.hasKey && saved.configured && !JSON.stringify(saved).includes('fixture-speech-key'))
    assert.equal(mock.speech.length, 5)
    await exerciseArk(page, mock, done, f)
    assert.deepEqual(mock.errors, [])
    console.log(
      'Scene audio passed: Ark 2.5/Flash/endpoint HTTP payloads, WAV/MP3 import, role reuse, single-line regeneration, failure recovery, backup restore, and decoded preview/film levels.',
    )
  } finally {
    await mock.close()
  }
}
