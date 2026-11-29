use super::film_render::{program, run, stitch, FilmClip};
use crate::{
    app::Core,
    domain::{id, kind, Job, Picked, Result},
    projects::film_settings::VideoIntent,
    storage::store::Store,
};
use std::{fs, io, path::PathBuf};

fn final_file(
    s: &Store,
    job_id: &str,
    script: &str,
    scene: &str,
    media: &str,
) -> Result<(Job, PathBuf, fs::File)> {
    let job = s.job(job_id).map_err(|_| "定稿记录无法读取")?;
    if kind(&job.protocol_id) != media
        || !job
            .shot
            .as_ref()
            .is_some_and(|l| l.script_id == script && l.scene_id == scene)
    {
        return Err("定稿关联无效".into());
    }
    let file = s.original(&job).map_err(|_| "定稿原件缺失或无法读取")?;
    let reader = fs::File::open(&file).map_err(|_| "定稿原件缺失或无法读取")?;
    Ok((job, file, reader))
}

pub(crate) fn deliver(s: &Store, script_id: &str, combine: bool) -> Result<String> {
    let script = s.script(script_id)?;
    let parent = s.home.join("作品").join("导出");
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let stage = tempfile::tempdir_in(&parent).map_err(|e| e.to_string())?;
    let mut videos = vec![];
    let mut text = String::from("镜号\t场景\t台词\t视频\t图片\n");
    let mut missing = Vec::new();
    let mut voice_manifest = super::voice_delivery::VoiceManifest::default();
    let line = |s: &str| s.replace(['\r', '\n', '\t'], " ");
    for (i, scene) in script.story.scenes.iter().enumerate() {
        let dub = script.dubbing.shots.get(&scene.id);
        let voice = if let Some(shot) = dub {
            voice_manifest.export_shot(
                s,
                stage.path(),
                i + 1,
                scene,
                shot,
                combine,
                &mut missing,
            )?
        } else {
            None
        };
        let finals = script.finals.get(&scene.id);
        let mut names = [String::new(), String::new()];
        for (column, (media, label)) in [("video", "视频"), ("image", "图片")]
            .into_iter()
            .enumerate()
        {
            let record = finals.and_then(|f| f.get(media));
            if media == "image" && record.is_none() {
                continue;
            }
            let selected = record
                .ok_or_else(|| "缺少视频定稿".to_string())
                .and_then(|id| final_file(s, id, script_id, &scene.id, media));
            let (job, source, mut reader) = match selected {
                Ok(found) => found,
                Err(reason) => {
                    if combine && media == "video" {
                        return Err(format!("第 {} 镜{reason}。", i + 1));
                    }
                    missing.push(format!(
                        "{:03}\t{}\t{label}\t{reason}",
                        i + 1,
                        line(&scene.heading)
                    ));
                    continue;
                }
            };
            let name = format!(
                "{:03}-{}.{}",
                i + 1,
                label,
                source
                    .extension()
                    .and_then(|v| v.to_str())
                    .ok_or("定稿类型无效。")?
            );
            let target = stage.path().join(&name);
            let mut output = fs::File::create(&target).map_err(|e| e.to_string())?;
            io::copy(&mut reader, &mut output)
                .map_err(|e| format!("第 {} 镜{label}复制失败：{e}", i + 1))?;
            if media == "video" {
                let intent = VideoIntent::from(&job);
                let keep_audio = script
                    .film
                    .audio
                    .get(&scene.id)
                    .copied()
                    .unwrap_or(intent.keep_audio);
                videos.push(FilmClip {
                    path: target,
                    intent,
                    keep_audio,
                    original_volume: dub.map_or(100, |s| s.original_volume),
                    voice_volume: dub.map_or(100, |s| s.voice_volume),
                    voice: voice.clone(),
                });
            }
            names[column] = name;
        }
        text.push_str(&format!(
            "{:03}\t{}\t{}\t{}\t{}\n",
            i + 1,
            line(&scene.heading),
            line(&scene.dialogue),
            names[0],
            names[1]
        ));
    }
    fs::write(stage.path().join("镜头与台词.tsv"), text).map_err(|e| e.to_string())?;
    voice_manifest.finish(stage.path())?;
    if !missing.is_empty() {
        let report = format!("镜号\t场景\t素材\t原因\n{}\n", missing.join("\n"));
        fs::write(stage.path().join("缺片清单.tsv"), report).map_err(|e| e.to_string())?;
    }
    if combine {
        stitch(
            &s.home,
            &videos,
            &script.film,
            &stage.path().join("整片.mp4"),
        )?;
    }
    let dir = parent.join(format!("整片-{}", id()));
    fs::rename(stage.path(), &dir).map_err(|e| e.to_string())?;
    Ok(dir.display().to_string())
}
#[tauri::command]
pub async fn deliver_film(s: Core<'_>, script_id: String, combine: bool) -> Result<String> {
    let s = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || deliver(&s.store, &script_id, combine))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn extract_frame(s: Core<'_>, id: String, seconds: f64) -> Result<Picked> {
    let s = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !seconds.is_finite() || seconds < 0. {
            return Err("播放位置无效。".into());
        }
        let job = s.store.job(&id)?;
        if kind(&job.protocol_id) != "video" {
            return Err("请选择视频作品。".into());
        }
        let path = s.store.original(&job)?;
        let tmp = tempfile::tempdir_in(&s.store.home).map_err(|e| e.to_string())?;
        let frame = tmp.path().join("frame.png");
        run(program(&s.store.home, "ffmpeg")
            .args([
                "-nostdin",
                "-v",
                "error",
                "-ss",
                &format!("{seconds:.6}"),
                "-i",
            ])
            .arg(path)
            .args(["-frames:v", "1"])
            .arg(&frame))?;
        if !frame.is_file() {
            return Err("此位置没有可读取的视频帧，请向前移动一帧。".into());
        }
        let kept = crate::generation::jobs::freeze_asset(&s.store.home, &frame)?;
        s.store.register(
            "image",
            s.store.input(&kept)?,
            Some(format!("视频帧-{seconds:.2}s.png")),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
