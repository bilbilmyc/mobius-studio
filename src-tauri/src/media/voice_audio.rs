use super::film_render::{program, run};
use crate::{
    domain::Result,
    projects::dubbing::VoiceFile,
    storage::{files::content_hash, store::Store},
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const RATE: u32 = 48000;
pub(crate) fn reference_seconds(home: &Path, path: &Path, format: &str) -> Result<Option<f64>> {
    if super::media_tools::locate(home, "ffprobe").is_none() {
        return Ok(None);
    }
    let probe = run(program(home, "ffprobe")
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            format,
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            "-i",
        ])
        .arg(path))?;
    let seconds = std::str::from_utf8(&probe.stdout)
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.);
    Ok(seconds)
}

pub(crate) fn check_encoder(store: &Store) -> Result<()> {
    run(program(&store.home, "ffmpeg").arg("-version"))?;
    Ok(())
}
fn wav_header(bytes: u32) -> Vec<u8> {
    let mut h = Vec::with_capacity(44);
    h.extend(b"RIFF");
    h.extend((36 + bytes).to_le_bytes());
    h.extend(b"WAVEfmt ");
    h.extend(16u32.to_le_bytes());
    h.extend(1u16.to_le_bytes());
    h.extend(2u16.to_le_bytes());
    h.extend(RATE.to_le_bytes());
    h.extend((RATE * 4).to_le_bytes());
    h.extend(4u16.to_le_bytes());
    h.extend(16u16.to_le_bytes());
    h.extend(b"data");
    h.extend(bytes.to_le_bytes());
    h
}
fn pcm_size(frames: u64) -> Result<u32> {
    if frames == 0 || frames > u64::from(u32::MAX - 36) / 4 {
        return Err("配音长度超出 WAV 可保存范围。".into());
    }
    Ok((frames * 4) as u32)
}
fn open_pcm(path: &Path, frames: u32) -> Result<File> {
    let mut file = File::open(path).map_err(|_| "配音文件缺失，请重新导入或生成。")?;
    let bytes = pcm_size(u64::from(frames))?;
    let mut header = [0u8; 44];
    file.read_exact(&mut header)
        .map_err(|_| "配音文件不完整。")?;
    if header.as_slice() != wav_header(bytes)
        || file.metadata().map_err(|e| e.to_string())?.len() != u64::from(bytes) + 44
    {
        return Err("配音文件格式或长度发生变化。".into());
    }
    Ok(file)
}
fn commit(staged: tempfile::NamedTempFile, path: &Path) -> Result<()> {
    staged.as_file().sync_all().map_err(|e| e.to_string())?;
    match staged.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.error.to_string()),
    }
}
pub(crate) fn import(store: &Store, path: &Path, name: &str) -> Result<VoiceFile> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "wav" | "mp3") {
        return Err("请选择 WAV 或 MP3 配音。".into());
    }
    let temp = tempfile::tempdir_in(&store.home).map_err(|e| e.to_string())?;
    let pcm = temp.path().join("audio.pcm");
    run(program(&store.home, "ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            &ext,
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "s16le",
        ])
        .arg(&pcm))?;
    let mut raw = File::open(pcm).map_err(|e| e.to_string())?;
    let frames = raw.metadata().map_err(|e| e.to_string())?.len() / 4;
    let bytes = pcm_size(frames)?;
    let dir = store.home.join("参考素材");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut out = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    out.write_all(&wav_header(bytes))
        .map_err(|e| e.to_string())?;
    io::copy(&mut raw, &mut out).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    let digest = content_hash(out.reopen().map_err(|e| e.to_string())?)?;
    let file = format!("{digest}.wav");
    commit(out, &dir.join(&file))?;
    Ok(VoiceFile {
        file,
        name: name.into(),
        frames: frames as u32,
    })
}

pub(crate) fn sequence(store: &Store, files: &[&VoiceFile]) -> Result<Option<PathBuf>> {
    if files.is_empty() {
        return Ok(None);
    }
    let paths = files
        .iter()
        .map(|f| f.path(&store.home))
        .collect::<Result<Vec<_>>>()?;
    // Validate every original even when the joined preview is already cached.
    for (track, path) in files.iter().zip(&paths) {
        open_pcm(path, track.frames)?;
    }
    if paths.len() == 1 {
        return Ok(paths.into_iter().next());
    }
    let bytes = pcm_size(files.iter().map(|f| u64::from(f.frames)).sum())?;
    let mut hash = Sha256::new();
    for track in files {
        hash.update(track.file.as_bytes());
    }
    let dir = store.home.join("缓存").join("配音-v1");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{:x}.wav", hash.finalize()));
    if !dest.is_file() {
        let mut out = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        out.write_all(&wav_header(bytes))
            .map_err(|e| e.to_string())?;
        for (track, path) in files.iter().zip(paths) {
            io::copy(&mut open_pcm(&path, track.frames)?, &mut out).map_err(|e| e.to_string())?;
        }
        commit(out, &dest)?;
    }
    Ok(Some(dest))
}

