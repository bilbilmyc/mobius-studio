use crate::domain::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use super::{dubbing::cues, screenplay::Screenplay};

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Character {
    pub name: String,
    pub detail: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Beat {
    pub turn: String,
    pub seconds: u16,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Outline {
    pub title: String,
    pub synopsis: String,
    #[serde(default)]
    pub cast: Vec<Character>,
    pub beats: Vec<Beat>,
    #[serde(default)]
    pub continuity: Vec<String>,
}

pub(crate) fn required(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max
}

impl Outline {
    pub fn fit(&mut self, target: u16) -> Result<()> {
        let mut names = HashSet::new();
        if !required(&self.title, 200)
            || !required(&self.synopsis, 4000)
            || self.cast.len() > 32
            || self.cast.iter().any(|c| {
                !required(&c.name, 24) || !required(&c.detail, 800) || !names.insert(c.name.trim())
            })
            || self.beats.is_empty()
            || self.beats.len() > 12
            || self.beats.len() > usize::from(target)
            || self
                .beats
                .iter()
                .any(|b| b.seconds == 0 || !required(&b.turn, 1000))
            || self.continuity.len() > 32
            || self.continuity.iter().any(|s| !required(s, 1000))
        {
            return Err("模型返回的故事方案不完整，请重新生成故事。".into());
        }
        let sum: u32 = self.beats.iter().map(|b| u32::from(b.seconds)).sum();
        if sum == u32::from(target) {
            return Ok(());
        }
        // Distribute whole seconds by the model's relative pacing. Keep every shot on screen.
        let available = u32::from(target) - self.beats.len() as u32;
        let mut fractions = Vec::new();
        let mut assigned = 0;
        for (i, beat) in self.beats.iter_mut().enumerate() {
            let part = u32::from(beat.seconds) * available;
            beat.seconds = (1 + part / sum) as u16;
            assigned += beat.seconds;
            fractions.push((std::cmp::Reverse(part % sum), i));
        }
        fractions.sort_unstable();
        for (_, i) in fractions.into_iter().take(usize::from(target - assigned)) {
            self.beats[i].seconds += 1;
        }
        Ok(())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Note {
    pub scene_id: String,
    pub message: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Episode {
    pub seconds: u16,
    pub outline: Outline,
    pub reviewed: bool,
    #[serde(default)]
    pub notes: Vec<Note>,
}

pub(crate) fn production_notes(story: &Screenplay, outline: &Outline) -> Vec<Note> {
    let mut notes = vec![];
    let cast: HashSet<_> = outline.cast.iter().map(|c| c.name.trim()).collect();
    for scene in &story.scenes {
        let mut speech = 0.;
        let mut unknown = Vec::new();
        for cue in cues(&scene.dialogue) {
            if !cast.is_empty()
                && !matches!(cue.role.as_str(), "旁白" | "画外音")
                && !cast.contains(cue.role.as_str())
                && !unknown.contains(&cue.role)
            {
                unknown.push(cue.role);
            }
            // Estimate Mandarin characters and Latin words separately; character labels are already stripped.
            let mut word = false;
            for ch in cue.text.chars() {
                if ch.is_ascii_alphanumeric() {
                    if !word {
                        speech += 0.38;
                    }
                    word = true;
                } else {
                    word = false;
                    if ch.is_alphanumeric() {
                        speech += 0.25;
                    } else if matches!(ch, '。' | '！' | '？' | '!' | '?' | '，' | ',') {
                        speech += 0.15;
                    }
                }
            }
        }
        if let Some(seconds) = scene.seconds {
            if speech > f64::from(seconds) + 0.5 {
                notes.push(Note {
                    scene_id: scene.id.clone(),
                    message: format!(
                        "台词按常速估读约 {:.0} 秒，本镜计划 {seconds} 秒，可缩短台词或延长镜头。",
                        speech.ceil()
                    ),
                });
            }
        }
        if !unknown.is_empty() {
            notes.push(Note {
                scene_id: scene.id.clone(),
                message: format!("核对说话人「{}」与角色表是否为同一人。", unknown.join("、")),
            });
        }
    }
    notes
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn plan(weights: &[u16]) -> Outline {
        serde_json::from_value(json!({
            "title":"空椅子","synopsis":"女儿摆出椅子，父亲在最后选择坐下。",
            "cast":[{"name":"女儿","detail":"想拍合照"}],
            "beats":weights.iter().map(|n|json!({"turn":"椅子被挪动","seconds":n})).collect::<Vec<_>>()
        })).unwrap()
    }
    #[test]
    fn planned_seconds_are_positive_and_exact_even_with_rounded_model_weights() {
        for target in [15, 30, 60, 90, 180] {
            for weights in [vec![1; 12], vec![1, 1, 200], vec![7, 9, 14], vec![60]] {
                let mut outline = plan(&weights);
                outline.fit(target).unwrap();
                assert!(outline.beats.iter().all(|b| b.seconds > 0));
                assert_eq!(outline.beats.iter().map(|b| b.seconds).sum::<u16>(), target);
                if weights.iter().sum::<u16>() == target {
                    assert_eq!(
                        weights,
                        outline.beats.iter().map(|b| b.seconds).collect::<Vec<_>>()
                    );
                }
            }
        }
    }
    #[test]
    fn timing_checks_strip_role_names_and_report_undeclared_speakers_separately() {
        let mut outline = plan(&[5]);
        outline.fit(30).unwrap();
        let story:Screenplay=serde_json::from_value(json!({"title":"空椅子","scenes":[
            {"id":"a","heading":"室内","action":"坐下","dialogue":"女儿：好。","imagePrompt":"椅子","videoPrompt":"坐下","seconds":1},
            {"id":"b","heading":"室内","action":"起身","dialogue":"老周：这一整段台词实在太长了，应该留下呼吸的时间。","imagePrompt":"椅子","videoPrompt":"起身","seconds":1}
        ]})).unwrap();
        let notes = production_notes(&story, &outline);
        assert_eq!(notes.len(), 2);
        assert!(notes.iter().all(|n| n.scene_id == "b"));
    }
}
