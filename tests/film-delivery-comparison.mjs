import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { windowsHide: true })
const id = () => randomUUID().replaceAll('-', '')
const title = '交付回归：两镜'
const button = (root, name) => root.getByRole('button', { name, exact: true })
const call = (page, operation, args) => page.evaluate(([op, input]) => window.__TAURI_INTERNALS__.invoke(op, input), [operation, args])

async function fixture(data) {
  const directory = path.join(data, '作品')
  for (const name of ['作品', 'tasks', '剧本', '参考素材']) await mkdir(path.join(data, name), {recursive:true})
  const story = id(), scenes = [id(), id()], videos = [id(), id()], images = [id(), id()]
  const refs = []
  for (const color of ['red', 'blue']) {
    const name = color + '-film-test.png'
    const relative = '参考素材/' + name
    ffmpeg('-f', 'lavfi', '-i', 'color=c=' + color + ':s=32x32', '-frames:v', '1', path.join(data, relative))
    await copyFile(path.join(data, relative), path.join(directory, name))
    refs.push({Kind:'image', Name:'参考.png', Path:relative})
  }
  const file = 'film-test-tone.mp4'
  const frame = 'color=c=red:s=160x90:r=30:d=1,drawbox=x=0:y=0:w=30:h=ih:color=blue:t=fill,drawbox=x=130:y=0:w=30:h=ih:color=green:t=fill'
  // A trailing audio packet must not lengthen the picture timeline on any encoder version.
  ffmpeg('-f', 'lavfi', '-i', frame, '-f', 'lavfi', '-i',
    'sine=frequency=440:sample_rate=48000:duration=1.04', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(directory, file))
  const save = (folder, key, value) => writeFile(path.join(data, folder, key + '.json'), JSON.stringify(value))
  const common = {ProfileName:'测试', Status:'done', CreatedUtc:new Date().toISOString()}
  for (const [i, sceneId] of scenes.entries()) {
    const Shot = {scriptId:story, sceneId}
    await save('tasks', videos[i], {...common, Id:videos[i], Shot, ProtocolId:'rh-video', ProfileId:'@site',
      Model:'film-test', Prompt:'交付回归视频', Size:'9:16', Seconds:1, FileName:file,
      SiteOptions:{Config:{mode:'first_last',ratio:'9:16',generate_audio:false}, Assets:i ? [...refs].reverse() : refs}})
    await save('tasks', images[i], {...common, Id:images[i], Shot, ProtocolId:'openai-image', ProfileId:'fixture',
      Model:'image-test', Prompt:'交付回归图片', Size:'32x32', Settings:{mode:'i2i'}, Reference:refs[0].Path,
      Assets:[refs[i], {Kind:'image', Name:'链接', Path:'https://example.invalid/ref.png?token=test-only'},
        {Kind:'image', Name:'旧参考.png', Path:'参考素材/absent.png'}],
      ...(i === 0 ? {Mask:{...refs[0],Name:'局部.png'}} : {}), FileName:path.basename(refs[i].Path)})
  }
  // No film field: projects created before this release must acquire working defaults.
  await save('剧本', story, {id:story, created:Date.now(), model:'手工分镜', title, brief:'',
    scenes:scenes.map((key,i)=>({id:key,heading:'验收镜头'+(i+1),action:'测试',dialogue:'保留台词'+(i+1),imagePrompt:'图',videoPrompt:'视频'})),
    finals:{[scenes[0]]:{video:videos[0],image:images[0]}}})
  return { story, scenes, videos, images, original:path.join(directory,file) }
}

async function openFilm(page) {
  await button(page, '剧本').click()
  if (!await page.getByRole('heading', {name:title, exact:true}).isVisible()) {
    const entry = page.locator('.script-history').getByText(title, {exact:true})
    if (!await entry.isVisible() && await button(page, '新建与切换剧本').isVisible()) await button(page, '新建与切换剧本').click()
    await entry.click()
  }
  await button(page, '整片预览与交付').click()
  return page.getByRole('dialog', {name:'整片预览与交付'})
}

