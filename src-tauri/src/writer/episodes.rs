use super::{
    episode_edits::review_board,
    episode_prompts,
    provider::{completion_text, WriterTarget},
    script_runs::{RunStatus, ScriptRun},
};
use crate::{
    app::Core,
    diagnostics,
    domain::{id, valid_id, Result},
    generation::jobs::Studio,
    projects::{
        episode::{required, Episode, Outline},
        screenplay::{Screenplay, Script},
    },
    storage::{
        files::{read, save},
        store::Store,
    },
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::PathBuf, sync::Mutex};

pub(super) struct EpisodeWork<'a> {
    active: &'a Mutex<HashSet<String>>,
    id: String,
}
impl<'a> EpisodeWork<'a> {
    pub fn begin(core: &'a Studio, id: &str) -> Result<Self> {
        if !valid_id(id) {
            return Err("短剧编号无效。".into());
        }
        if !core.episode_work.lock().unwrap().insert(id.into()) {
            return Err("这份短剧的上一项操作还在进行。".into());
        }
        Ok(Self {
            active: &core.episode_work,
            id: id.into(),
        })
    }
}
impl Drop for EpisodeWork<'_> {
    fn drop(&mut self) {
        self.active.lock().unwrap().remove(&self.id);
    }
}

#[derive(Serialize, Deserialize)]
struct Draft {
    id: String,
    created: i64,
    revision: u32,
    brief: String,
    seconds: u16,
    outline: Outline,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    board: Option<Screenplay>,
}
impl Draft {
    fn path(store: &Store, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err("短剧构想编号无效。".into());
        }
        Ok(store.home.join("短剧构想").join(format!("{id}.json")))
    }
    fn load(store: &Store, id: &str) -> Result<Self> {
        let draft: Self = read(&Self::path(store, id)?)?;
        if draft.id != id {
            return Err("短剧构想编号不匹配。".into());
        }
        Ok(draft)
    }
    fn save(&self, store: &Store) -> Result<()> {
        let dest = Self::path(store, &self.id)?;
        fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
        save(&dest, self)
    }
    fn view(&self) -> Value {
        json!({"id":self.id,"created":self.created,"revision":self.revision,"brief":self.brief,"seconds":self.seconds,
            "outline":self.outline,"hasBoard":self.board.is_some()})
    }
}

fn decode<T: DeserializeOwned>(reply: &Value) -> Result<T> {
    let text = completion_text(reply)?;
    let body = text
        .strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
        .and_then(|v| v.trim().strip_suffix("```"))
        .unwrap_or(&text);
    serde_json::from_str(body.trim()).map_err(|_| "模型返回的短剧格式不完整，请重新尝试。".into())
}
fn messages(system: &str, input: Value) -> Value {
    json!({"messages":[{"role":"system","content":system},{"role":"user","content":input.to_string()}],
        "response_format":{"type":"json_object"}})
}
pub(super) async fn request_json<T: DeserializeOwned>(
    core: &Studio,
    target: &WriterTarget,
    system: &str,
    input: Value,
) -> Result<T> {
    let (_, reply) = core
        .prepare_writer_request(messages(system, input), Some(target))?
        .with_timeout(std::time::Duration::from_secs(4 * 60))
        .send()
        .await?;
    decode(&reply)
}

#[tauri::command]
pub(crate) fn list_episode_drafts(s: Core) -> Result<Vec<Value>> {
    let dir = s.store.home.join("短剧构想");
    if !dir.is_dir() {
        return Ok(vec![]);
    }
    let mut drafts = vec![];
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|id| valid_id(id))
        else {
            continue;
        };
        if !s
            .store
            .home
            .join("剧本")
            .join(format!("{id}.json"))
            .is_file()
        {
            match Draft::load(&s.store, id) {
                Ok(draft) => drafts.push((draft.created, draft.view())),
                Err(_) => diagnostics::failure("episode-draft-read", "短剧构想文件无效"),
            }
        }
    }
    drafts.sort_by_key(|d| std::cmp::Reverse(d.0));
    Ok(drafts.into_iter().map(|d| d.1).collect())
}

