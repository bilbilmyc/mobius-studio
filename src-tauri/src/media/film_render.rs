use crate::{
    domain::Result,
    projects::film_settings::{FilmFit, FilmSettings, VideoIntent},
};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};

pub(super) fn program(home: &Path, name: &str) -> Command {
    let resolved = crate::media::media_tools::locate(home, name);
    let sibling = std::env::current_exe().ok().and_then(|p| {
        p.parent().map(|d| {
            d.join("tools")
                .join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
        })
    });
    let mut cmd = Command::new(
        resolved
            .or_else(|| sibling.filter(|p| p.is_file()))
            .unwrap_or_else(|| PathBuf::from(name)),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}
pub(super) fn run(cmd: &mut Command) -> Result<Output> {
    let output = cmd
        .output()
        .map_err(|e| format!("请安装 FFmpeg（含 ffprobe）并加入 PATH。{e}"))?;
    if !output.status.success() {
        return Err(format!(
            "媒体处理失败：{}",
            String::from_utf8_lossy(&output.stderr)
                .chars()
                .rev()
                .take(500)
                .collect::<String>()
                .chars()
                .rev()
                .collect::<String>()
        ));
    }
    Ok(output)
}
pub(super) fn metadata(home: &Path, path: &Path) -> Result<Value> {
    let output = run(program(home, "ffprobe")
        .args([
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
        ])
        .arg(path))?;
    serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
}
pub(super) struct FilmClip {
    pub path: PathBuf,
    pub intent: VideoIntent,
    pub keep_audio: bool,
    pub original_volume: u8,
    pub voice_volume: u8,
    pub voice: Option<PathBuf>,
}

pub(super) enum MixOutput {
    FilmSegment,
    Preview { copy_video: bool },
}

pub(super) fn stitch(
    home: &Path,
    clips: &[FilmClip],
    settings: &FilmSettings,
    dest: &Path,
) -> Result<()> {
    if clips.is_empty() {
        return Err("缺少视频定稿。".into());
    }
    settings.validate()?;
    let with_sound = clips.iter().any(|c| {
        (c.keep_audio && c.original_volume > 0) || (c.voice.is_some() && c.voice_volume > 0)
    });
    let temp =
        tempfile::tempdir_in(dest.parent().ok_or("成片目录无效。")?).map_err(|e| e.to_string())?;
    let mut canvas = None;
    let mut list = String::new();
    for (i, clip) in clips.iter().enumerate() {
        let path = &clip.path;
        let info = metadata(home, path)?;
        let streams = info["streams"].as_array().ok_or("视频没有轨道。")?;
        let video = streams
            .iter()
            .find(|v| v["codec_type"] == "video")
            .ok_or("文件没有画面轨道。")?;
        let w = video["width"].as_u64().ok_or("无法读取视频宽度。")?;
        let h = video["height"].as_u64().ok_or("无法读取视频高度。")?;
        let rotated = video["side_data_list"].as_array().is_some_and(|rows| {
            rows.iter()
                .any(|v| v["rotation"].as_i64().unwrap_or(0) % 180 != 0)
        });
        let sar = video["sample_aspect_ratio"]
            .as_str()
            .and_then(|value| value.split_once(':'))
            .and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.parse::<u32>().ok()?)))
            .filter(|(a, b)| *a > 0 && *b > 0 && a != b);
        let display_w = sar.map_or(w as u32, |(a, b)| {
            (w as f64 * f64::from(a) / f64::from(b)).round() as u32
        });
        let source = if rotated {
            [h as u32, display_w]
        } else {
            [display_w, h as u32]
        };
        let [w, h] = *canvas.get_or_insert_with(|| settings.canvas(&clip.intent, source));
        let has_audio = clip.keep_audio
            && clip.original_volume > 0
            && streams.iter().any(|v| v["codec_type"] == "audio");
        let extension = if with_sound { "mov" } else { "mp4" };
        let name = format!("clip-{i}.{extension}");
        let picture = temp
            .path()
            .join(if with_sound { "picture.mp4" } else { &name });
        let normalize = if sar.is_some() {
            "scale='max(2,round(iw*sar/2)*2)':ih,setsar=1,"
        } else {
            ""
        };
        let framing = match settings.fit {
            FilmFit::Pad => format!("scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2"),
            FilmFit::Crop => format!("scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={w}:{h}"),
        };
        let filter = format!("{normalize}{framing},setsar=1,fps=30");
        run(program(home, "ffmpeg")
            .args(["-nostdin", "-v", "error", "-y", "-i"])
            .arg(path)
            .args([
                "-map", "0:v:0", "-an", "-vf", &filter, "-c:v", "libx264", "-preset", "veryfast",
                "-pix_fmt", "yuv420p",
            ])
            .arg(&picture))?;
        list.push_str(&format!("file '{name}'\n"));
        if !with_sound {
            continue;
        }
        // Anchor both tracks to the actual encoded picture, including sources with no declared duration.
        // An unbounded silent/padded track with -shortest can otherwise extend short clips on older FFmpeg.
        let encoded = metadata(home, &picture)?;
        let duration = encoded["streams"][0]["duration"]
            .as_str()
            .filter(|s| s.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.0))
            .ok_or("无法确定归一化画面的时长。")?;
        clip.write_mix(
            home,
            &picture,
            &temp.path().join(&name),
            has_audio,
            duration,
            MixOutput::FilmSegment,
        )?;
    }
    fs::write(temp.path().join("clips.txt"), list).map_err(|e| e.to_string())?;
    run(program(home, "ffmpeg")
        .current_dir(temp.path())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            "clips.txt",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
        ])
        .arg(dest))?;
    Ok(())
}

impl FilmClip {
    pub(super) fn write_mix(
        &self,
        home: &Path,
        picture: &Path,
        dest: &Path,
        has_audio: bool,
        duration: &str,
        output: MixOutput,
    ) -> Result<()> {
        let mut cmd = program(home, "ffmpeg");
        cmd.args(["-nostdin", "-v", "error", "-y", "-i"])
            .arg(picture);
        if has_audio {
            cmd.arg("-i").arg(&self.path);
        } else {
            cmd.args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]);
        }
        let gain = f64::from(self.original_volume) / 100.;
        if let Some(voice) = self.voice.as_ref().filter(|_| self.voice_volume > 0) {
            let dub = f64::from(self.voice_volume) / 100.;
            let mix=format!("[1:a:0]aformat=sample_rates=48000:channel_layouts=stereo,volume={gain}[original];[2:a:0]volume={dub}[voice];[original][voice]amix=inputs=2:normalize=0,apad[mix]");
            cmd.arg("-i").arg(voice).args([
                "-filter_complex",
                &mix,
                "-map",
                "0:v:0",
                "-map",
                "[mix]",
            ]);
        } else {
            cmd.args([
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-af",
                &format!("volume={gain},apad"),
            ]);
        }
        if matches!(output, MixOutput::Preview { copy_video: false }) {
            cmd.args([
                "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            ]);
        } else {
            cmd.args(["-c:v", "copy"]);
        }
        // Encoding AAC once after concatenation avoids inserting encoder priming at every cut.
        let audio_codec = match output {
            MixOutput::FilmSegment => "pcm_s16le",
            MixOutput::Preview { .. } => "aac",
        };
        run(cmd
            .args([
                "-t",
                duration,
                "-c:a",
                audio_codec,
                "-ar",
                "48000",
                "-ac",
                "2",
                "-movflags",
                "+faststart",
            ])
            .arg(dest))?;
        Ok(())
    }
}
