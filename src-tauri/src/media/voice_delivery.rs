use super::voice_audio;
use crate::{
    domain::Result,
    projects::{
        dubbing::{cues, ShotDub, VoiceSource},
        screenplay::Scene,
    },
    storage::store::Store,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub(super) struct VoiceManifest {
    rows: Vec<String>,
}
fn cell(value: &str) -> String {
    value.replace(['\n', '\r', '\t'], " ")
}
impl VoiceManifest {
    pub fn export_shot(
        &mut self,
        store: &Store,
        dir: &Path,
        number: usize,
        scene: &Scene,
        shot: &ShotDub,
        combine: bool,
        missing: &mut Vec<String>,
    ) -> Result<Option<PathBuf>> {
        if shot.source == VoiceSource::Original {
            return Ok(None);
        }
        let mut tracks = vec![];
        let mut gaps = vec![];
        let mut items = vec![];
        match shot.source {
            VoiceSource::Original => (),
            VoiceSource::Imported => {
                items.push((String::from("导入"), String::new(), shot.imported.as_ref()))
            }
            VoiceSource::Lines => {
                for cue in cues(&scene.dialogue) {
                    let take = shot.takes.get(&cue.id);
                    items.push((
                        take.map(|t| &t.role)
                            .or_else(|| shot.roles.get(&cue.id))
                            .unwrap_or(&cue.role)
                            .clone(),
                        cue.text,
                        take.map(|t| &t.audio),
                    ));
                }
                if items.is_empty() {
                    gaps.push("尚未填写台词".to_string());
                }
            }
        }
        let many = items.len() > 1;
        for (i, (role, text, file)) in items.into_iter().enumerate() {
            let mut name = String::new();
            if let Some(audio) = file {
                match voice_audio::sequence(store, &[audio]) {
                    Ok(Some(source)) => {
                        name = if many {
                            format!("{number:03}-配音-{:02}.wav", i + 1)
                        } else {
                            format!("{number:03}-配音.wav")
                        };
                        fs::copy(source, dir.join(&name)).map_err(|e| e.to_string())?;
                        tracks.push(audio);
                    }
                    _ => gaps.push(format!("第 {} 段配音原件缺失或无效", i + 1)),
                }
            } else {
                gaps.push(format!("第 {} 段尚未配音", i + 1));
            }
            self.rows.push(format!(
                "{number:03}\t{}\t{}\t{}\t{name}\t{}\t{}",
                i + 1,
                cell(&role),
                cell(&text),
                shot.original_volume,
                shot.voice_volume
            ));
        }
        if !gaps.is_empty() {
            if combine && shot.voice_volume > 0 {
                return Err(format!("第 {number} 镜：{}。", gaps.join("、")));
            }
            for gap in gaps {
                missing.push(format!(
                    "{number:03}\t{}\t配音\t{gap}",
                    cell(&scene.heading)
                ));
            }
            return Ok(None);
        }
        let joined = voice_audio::sequence(store, &tracks)?;
        if many {
            if let Some(file) = &joined {
                fs::copy(file, dir.join(format!("{number:03}-配音.wav")))
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(joined)
    }
    pub fn finish(self, dir: &Path) -> Result<()> {
        if !self.rows.is_empty() {
            fs::write(
                dir.join("配音清单.tsv"),
                format!(
                    "镜号\t句号\t角色\t台词\t配音文件\t原声音量(%)\t配音音量(%)\n{}\n",
                    self.rows.join("\n")
                ),
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