async function exportFrom(dialog, name) {
  await button(dialog, name).click()
  const result = dialog.getByRole('status').filter({hasText:/已导出.*至 /})
  await result.waitFor()
  return (await result.innerText()).split('至 ').at(-1)
}

async function checkDialogWidths(page, dialog) {
  const original = await page.evaluate(() => ({width:innerWidth, height:innerHeight}))
  try {
    for (const width of [320,768,1024,1440]) {
      await page.setViewportSize({width,height:720})
      const fits = await dialog.evaluate(el => [el,...el.querySelectorAll('.project-tools, .dialog-body')].every(
        area => area.scrollWidth <= area.clientWidth + 2) && el.getBoundingClientRect().width <= innerWidth + 1)
      assert.ok(fits, 'Dialog must fit a ' + width + ' pixel window')
    }
  } finally { await page.setViewportSize(original) }
}

function inspectFilm(file, width, height, withAudio) {
  const streams = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_entries','stream=codec_type,width,height,duration','-of','json',file],
    {encoding:'utf8',windowsHide:true})).streams
  assert.deepEqual(streams.map(s=>s.codec_type).sort(), withAudio ? ['audio','video'] : ['video'])
  const video = streams.find(s=>s.codec_type==='video')
  assert.deepEqual([video.width,video.height],[width,height])
  assert.ok(Math.abs(+video.duration - 2) < 0.1)
  const rgb = ffmpeg('-i',file,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1')
  const red = (x,y) => rgb[(width*y+x)*3]
  assert.ok(red(width/2,height/2) > 180, 'The center retains the red picture')
  if (width === height) assert.ok(red(3,height/2)>180 && red(width-4,height/2)>180, 'Center crop removes both side bars')
  return red(width/2,3)
}

async function compare(page, prompt) {
  await button(page,'作品库').click()
  await page.getByLabel('搜索作品').fill(prompt)
  await button(page,'对比作品').click()
  const choices = page.getByRole('checkbox',{name:'选择对比作品 '+prompt,exact:true})
  assert.equal(await choices.count(),2)
  await choices.nth(0).check()
  await choices.nth(1).check()
  await button(page,'开始对比（2/2）').click()
  const dialog = page.getByRole('dialog',{name:'作品对比'})
  const inputs = dialog.getByRole('table',{name:'输入素材对比'})
  await inputs.waitFor()
  return {dialog, inputs}
}

