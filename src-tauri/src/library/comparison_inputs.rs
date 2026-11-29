use crate::{
    app::Core,
    domain::{Asset, Result},
    generation::creation::remote,
    media::{formats::mime, thumbnails},
    storage::{files::content_hash, store::Store},
};
use serde::Serialize;
use std::{fs::File, path::Path};
use tauri::AppHandle;

#[derive(Serialize)]
struct InputView {
    kind: String,
    name: String,
    identity: Option<String>,
    link: bool,
    preview: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct WorkInputs {
    items: Vec<InputView>,
    mask: Option<InputView>,
}

fn describe(app: &AppHandle, store: &Store, asset: &Asset) -> InputView {
    let link = remote(&asset.path);
    let mut view = InputView {
        kind: asset.kind.clone(),
        name: asset.name.clone(),
        identity: None,
        link,
        preview: None,
    };
    if link {
        view.name = "链接素材".into();
        view.identity = content_hash(asset.path.as_bytes()).ok();
        return view;
    }
    let Ok(path) = store.input(&asset.path) else {
        return view;
    };
    if view.name.is_empty() {
        view.name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
    }
    if mime(&path).is_none_or(|(kind, _)| kind != asset.kind) {
        return view;
    }
    let Ok(file) = File::open(&path) else {
        return view;
    };
    let Ok(digest) = content_hash(file) else {
        return view;
    };
    if asset.kind == "image" {
        view.preview = store
            .reference_thumbnail(&path, &digest)
            .and_then(|thumb| thumbnails::allow(app, &thumb))
            .ok();
    }
    view.identity = Some(digest);
    view
}

#[tauri::command]
pub(crate) async fn comparison_inputs(
    app: AppHandle,
    s: Core<'_>,
    id: String,
) -> Result<WorkInputs> {
    let core = s.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = &core.store;
        let job = store.job(&id)?;
        let mut items: Vec<_> = job
            .input_assets()
            .map(|asset| describe(&app, store, asset))
            .collect();
        if let Some(path) = job.reference {
            let legacy = Asset {
                kind: "image".into(),
                name: Path::new(&path)
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                path,
            };
            items.push(describe(&app, store, &legacy));
        }
        Ok(WorkInputs {
            items,
            mask: job.mask.as_ref().map(|a| describe(&app, store, a)),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
