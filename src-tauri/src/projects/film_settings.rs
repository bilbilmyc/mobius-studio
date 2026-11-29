use crate::domain::{Job, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

fn ratio_pair(value: &str) -> Option<[u32; 2]> {
    let (w, h) = value.trim().split_once([':', 'x', 'X', '×'])?;
    let w: u32 = w.trim().parse().ok()?;
    let h: u32 = h.trim().parse().ok()?;
    if w == 0 || h == 0 || w > 65535 || h > 65535 {
        return None;
    }
    let (mut a, mut b) = (w, h);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    Some([w / a, h / a])
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoIntent {
    pub ratio: Option<[u32; 2]>,
    pub keep_audio: bool,
}

impl From<&Job> for VideoIntent {
    fn from(job: &Job) -> Self {
        let config = job
            .site_options
            .as_ref()
            .map(|o| &o.config)
            .unwrap_or(&job.settings);
        let ratio = ["aspect", "ratio", "aspect_ratio"]
            .iter()
            .filter_map(|k| config.get(*k).and_then(Value::as_str))
            .chain(std::iter::once(job.size.as_str()))
            .find_map(ratio_pair);
        let keep_audio = match config.get("generate_audio") {
            Some(Value::Bool(keep)) => *keep,
            Some(Value::String(s)) => !s.eq_ignore_ascii_case("false"),
            _ => true,
        };
        Self { ratio, keep_audio }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FilmFit {
    #[default]
    Pad,
    Crop,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct FilmSettings {
    pub ratio: String,
    pub fit: FilmFit,
    pub audio: BTreeMap<String, bool>,
}

impl Default for FilmSettings {
    fn default() -> Self {
        Self {
            ratio: "request".into(),
            fit: FilmFit::Pad,
            audio: BTreeMap::new(),
        }
    }
}

impl FilmSettings {
    pub fn validate(&self) -> Result<()> {
        if !matches!(self.ratio.as_str(), "request" | "source")
            && (!self.ratio.contains(':') || ratio_pair(&self.ratio).is_none())
        {
            return Err("请选择有效的成片画幅。".into());
        }
        Ok(())
    }

    pub fn canvas(&self, first: &VideoIntent, source: [u32; 2]) -> [u32; 2] {
        let ratio = match self.ratio.as_str() {
            "source" => None,
            "request" => first.ratio,
            other => ratio_pair(other),
        };
        let even = |v: u32| v.max(2) / 2 * 2;
        let Some([w, h]) = ratio else {
            return source.map(even);
        };
        let edge = source[0].max(source[1]);
        let longest = w.max(h);
        // An even multiplier preserves the exact aspect and gives H.264 even dimensions.
        if longest <= 64 {
            let scale = even(edge / longest);
            return [w * scale, h * scale];
        }
        [w, h].map(|side| {
            even((f64::from(side) * f64::from(edge) / f64::from(longest)).round() as u32)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::SiteOptions;
    use serde_json::json;

    #[test]
    fn older_jobs_and_site_overrides_supply_film_defaults() {
        let mut job = Job {
            size: "1280x720".into(),
            ..Default::default()
        };
        assert!(VideoIntent::from(&job).keep_audio);
        assert_eq!(VideoIntent::from(&job).ratio, Some([16, 9]));
        job.settings.insert("generate_audio".into(), json!(true));
        job.site_options = Some(SiteOptions {
            config: serde_json::from_value(json!({"generate_audio":"false","ratio":"9:16"}))
                .unwrap(),
            ..Default::default()
        });
        let intent = VideoIntent::from(&job);
        assert!(!intent.keep_audio);
        let mut film: FilmSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(film.canvas(&intent, [160, 90]), [90, 160]);
        film.ratio = "source".into();
        assert_eq!(film.canvas(&intent, [160, 90]), [160, 90]);
        film.ratio = "1:1".into();
        assert_eq!(film.canvas(&intent, [160, 90]), [160, 160]);
        film.ratio = "1:0".into();
        assert!(film.validate().is_err());
    }
}