export async function exerciseFilmDelivery({data, open, restart}) {
  const f = await fixture(data)
  let page = await open()
  let film = await openFilm(page)
  await checkDialogWidths(page,film)
  assert.equal(await button(film,'合成 MP4').isDisabled(),true)
  const partial = await exportFrom(film,'导出分镜文件与台词')
  assert.match(await readFile(path.join(partial,'缺片清单.tsv'),'utf8'), /002\t验收镜头2\t视频\t缺少视频定稿/)
  assert.match(await readFile(path.join(partial,'镜头与台词.tsv'),'utf8'), /002\t验收镜头2\t保留台词2/)
  assert.deepEqual(await readFile(path.join(partial,'001-视频.mp4')),await readFile(f.original))
  assert.ok((await readdir(partial)).includes('001-图片.png'))
  await button(film,'关闭').click()
  await call(page,'set_final',{scriptId:f.story,sceneId:f.scenes[1],kind:'video',jobId:f.videos[1]})
  page = await restart()
  film = await openFilm(page)
  const timeline = film.getByText(/^总时长 /)
  await timeline.waitFor()
  assert.equal(await timeline.innerText(), '总时长 2.00 秒')
  const player = film.locator('video')
  assert.ok(await player.evaluate(v=>v.muted))
  assert.equal(await player.evaluate(v=>getComputedStyle(v).objectFit),'contain')
  let rect = await player.boundingBox()
  assert.ok(Math.abs(rect.width/rect.height-9/16)<0.02)
  const silent = path.join(await exportFrom(film,'合成 MP4'),'整片.mp4')
  assert.ok(inspectFilm(silent,90,160,false)<15, 'Letterboxing adds black pixels')

  await film.getByLabel('成片画幅').selectOption('1:1')
  await film.getByLabel('画面适配').selectOption('crop')
  const keepSecond = film.getByRole('checkbox',{name:'第 2 镜保留原声',disabled:false})
  await keepSecond.focus()
  await keepSecond.press('Space')
  await film.getByRole('checkbox',{name:'第 2 镜保留原声',checked:true}).waitFor()
  await film.getByRole('button',{name:/验收镜头2/}).click()
  await page.waitForFunction(()=>document.querySelector('.film-player')?.muted===false)
  rect = await player.boundingBox()
  assert.ok(Math.abs(rect.width/rect.height-1)<0.02)
  assert.equal(await player.evaluate(v=>getComputedStyle(v).objectFit),'cover')
  const mixed = path.join(await exportFrom(film,'合成 MP4'),'整片.mp4')
  assert.ok(inspectFilm(mixed,160,160,true)>180, 'Cropping fills the square frame')
  const pcm = ffmpeg('-i',mixed,'-map','0:a:0','-ac','1','-ar','8000','-f','s16le','pipe:1')
  const rms = start => {
    let sum=0
    for(let n=start;n<start+4000;n++) sum+=(pcm.readInt16LE(2*n)/32768)**2
    return Math.sqrt(sum/4000)
  }
  assert.ok(rms(1600)<0.001 && rms(9600)>0.02, 'Only the second shot retains its tone')
  await button(film,'关闭').click()
  page = await restart()
  film = await openFilm(page)
  assert.equal(await film.getByLabel('成片画幅').inputValue(),'1:1')
  assert.equal(await film.getByLabel('画面适配').inputValue(),'crop')
  assert.ok(await film.getByRole('checkbox',{name:'第 2 镜保留原声'}).isChecked())
  await button(film,'关闭').click()
  const textOnly = await call(page,'create_script',{story:{title:'台词先行',scenes:[{
    heading:'空镜',action:'雨落',dialogue:'雨停了',imagePrompt:'雨',videoPrompt:'空镜'}]}})
  const textFiles = await call(page,'deliver_film',{scriptId:textOnly.id,combine:false})
  assert.deepEqual((await readdir(textFiles)).sort(),['缺片清单.tsv','镜头与台词.tsv'].sort())
  assert.match(await readFile(path.join(textFiles,'镜头与台词.tsv'),'utf8'),/雨停了/)
  for (const prompt of ['交付回归图片','交付回归视频']) {
    const {dialog,inputs} = await compare(page,prompt)
    const body = await inputs.innerText()
    if (prompt.endsWith('图片')) {
      assert.match(body,/内容不同/)
      assert.match(body,/仅版本 [AB]/)
      assert.match(body,/遮罩/)
      assert.match(body,/链接相同/)
      assert.match(body,/原件待核对/)
      assert.match(body,/内容相同/)
      assert.doesNotMatch(body,/test-only|example\.invalid/)
      assert.equal(await inputs.getByText('参考.png',{exact:true}).count(),2)
      await checkDialogWidths(page, dialog)
    } else {
      assert.equal(await inputs.getByText('顺序不同',{exact:true}).count(),2)
      for (const name of ['首帧','尾帧']) assert.equal(await inputs.getByText(name,{exact:true}).count(),2)
    }
    await inputs.scrollIntoViewIfNeeded()
    await page.waitForFunction(()=>[...document.querySelectorAll('.inputs-diff img')].every(img=>img.complete&&img.naturalWidth>0))
    await button(dialog,'关闭').click()
    await button(page,'取消选择').click()
  }
  console.log('Film delivery passed: portrait padding, square crop, silent track removal, per-shot audio, partial delivery, restart, input order and masks.')
}