#[derive(Deserialize)]
pub(crate) struct PlanInput {
    id: String,
    revision: u32,
    brief: String,
    seconds: u16,
    #[serde(default)]
    feedback: String,
}
#[tauri::command]
pub(crate) async fn plan_episode(
    s: Core<'_>,
    input: PlanInput,
    target: WriterTarget,
) -> Result<Value> {
    let _busy = EpisodeWork::begin(&s, &input.id)?;
    if !required(&input.brief, 12000)
        || !(15..=180).contains(&input.seconds)
        || input.feedback.chars().count() > 4000
    {
        return Err("请写下故事想法，目标片长可选 15–180 秒。".into());
    }
    let dest = Draft::path(&s.store, &input.id)?;
    if s.script_runs
        .get(&input.id)
        .is_some_and(|r| matches!(r.status, RunStatus::Writing | RunStatus::Done))
        || s.store
            .home
            .join("剧本")
            .join(format!("{}.json", input.id))
            .is_file()
    {
        return Err("这份故事已进入分镜阶段，请打开对应剧本。".into());
    }
    let old = if dest.exists() {
        Some(Draft::load(&s.store, &input.id)?)
    } else {
        None
    };
    if old.as_ref().map_or(0, |d| d.revision) != input.revision {
        return Err("故事已经更新，请重新打开最新构想。".into());
    }
    if old.is_some() && input.feedback.trim().is_empty() {
        return Err("请填写你希望故事怎样调整。".into());
    }
    let mut outline: Outline = request_json(
        &s,
        &target,
        episode_prompts::OUTLINE,
        json!({
            "brief": input.brief.trim(), "seconds": input.seconds,
            "previous": old.as_ref().map(|d| &d.outline), "feedback": input.feedback.trim(),
        }),
    )
    .await?;
    outline.fit(input.seconds)?;
    let draft = Draft {
        id: input.id,
        created: old
            .as_ref()
            .map_or_else(|| chrono::Utc::now().timestamp_millis(), |d| d.created),
        revision: input.revision + 1,
        brief: input.brief.trim().into(),
        seconds: input.seconds,
        outline,
        board: None,
    };
    draft.save(&s.store)?;
    Ok(draft.view())
}

#[tauri::command]
pub(crate) async fn start_episode_run(
    s: Core<'_>,
    draft_id: String,
    revision: u32,
    target: WriterTarget,
) -> Result<ScriptRun> {
    let core = s.inner().clone();
    let _busy = EpisodeWork::begin(&s, &draft_id)?;
    let previous = s.script_runs.get(&draft_id);
    if let Some(run) = &previous {
        if matches!(run.status, RunStatus::Writing | RunStatus::Done) {
            return Ok(run.clone());
        }
    }
    let mut draft = Draft::load(&s.store, &draft_id)?;
    if draft.revision != revision {
        return Err("故事方案已经更新，请重新确认。".into());
    }
    let prepared = if draft.board.is_none() {
        Some(core.prepare_writer_request(
            messages(
                episode_prompts::BOARD,
                json!({"brief":draft.brief,"seconds":draft.seconds,"outline":draft.outline}),
            ),
            Some(&target),
        )?)
    } else {
        None
    };
    let run = ScriptRun {
        id: draft_id,
        created: chrono::Utc::now().timestamp_millis(),
        brief: draft.brief.clone(),
        count: draft.outline.beats.len(),
        model: match (&prepared, &previous) {
            (None, Some(board)) => board.model.clone(),
            _ => target.model.clone(),
        },
        service: prepared
            .as_ref()
            .map(|req| req.service.clone())
            .or_else(|| previous.as_ref().map(|board| board.service.clone()))
            .unwrap_or_default(),
        status: RunStatus::Writing,
        title: draft.outline.title.clone(),
        error: String::new(),
        phase: Some(
            if prepared.is_some() {
                "board"
            } else {
                "review"
            }
            .into(),
        ),
    };
    run.save(&s.store)?;
    s.script_runs.remember(run.clone());
    s.changed();
    let mut task = run.clone();
    tauri::async_runtime::spawn(async move {
        let result: Result<Script> = async {
            if let Some(request) = prepared {
                let (_, reply) = request.send().await?;
                let mut story: Screenplay = decode(&reply)?;
                if story.scenes.len() != draft.outline.beats.len() {
                    return Err(format!(
                        "模型返回 {} 镜，已采用的方案有 {} 镜。可以从已保存的故事重试。",
                        story.scenes.len(),
                        draft.outline.beats.len()
                    ));
                }
                story.title.clone_from(&draft.outline.title);
                for (scene, beat) in story.scenes.iter_mut().zip(&draft.outline.beats) {
                    scene.id = id();
                    scene.seconds = Some(beat.seconds);
                }
                story.validate()?;
                draft.board = Some(story);
                draft.save(&core.store)?;
                task.phase = Some("review".into());
                task.save(&core.store)?;
                core.script_runs.remember(task.clone());
                core.changed();
            }
            let story = draft.board.take().ok_or("短剧分镜草稿缺失。")?;
            let mut script = Script {
                id: task.id.clone(),
                created: task.created,
                model: task.model.clone(),
                brief: task.brief.clone(),
                finals: Default::default(),
                film: Default::default(),
                dubbing: Default::default(),
                story,
                episode: Some(Episode {
                    seconds: draft.seconds,
                    outline: draft.outline,
                    reviewed: false,
                    notes: vec![],
                }),
            };
            if let Err(error) = review_board(&core, &mut script, &target).await {
                diagnostics::failure("episode-review", &error);
            }
            core.store.save_script(&script)?;
            if let Ok(path) = Draft::path(&core.store, &task.id) {
                if let Err(e) = fs::remove_file(path) {
                    diagnostics::failure("episode-draft-cleanup", &e.to_string());
                }
            }
            Ok(script)
        }
        .await;
        let _ = core.finish_script(task, result);
    });
    Ok(run)
}
