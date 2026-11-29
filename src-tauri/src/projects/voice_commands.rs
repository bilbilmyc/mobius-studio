use crate::{
    app::Core,
    domain::{route, Picked, Result},
    media::voice_audio,
    projects::{
        dubbing::{cues, Cue, ShotDub, Take, VoiceSource},
        screenplay::Script,
    },
    storage::store::Store,
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, io::Write, sync::Mutex, time::Duration};
use tauri::AppHandle;

fn edit(
    store: &Store,
    id: &str,
    scene: &str,
    change: impl FnOnce(&mut Script) -> Result<()>,
) -> Result<Script> {
    let _lock = store.gate.lock().unwrap();
    let mut script = store.script(id)?;
    script.dub_scene(scene)?;
    change(&mut script)?;
    store.save_script(&script)?;
    Ok(script)
}
fn line(script: &Script, scene: &str, id: &str) -> Result<Cue> {
    cues(&script.dub_scene(scene)?.dialogue)
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "台词已修改，请重新选择这一句。".into())
}
fn voice_for(script: &Script, scene: &str, cue: &Cue, default: &str) -> (String, String) {
    let role = script
        .dubbing
        .shots
        .get(scene)
        .and_then(|s| s.roles.get(&cue.id))
        .unwrap_or(&cue.role);
    (
        role.clone(),
        script
            .dubbing
            .voices
            .get(role)
            .map_or(default.to_owned(), Clone::clone),
    )
}
#[tauri::command]
pub(crate) fn scene_voice(s: Core, script_id: String, scene_id: String) -> Result<Value> {
    let script = s.store.script(&script_id)?;
    let speech = s.store.preferences()?.speech;
    let items = cues(&script.dub_scene(&scene_id)?.dialogue)
        .into_iter()
        .map(|cue| {
            let (role, voice) = voice_for(&script, &scene_id, &cue, &speech.default_voice);
            json!({"id":cue.id,"text":cue.text,"role":role,"voice":voice})
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"cues":items,"defaultVoice":speech.default_voice,"configured":speech.configured,"model":speech.model}),
    )
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Change {
    Dialogue {
        previous: String,
        text: String,
    },
    Mix {
        original_volume: u8,
        voice_volume: u8,
    },
    Source {
        source: VoiceSource,
    },
    Role {
        cue_id: String,
        role: String,
        voice: String,
    },
}
#[tauri::command]
pub(crate) fn change_scene_voice(
    s: Core,
    script_id: String,
    scene_id: String,
    change: Change,
) -> Result<Script> {
    edit(&s.store, &script_id, &scene_id, |script| {
        match change {
            Change::Dialogue { previous, text } => {
                let scene = script
                    .story
                    .scenes
                    .iter_mut()
                    .find(|s| s.id == scene_id)
                    .ok_or("分镜已移除。")?;
                if scene.dialogue != previous {
                    return Err("台词已在其他窗口修改，请重新打开分镜。".into());
                }
                if let Some(shot) = script.dubbing.shots.get_mut(&scene_id) {
                    shot.carry_roles(&previous, &text);
                }
                scene.dialogue = text;
                script.reconcile_dubs();
            }
            Change::Role {
                cue_id,
                role,
                voice,
            } => {
                let cue = line(script, &scene_id, &cue_id)?;
                let (role, voice) = (role.trim(), voice.trim());
                if role.is_empty()
                    || role.chars().count() > 48
                    || voice.is_empty()
                    || voice.len() > 512
                    || voice.chars().any(char::is_control)
                {
                    return Err("请填写角色名称和音色 ID。".into());
                }
                let shot = script.dubbing.shots.entry(scene_id.clone()).or_default();
                if role == cue.role {
                    shot.roles.remove(&cue_id);
                } else {
                    shot.roles.insert(cue_id, role.into());
                }
                script.dubbing.voices.insert(role.into(), voice.into());
            }
            Change::Mix {
                original_volume,
                voice_volume,
            } => {
                if original_volume > 100 || voice_volume > 100 {
                    return Err("音量范围为 0–100%。".into());
                }
                let shot = script.dubbing.shots.entry(scene_id.clone()).or_default();
                shot.original_volume = original_volume;
                shot.voice_volume = voice_volume;
            }
            Change::Source { source } => {
                let shot = script.dubbing.shots.entry(scene_id.clone()).or_default();
                if source == VoiceSource::Imported && shot.imported.is_none() {
                    return Err("请先导入配音。".into());
                }
                shot.source = source;
            }
        }
        Ok(())
    })
}
#[tauri::command]
pub(crate) async fn import_scene_voice(
    s: Core<'_>,
    script_id: String,
    scene_id: String,
    item: Picked,
) -> Result<Script> {
    let core = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = &core.store;
        let before = store.script(&script_id)?;
        before.dub_scene(&scene_id)?;
        let prior = before
            .dubbing
            .shots
            .get(&scene_id)
            .and_then(|s| s.imported.as_ref());
        let asset = store.assets(&[item])?.pop().ok_or("请选择本地配音。")?;
        if asset.kind != "audio" || crate::generation::creation::remote(&asset.path) {
            return Err("请选择本地 WAV 或 MP3 文件。".into());
        }
        let audio = voice_audio::import(store, &store.input(&asset.path)?, &asset.name)?;
        edit(store, &script_id, &scene_id, |script| {
            let shot = script.dubbing.shots.entry(scene_id.clone()).or_default();
            if shot.imported.as_ref() != prior {
                return Err("本镜导入的配音已变更，请重选。".into());
            }
            shot.imported = Some(audio);
            shot.source = VoiceSource::Imported;
            Ok(())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn preview_scene_voice(
    app: AppHandle,
    s: Core<'_>,
    script_id: String,
    scene_id: String,
    cue_id: Option<String>,
) -> Result<Option<Value>> {
    let core = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = &core.store;
        let script = store.script(&script_id)?;
        let scene = script.dub_scene(&scene_id)?;
        let Some(shot) = script.dubbing.shots.get(&scene_id) else {
            return Ok(None);
        };
        let files = if let Some(id) = cue_id {
            let take = shot.takes.get(&id).ok_or("这句还没有配音。")?;
            vec![&take.audio]
        } else {
            shot.recordings(&scene.dialogue)?
        };
        let Some(path) = voice_audio::sequence(store, &files)? else {
            return Ok(None);
        };
        let frames: u64 = files.iter().map(|f| u64::from(f.frames)).sum();
        Ok(Some(
            json!({"location":voice_audio::preview(&app,&path)?,"seconds":frames as f64/48000.}),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

struct Running<'a> {
    set: &'a Mutex<HashSet<String>>,
    key: String,
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.set.lock().unwrap().remove(&self.key);
    }
}

#[tauri::command]
pub(crate) async fn synthesize_scene_line(
    s: Core<'_>,
    script_id: String,
    scene_id: String,
    cue_id: String,
) -> Result<Script> {
    let core = s.inner().clone();
    let run_key = format!("{script_id}/{scene_id}/{cue_id}");
    if !core.voice_runs.lock().unwrap().insert(run_key.clone()) {
        return Err("这一句正在生成配音。".into());
    }
    let _running = Running {
        set: &core.voice_runs,
        key: run_key,
    };
    let store = &core.store;
    let before = store.script(&script_id)?;
    let cue = line(&before, &scene_id, &cue_id)?;
    let speech = store.preferences()?.speech;
    if !speech.configured {
        return Err("请先在设置中保存配音服务。".into());
    }
    let (role, voice) = voice_for(&before, &scene_id, &cue, &speech.default_voice);
    let source = before
        .dubbing
        .shots
        .get(&scene_id)
        .map(|s| s.source)
        .unwrap_or_default();
    let prior = before
        .dubbing
        .shots
        .get(&scene_id)
        .and_then(|s| s.takes.get(&cue_id));
    let key = store.vault.get(&speech.credential, &speech.base)?;
    let check = core.clone();
    tauri::async_runtime::spawn_blocking(move || voice_audio::check_encoder(&check.store))
        .await
        .map_err(|e| e.to_string())??;
    let mut request = core
        .http
        .post(route(&speech.base, "audio/speech")?)
        .timeout(Duration::from_secs(180));
    if !key.is_empty() {
        request = request.bearer_auth(&key);
    }
    let reply = request
        .json(&json!({"model":speech.model,"voice":voice,"input":cue.text,"response_format":"wav"}))
        .send()
        .await
        .map_err(|_| "配音服务连接失败或超时，请核对服务记录后重试。")?;
    if !reply.status().is_success() {
        return Err(format!(
            "配音服务返回 HTTP {}，请检查连接、模型、音色或账户额度。",
            reply.status().as_u16()
        ));
    }
    let temp = tempfile::tempdir_in(&store.home).map_err(|e| e.to_string())?;
    let path = temp.path().join("speech.wav");
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut bytes = 0usize;
    let mut chunks = reply.bytes_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| "配音下载中断，请核对服务记录。")?;
        bytes += chunk.len();
        if bytes > 128 * 1024 * 1024 {
            return Err("单句配音超过 128 MiB。".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
    }
    drop(file);
    let convert = core.clone();
    let audio = tauri::async_runtime::spawn_blocking(move || {
        let _temp = temp;
        use std::io::Read;
        let mut head = [0u8; 12];
        std::fs::File::open(&path)
            .and_then(|mut f| f.read_exact(&mut head))
            .map_err(|_| "语音服务返回的数据不完整。")?;
        let source = if head.starts_with(b"RIFF") && &head[8..12] == b"WAVE" {
            path
        } else if head.starts_with(b"ID3") || (head[0] == 0xff && head[1] & 0xe0 == 0xe0) {
            let mp3 = path.with_extension("mp3");
            std::fs::rename(path, &mp3).map_err(|e| e.to_string())?;
            mp3
        } else {
            return Err("语音服务没有返回可播放的 WAV 或 MP3。".into());
        };
        voice_audio::import(&convert.store, &source, "逐句配音.wav")
    })
    .await
    .map_err(|e| e.to_string())??;
    edit(store, &script_id, &scene_id, |script| {
        let current = line(script, &scene_id, &cue_id)?;
        let config = store.preferences()?.speech;
        if config.base != speech.base
            || config.model != speech.model
            || voice_for(script, &scene_id, &current, &config.default_voice)
                != (role.clone(), voice.clone())
        {
            return Err("本句的角色、音色或服务已变更，请按当前设置重新生成。".into());
        }
        let shot = script
            .dubbing
            .shots
            .entry(scene_id.clone())
            .or_insert_with(ShotDub::default);
        if shot.takes.get(&cue_id) != prior {
            return Err("本句已保留更新的录音。".into());
        }
        shot.takes.insert(
            cue_id,
            Take {
                audio,
                role,
                voice,
                model: speech.model,
            },
        );
        if shot.source == source && source == VoiceSource::Original {
            shot.source = VoiceSource::Lines;
        }
        Ok(())
    })
}
