use super::{
    episode_prompts,
    episodes::{request_json, EpisodeWork},
    provider::WriterTarget,
};
use crate::{
    app::Core,
    domain::Result,
    generation::jobs::Studio,
    projects::{
        episode::{production_notes, required, Note},
        screenplay::{Scene, Screenplay, Script},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fields {
    heading: Option<String>,
    action: Option<String>,
    dialogue: Option<String>,
    image_prompt: Option<String>,
    video_prompt: Option<String>,
}

#[derive(Deserialize)]
struct Edit {
    shot: usize,
    reason: String,
    fields: Fields,
}
#[derive(Deserialize)]
struct Finding {
    shot: usize,
    message: String,
}
#[derive(Deserialize)]
struct ModelReview {
    #[serde(default)]
    summary: String,
    changes: Vec<Edit>,
    #[serde(default)]
    notes: Vec<Finding>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Change {
    before: Scene,
    after: Scene,
    reason: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Proposal {
    script_id: String,
    revision: String,
    summary: String,
    changes: Vec<Change>,
    notes: Vec<Note>,
}

fn revision(script: &Script) -> Result<String> {
    let bytes = serde_json::to_vec(&(&script.story, &script.episode, &script.finals))
        .map_err(|e| e.to_string())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn editable(script: &Script, id: &str) -> bool {
    script.finals.get(id).is_none_or(|finals| finals.is_empty())
}

fn model_context(script: &Script, allowed: &[usize], instruction: &str) -> Value {
    let episode = script.episode.as_ref();
    let checks = episode
        .map(|ep| production_notes(&script.story, &ep.outline))
        .unwrap_or_default();
    let shots:Vec<_> = script.story.scenes.iter().enumerate().map(|(i,s)| json!({
        "shot":i+1,"heading":s.heading,"action":s.action,"dialogue":s.dialogue,"imagePrompt":s.image_prompt,
        "videoPrompt":s.video_prompt,"seconds":s.seconds,
        "checks":checks.iter().filter(|n|n.scene_id==s.id).map(|n|&n.message).collect::<Vec<_>>()
    })).collect();
    json!({"title": script.story.title, "brief":script.brief, "outline":episode.map(|e|&e.outline),
        "shots":shots, "editable":allowed,"instruction":instruction})
}

async fn evaluate(
    core: &Studio,
    script: &Script,
    target: &WriterTarget,
    allowed: &[usize],
    instruction: &str,
    system: &str,
) -> Result<Proposal> {
    let reply: ModelReview = request_json(
        core,
        target,
        &format!("{system}\n{}", episode_prompts::EDIT_FORMAT),
        model_context(script, allowed, instruction),
    )
    .await?;
    let mut changed = HashSet::new();
    let mut changes = vec![];
    let mut verified = script.story.clone();
    for edit in reply.changes {
        if !allowed.contains(&edit.shot)
            || !changed.insert(edit.shot)
            || !required(&edit.reason, 1000)
        {
            return Err("改稿涉及受保护、重复或不存在的镜头，原稿已保留。".into());
        }
        let after = &mut verified.scenes[edit.shot - 1];
        let before = after.clone();
        let f = edit.fields;
        for (text, new) in [
            (&mut after.heading, f.heading),
            (&mut after.action, f.action),
            (&mut after.dialogue, f.dialogue),
            (&mut after.image_prompt, f.image_prompt),
            (&mut after.video_prompt, f.video_prompt),
        ] {
            if let Some(new) = new {
                *text = new.trim().to_string();
            }
        }
        if *after != before {
            changes.push(Change {
                before,
                after: after.clone(),
                reason: edit.reason,
            });
        }
    }
    verified.validate()?;
    let mut notes = vec![];
    for n in reply.notes {
        let s = script
            .story
            .scenes
            .get(n.shot.wrapping_sub(1))
            .ok_or("审稿意见引用了不存在的镜头。")?;
        if !required(&n.message, 1000) {
            return Err("审稿意见格式无效。".into());
        }
        notes.push(Note {
            scene_id: s.id.clone(),
            message: n.message,
        });
    }
    Ok(Proposal {
        script_id: script.id.clone(),
        revision: revision(script)?,
        summary: reply.summary.chars().take(1500).collect(),
        changes,
        notes,
    })
}

pub(super) async fn review_board(
    core: &Studio,
    script: &mut Script,
    target: &WriterTarget,
) -> Result<()> {
    let indices = (1..=script.story.scenes.len()).collect::<Vec<_>>();
    let review = evaluate(
        core,
        script,
        target,
        &indices,
        "保留已采用的故事，做一次可拍性和剧情连贯性审稿。",
        episode_prompts::REVIEW,
    )
    .await?;
    for edit in review.changes {
        if let Some(scene) = script
            .story
            .scenes
            .iter_mut()
            .find(|s| s.id == edit.before.id)
        {
            *scene = edit.after;
        }
    }
    if let Some(ep) = script.episode.as_mut() {
        ep.reviewed = true;
        ep.notes = review.notes;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn preview_episode_revision(
    s: Core<'_>,
    script_id: String,
    instruction: String,
    scene_ids: Vec<String>,
    target: WriterTarget,
) -> Result<Proposal> {
    if !required(&instruction, 4000) {
        return Err("请写下本次想怎么改。".into());
    }
    let _running = EpisodeWork::begin(&s, &script_id)?;
    let script = s.store.script(&script_id)?;
    let allowed = script
        .story
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, sc)| scene_ids.contains(&sc.id) && editable(&script, &sc.id))
        .map(|(i, _)| i + 1)
        .collect::<Vec<_>>();
    if allowed.is_empty() {
        return Err("至少选择一个尚未定稿的镜头。".into());
    }
    let proposal = evaluate(
        &s,
        &script,
        &target,
        &allowed,
        &instruction,
        episode_prompts::REVISE,
    )
    .await?;
    if revision(&s.store.script(&script_id)?)? != proposal.revision {
        return Err("剧本或定稿已经变化，请按最新版本重新预览。".into());
    }
    Ok(proposal)
}

#[tauri::command]
pub(crate) fn apply_episode_revision(
    s: Core,
    proposal: Proposal,
    scene_ids: Vec<String>,
) -> Result<Script> {
    let script = {
        let _gate = s.store.gate.lock().unwrap();
        let script = s.store.script(&proposal.script_id)?;
        if revision(&script)? != proposal.revision {
            return Err("原稿或定稿已经变化，请重新预览后采用。".into());
        }
        let mut story: Screenplay = script.story.clone();
        let mut applied = HashSet::new();
        for change in proposal.changes {
            let id = &change.before.id;
            if !scene_ids.contains(id) {
                continue;
            }
            let sc = story
                .scenes
                .iter_mut()
                .find(|x| &x.id == id)
                .ok_or("镜头已经移除。")?;
            if !applied.insert(id.clone())
                || !editable(&script, id)
                || change.before != *sc
                || change.after.id != *id
                || change.after.seconds != sc.seconds
            {
                return Err("改稿与当前可编辑镜头不匹配。".into());
            }
            *sc = change.after;
        }
        if applied.is_empty() || applied.len() != scene_ids.len() {
            return Err("请选择预览中需要采用的镜头。".into());
        }
        s.store.replace_story(script, story)?
    };
    s.changed();
    Ok(script)
}

#[tauri::command]
pub(crate) fn episode_checks(s: Core, script_id: String) -> Result<Vec<Note>> {
    let script = s.store.script(&script_id)?;
    Ok(script
        .episode
        .as_ref()
        .map(|ep| production_notes(&script.story, &ep.outline))
        .unwrap_or_default())
}
