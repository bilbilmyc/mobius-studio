use crate::{
    app::Core,
    domain::{canonical_base, Profile, Result},
    storage::store::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SpeechConnection {
    pub base: String,
    pub model: String,
    pub default_voice: String,
    pub credential: Profile,
    pub configured: bool,
}
impl Default for SpeechConnection {
    fn default() -> Self {
        Self {
            base: "https://api.siliconflow.cn/v1".into(),
            model: "FunAudioLLM/CosyVoice2-0.5B".into(),
            default_voice: "FunAudioLLM/CosyVoice2-0.5B:anna".into(),
            credential: Default::default(),
            configured: false,
        }
    }
}
impl SpeechConnection {
    pub fn view(&self, store: &Store) -> Value {
        json!({"base":self.base,"model":self.model,"defaultVoice":self.default_voice,"configured":self.configured,"hasKey":store.vault.has(&self.credential,&self.base)})
    }
}
#[tauri::command]
pub(crate) fn speech_settings(s: Core) -> Result<Value> {
    Ok(s.store.preferences()?.speech.view(&s.store))
}
#[tauri::command]
pub(crate) fn save_speech_settings(
    s: Core,
    base: String,
    model: String,
    default_voice: String,
    key: String,
) -> Result<Value> {
    let base = canonical_base(&base)?;
    let model = model.trim();
    let voice = default_voice.trim();
    if [model, voice]
        .iter()
        .any(|v| v.is_empty() || v.len() > 512 || v.chars().any(char::is_control))
    {
        return Err("请填写有效的配音模型和默认音色 ID。".into());
    }
    let store = &s.store;
    let _lock = store.gate.lock().unwrap();
    let mut prefs = store.preferences()?;
    if base == "https://api.siliconflow.cn/v1"
        && key.trim().is_empty()
        && (prefs.speech.base != base || !store.vault.has(&prefs.speech.credential, &base))
    {
        return Err("请填写硅基流动语音服务的 API Key。".into());
    }
    let old = prefs.speech.credential;
    let credential = store.credential(&old, &base, prefs.speech.base == base, &key)?;
    prefs.speech = SpeechConnection {
        base,
        model: model.into(),
        default_voice: voice.into(),
        credential,
        configured: true,
    };
    store.commit_preferences(&prefs, &old, &prefs.speech.credential)?;
    Ok(prefs.speech.view(store))
}
