use crate::domain::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VoiceSource {
    #[default]
    Original,
    Imported,
    Lines,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoiceFile {
    pub file: String,
    pub name: String,
    pub frames: u32,
}

impl VoiceFile {
    pub fn path(&self, home: &Path) -> Result<PathBuf> {
        let digest = self.file.strip_suffix(".wav").ok_or("配音文件名无效。")?;
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) || self.frames == 0
        {
            return Err("配音文件记录无效。".into());
        }
        Ok(home.join("参考素材").join(&self.file))
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Take {
    pub audio: VoiceFile,
    pub role: String,
    pub voice: String,
    pub model: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct ShotDub {
    pub source: VoiceSource,
    pub original_volume: u8,
    pub voice_volume: u8,
    pub imported: Option<VoiceFile>,
    pub roles: BTreeMap<String, String>,
    pub takes: BTreeMap<String, Take>,
}
impl Default for ShotDub {
    fn default() -> Self {
        Self {
            source: VoiceSource::Original,
            original_volume: 100,
            voice_volume: 100,
            imported: None,
            roles: Default::default(),
            takes: Default::default(),
        }
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Dubbing {
    pub voices: BTreeMap<String, String>,
    pub shots: BTreeMap<String, ShotDub>,
}

#[derive(Serialize)]
pub(crate) struct Cue {
    pub id: String,
    pub text: String,
    pub role: String,
}

// The identity survives edits to neighboring lines and scene reordering. Identical
// lines for the same character have separate occurrence numbers.
pub(crate) fn cues(dialogue: &str) -> Vec<Cue> {
    let mut occurrences = HashMap::new();
    let mut cues = Vec::new();
    for raw in dialogue.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (role, text) = raw
            .split_once(['：', ':'])
            .filter(|(role, body)| {
                !role.trim().is_empty()
                    && role.chars().count() <= 24
                    && !body.trim().is_empty()
                    && !role.contains(['。', '？', '！', '，', '、'])
            })
            .unwrap_or(("旁白", raw));
        let role = role.trim();
        let mut sentence = String::new();
        let mut ended = false;
        let mut add = |text: &str| {
            let text = text.trim();
            if text.is_empty() {
                return;
            }
            let occurrence = occurrences
                .entry((role.to_owned(), text.to_owned()))
                .or_insert(0usize);
            let id = format!(
                "{:x}",
                Sha256::digest(format!("{role}\0{text}\0{occurrence}").as_bytes())
            );
            *occurrence += 1;
            cues.push(Cue {
                id,
                text: text.into(),
                role: role.into(),
            });
        };
        for ch in text.trim().chars() {
            let stop = matches!(ch, '。' | '！' | '？' | '!' | '?');
            let closing = matches!(ch, '”' | '’' | '」' | '』' | '"' | '\'');
            if ended && !stop && !closing {
                add(&sentence);
                sentence.clear();
                ended = false;
            }
            sentence.push(ch);
            ended |= stop;
        }
        add(&sentence);
    }
    cues
}

impl ShotDub {
    pub(crate) fn carry_roles(&mut self, previous: &str, updated: &str) {
        if self.roles.is_empty() || previous == updated {
            return;
        }
        let before = cues(previous);
        let after = cues(updated);
        if before.len() != after.len() {
            return;
        }
        let old_ids: std::collections::HashSet<_> = before.iter().map(|c| &c.id).collect();
        let new_ids: std::collections::HashSet<_> = after.iter().map(|c| &c.id).collect();
        for (old, new) in before.iter().zip(&after) {
            if !new_ids.contains(&old.id) && !old_ids.contains(&new.id) && old.role == new.role {
                if let Some(role) = self.roles.get(&old.id).cloned() {
                    self.roles.insert(new.id.clone(), role);
                }
            }
        }
    }
    pub fn recordings<'a>(&'a self, dialogue: &str) -> Result<Vec<&'a VoiceFile>> {
        match self.source {
            VoiceSource::Original => Ok(vec![]),
            VoiceSource::Imported => self
                .imported
                .as_ref()
                .map(|a| vec![a])
                .ok_or_else(|| "需要导入配音文件。".into()),
            VoiceSource::Lines => {
                let lines = cues(dialogue);
                if lines.is_empty() {
                    return Err("需要填写台词或切换配音来源。".into());
                }
                lines
                    .iter()
                    .enumerate()
                    .map(|(i, line)| {
                        self.takes
                            .get(&line.id)
                            .map(|t| &t.audio)
                            .ok_or_else(|| format!("第 {} 句尚未配音。", i + 1))
                    })
                    .collect()
            }
        }
    }
}

impl super::screenplay::Script {
    pub(crate) fn dub_scene(&self, scene: &str) -> Result<&super::screenplay::Scene> {
        self.story
            .scenes
            .iter()
            .find(|s| s.id == scene)
            .ok_or_else(|| "分镜已移除。".into())
    }
    pub(crate) fn reconcile_dubs(&mut self) {
        self.dubbing.shots.retain(|id, shot| {
            let Some(scene) = self.story.scenes.iter().find(|s| &s.id == id) else {
                return false;
            };
            let ids: std::collections::HashSet<_> =
                cues(&scene.dialogue).into_iter().map(|c| c.id).collect();
            shot.roles.retain(|key, _| ids.contains(key));
            shot.takes.retain(|key, _| ids.contains(key));
            true
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_one_sentence_preserves_other_takes_and_the_assigned_character() {
        let previous = "小雨：出发！“今天下雨吗？”\n等一等。等一等。";
        let updated = "小雨：走吧！“今天下雨吗？”\n再稍等。等一等。";
        let before = cues(previous);
        let after = cues(updated);
        assert_eq!(before.len(), 4);
        assert_eq!(before[1].text, "“今天下雨吗？”");
        assert_eq!(before[1].id, after[1].id);
        assert_ne!(before[2].id, before[3].id);
        let mut shot = ShotDub::default();
        shot.roles.insert(before[0].id.clone(), "主角".into());
        shot.carry_roles(previous, updated);
        assert_eq!(shot.roles[&after[0].id], "主角");
    }
}
