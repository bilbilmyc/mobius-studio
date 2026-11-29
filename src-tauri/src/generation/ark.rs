use crate::domain::{Job, Result};
use serde::Deserialize;
use serde_json::Value;
use std::{path::Path, sync::OnceLock};

pub(crate) const MAX_REQUEST_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Limits {
    id: String,
    #[serde(rename = "match")]
    pattern: String,
    pub images: usize,
    pub videos: usize,
    pub audios: usize,
    pub audio_seconds: u32,
    pub audio_only: bool,
}

impl Limits {
    pub fn local_limit_mb(
        &self,
        home: &Path,
        path: &Path,
        kind: &str,
        bytes: u64,
        total_seconds: &mut f64,
    ) -> Result<u64> {
        match kind {
            "video" => {
                return Err(
                    "方舟参考视频需要公网 HTTPS 链接，请在视频素材下选择「使用链接」。".into(),
                )
            }
            "audio" => (),
            _ => return Ok(30),
        }
        let format = path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(format.as_str(), "wav" | "mp3") {
            return Err("方舟本地参考音频支持 WAV 或 MP3。".into());
        }
        if bytes > 0 && bytes <= 15 * 1024 * 1024 {
            if let Some(seconds) =
                crate::media::voice_audio::reference_seconds(home, path, &format)?
            {
                // Containers may include MP3 frame padding. Let the service decide borderline cases.
                let margin = if format == "mp3" { 0.1 } else { 0.001 };
                *total_seconds += (seconds - margin).max(0.);
                let max = f64::from(self.audio_seconds);
                if seconds + margin < 2. || seconds - margin > max || *total_seconds > max {
                    return Err(format!(
                        "本机测得参考音频不符合时长要求：每段 2–{} 秒，合计最多 {} 秒。",
                        self.audio_seconds, self.audio_seconds
                    ));
                }
            }
        }
        Ok(15)
    }
}

pub(crate) fn limits(job: &Job) -> Result<Option<&'static Limits>> {
    if job.protocol_id != "ark-video" {
        return Ok(None);
    }
    static MODELS: OnceLock<Vec<Limits>> = OnceLock::new();
    let models = MODELS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/ArkVideoModels.json"))
            .expect("Ark model catalog")
    });
    let name = format!(
        "{}-",
        job.model.to_ascii_lowercase().replace(['.', '_'], "-")
    );
    if let Some(model) = models
        .iter()
        .find(|m| name.contains(&format!("{}-", m.pattern)))
    {
        return Ok(Some(model));
    }
    match job.settings.get("ark_family").and_then(Value::as_str) {
        None | Some("") => Ok(None),
        Some(id) => models
            .iter()
            .find(|m| m.id == id)
            .map(Some)
            .ok_or_else(|| "方舟模型版本无效。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{domain::Asset, generation::creation::prepare_with_limit, storage::store::Store};
    use serde_json::json;

    #[test]
    fn ark_reference_rules_follow_the_model_and_keep_explicit_silence() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().into()).unwrap();
        let prepare = |model: &str, family: &str, n: usize, with_image: bool| {
            let mut j = Job {
                protocol_id: "ark-video".into(),
                model: model.into(),
                size: "9:16".into(),
                seconds: 5,
                prompt: "测试".into(),
                ..Default::default()
            };
            j.settings = serde_json::from_value(
                json!({"mode":"reference","generate_audio":false,"ark_family":family}),
            )
            .unwrap();
            j.assets = vec![
                Asset {
                    kind: "audio".into(),
                    name: "录音.wav".into(),
                    path: "https://example.invalid/a.wav".into()
                };
                n
            ];
            if with_image {
                j.assets.push(Asset {
                    kind: "image".into(),
                    name: "图.png".into(),
                    path: "https://example.invalid/a.png".into(),
                });
            }
            prepare_with_limit(&mut j, None, &store, None).map(|()| j)
        };
        for (model, n) in [
            ("doubao-seedance-2-5-260628", 10),
            ("doubao-seedance-2-5-flash-261115", 5),
        ] {
            let j = prepare(model, "", n, false).unwrap();
            assert_eq!(j.settings["generate_audio"], false);
            assert!(prepare(model, "", n + 1, false).is_err());
        }
        assert!(prepare("seedance-2.0-fast", "2.5", 1, false).is_err());
        assert!(prepare("seedance-2.0-fast", "", 3, true).is_ok());
        assert!(prepare("seedance-2.0-fast", "", 4, true).is_err());
        assert!(prepare("ep-123", "2.5-flash", 5, false).is_ok());
        assert!(prepare("ep-123", "", 1, false).is_err());
        assert!(prepare("ep-123", "", 1, true)
            .unwrap()
            .settings
            .get("generate_audio")
            .is_none());
    }
}