pub(crate) fn preview(app: &AppHandle, file: &Path) -> Result<String> {
    #[cfg(target_os = "linux")]
    if let Some(server) = app.try_state::<super::preview::Preview>() {
        let key = format!(
            "voice-{}",
            file.file_stem().unwrap_or_default().to_string_lossy()
        );
        return Ok(server.register(&key, file));
    }
    let path = file.canonicalize().map_err(|e| e.to_string())?;
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) async fn preview_scene_mix(
    app: AppHandle,
    s: crate::app::Core<'_>,
    script_id: String,
    scene_id: String,
    job_id: String,
) -> Result<serde_json::Value> {
    let core = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = &core.store;
        let script = store.script(&script_id)?;
        let scene = script.dub_scene(&scene_id)?;
        if script.finals.get(&scene_id).and_then(|f| f.get("video")) != Some(&job_id) {
            return Err("本镜的视频定稿已变更。".into());
        }
        let job = store.job(&job_id)?;
        if !job
            .shot
            .as_ref()
            .is_some_and(|s| s.scene_id == scene_id && s.script_id == script_id)
        {
            return Err("视频不属于本镜。".into());
        }
        let shot = script
            .dubbing
            .shots
            .get(&scene_id)
            .ok_or("请先选择本镜配音。")?;
        let files = shot.recordings(&scene.dialogue)?;
        let voice = sequence(store, &files)?.ok_or("请先选择本镜配音。")?;
        let path = store.original(&job)?;
        let stat = path.metadata().map_err(|e| e.to_string())?;
        let modified = stat
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|t| t.as_nanos().to_string());
        let intent = crate::projects::film_settings::VideoIntent::from(&job);
        let keep = script
            .film
            .audio
            .get(&scene_id)
            .copied()
            .unwrap_or(intent.keep_audio);
        let fingerprint = serde_json::json!([
            job_id,
            path,
            stat.len(),
            modified,
            keep,
            shot.original_volume,
            shot.voice_volume,
            voice
        ]);
        let key = format!("{:x}", Sha256::digest(fingerprint.to_string()));
        let dir = store.home.join("缓存").join("配音混音-v1");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let dest = dir.join(format!("{key}.mp4"));
        if !dest.is_file() {
            let metadata = super::film_render::metadata(&store.home, &path)?;
            let streams = metadata["streams"].as_array().ok_or("视频没有轨道。")?;
            let video = streams
                .iter()
                .find(|v| v["codec_type"] == "video")
                .ok_or("缺少视频轨。")?;
            let duration = [&video["duration"], &metadata["format"]["duration"]]
                .into_iter()
                .filter_map(|value| value.as_str())
                .find(|v| v.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.))
                .ok_or("无法读取镜头时长。")?;
            let has_audio = keep
                && shot.original_volume > 0
                && streams.iter().any(|v| v["codec_type"] == "audio");
            let clip = super::film_render::FilmClip {
                path: path.clone(),
                intent,
                keep_audio: keep,
                original_volume: shot.original_volume,
                voice_volume: shot.voice_volume,
                voice: Some(voice),
            };
            let tmp = tempfile::Builder::new()
                .suffix(".mp4")
                .tempfile_in(&dir)
                .map_err(|e| e.to_string())?;
            clip.write_mix(
                &store.home,
                &path,
                tmp.path(),
                has_audio,
                duration,
                super::film_render::MixOutput::Preview {
                    copy_video: video["codec_name"] == "h264",
                },
            )?;
            commit(tmp, &dest)?;
        }
        let frames: u64 = files.iter().map(|f| u64::from(f.frames)).sum();
        Ok(serde_json::json!({"location":preview(&app,&dest)?,"seconds":frames as f64/48000.}))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn joined_wave_keeps_frame_order_and_detects_a_missing_source_even_after_caching() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().into()).unwrap();
        fs::create_dir_all(store.home.join("参考素材")).unwrap();
        let make = |sample: u8| {
            let mut bytes = wav_header(8);
            bytes.extend([sample; 8]);
            let audio = VoiceFile {
                file: format!("{:x}.wav", Sha256::digest(&bytes)),
                name: "一句".into(),
                frames: 2,
            };
            fs::write(audio.path(&store.home).unwrap(), bytes).unwrap();
            audio
        };
        let first = make(11);
        let second = make(22);
        let mixed = sequence(&store, &[&first, &second]).unwrap().unwrap();
        assert_eq!(
            &fs::read(mixed).unwrap()[44..],
            &[vec![11; 8], vec![22; 8]].concat()
        );
        fs::remove_file(first.path(&store.home).unwrap()).unwrap();
        assert!(sequence(&store, &[&first, &second]).is_err());
        let wrong = VoiceFile {
            file: "../other.wav".into(),
            name: "旧文件".into(),
            frames: 2,
        };
        assert!(wrong.path(&store.home).is_err());
    }
}
