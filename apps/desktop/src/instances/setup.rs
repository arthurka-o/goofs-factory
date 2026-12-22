//! Ready edits defaults for a checked goof version, separate from running controls.
use super::*;
use crate::integrations::local_tts;

#[derive(Clone, Debug)]
pub struct Setup {
    pub goof: String,
    pub tree: String,
    pub fields: Vec<Field>,
    defs: Value,
    values: Value,
    pub library: Vec<media::Item>,
    pub voices: Option<Vec<&'static local_tts::TtsModelSpec>>,
    active_voice: Option<&'static str>,
}

#[derive(Clone, Debug)]
pub struct Field {
    pub id: String,
    pub label: String,
    pub group: String,
    pub options: Vec<Value>,
}

impl Setup {
    pub fn selected(&self, field: &Field) -> &Value {
        let v = &self.values[&field.id];
        v.get("slot").unwrap_or(v)
    }

    pub fn replacement(&self, field: &Field) -> Option<&str> {
        self.values[&field.id].get("media")?.as_str()
    }

    pub fn voice(&self, field: &Field) -> Option<&str> {
        let models = self.voices.as_ref()?;
        let saved = self.values[&field.id]
            .get("localVoice")
            .and_then(Value::as_str);
        let requested = saved.or_else(|| self.selected(field).as_str());
        models
            .iter()
            .find(|m| Some(m.id) == requested)
            .map(|m| m.id)
            .or_else(|| {
                if saved.is_none() {
                    self.active_voice
                } else {
                    None
                }
            })
    }

    fn voice_bindings(&self) -> GoofResult<BTreeMap<String, String>> {
        let mut aliases = BTreeMap::new();
        if self.voices.is_some() {
            for field in self.fields.iter().filter(|f| f.group == "voice") {
                let alias = self
                    .selected(field)
                    .as_str()
                    .ok_or_else(|| GoofError::new("setup", "Choose a voice alias."))?;
                let model = self.voice(field).ok_or_else(|| {
                    GoofError::new(
                        "setup",
                        format!("Choose an installed voice for {} in Ready.", field.label),
                    )
                })?;
                if aliases
                    .insert(alias.to_owned(), model.to_owned())
                    .is_some_and(|other| other != model)
                {
                    return Err(GoofError::new(
                        "setup",
                        "Use distinct voice aliases for different voices.",
                    ));
                }
            }
        }
        Ok(aliases)
    }

    fn overrides(&self) -> GoofResult<BTreeMap<String, BootAsset>> {
        let mut pinned = BTreeMap::new();
        for field in &self.fields {
            let Some(hash) = self.replacement(field) else {
                continue;
            };
            let slot = self.selected(field);
            if self.fields.iter().any(|other| {
                other.id != field.id
                    && matches!(other.group.as_str(), "audio" | "image")
                    && self.selected(other) == slot
            }) {
                return Err(GoofError::new(
                    "setup",
                    "Choose separate slots for custom media.",
                ));
            }
            let item = self
                .library
                .iter()
                .find(|i| {
                    i.asset.hash == hash
                        && i.asset
                            .mime
                            .split_once('/')
                            .is_some_and(|(kind, _)| kind == field.group)
                })
                .ok_or_else(|| {
                    GoofError::new("setup", "Choose a matching file from the media library.")
                })?;
            pinned.insert(
                slot.as_str()
                    .ok_or_else(|| GoofError::new("setup", "Select a bundled slot first."))?
                    .to_owned(),
                item.asset.clone(),
            );
        }
        Ok(pinned)
    }

    fn key(&self) -> String {
        format!("studio.setup.{}.{}", self.goof, self.tree)
    }

    fn apply(&self, controls: &mut Value) {
        for field in &self.fields {
            controls[&field.id] = self.selected(field).clone();
        }
    }
}

pub(crate) fn assignment(def: &Value) -> Option<&str> {
    let group = def["group"].as_str()?.strip_prefix("ready.")?;
    match (def["kind"].as_str()?, group) {
        ("select", "audio" | "image" | "voice" | "setting") | ("toggle", "setting") => Some(group),
        _ => None,
    }
}

fn fields(defs: &Value, assets: &BTreeMap<String, BootAsset>) -> Vec<Field> {
    let list = defs["controls"].as_array().into_iter().flatten();
    list.filter_map(|def| {
        let group = assignment(def)?;
        let mime = match group {
            "setting" | "voice" => None,
            "audio" => Some("audio/"),
            "image" => Some("image/"),
            _ => return None,
        };
        let id = def["id"].as_str()?;
        let options = match def["kind"].as_str()? {
            "toggle" => vec![json!(false), json!(true)],
            "select" => def["options"]
                .as_array()?
                .iter()
                .filter(|v| {
                    mime.is_none_or(|prefix| {
                        v.as_str()
                            .and_then(|k| assets.get(k))
                            .is_some_and(|a| a.mime.starts_with(prefix))
                    })
                })
                .cloned()
                .collect(),
            _ => return None,
        };
        Some(Field {
            id: id.into(),
            label: def["label"].as_str().unwrap_or(id).into(),
            group: group.into(),
            options,
        })
    })
    .collect()
}

impl InstanceManager {
    pub fn load_setup(&self, id: &str) -> GoofResult<Setup> {
        let record = self.goofs.record(id)?;
        let validation = self.goofs.validate(id)?;
        if !validation.ok || validation.tree_sha256 != record.tree_sha256 {
            return Err(GoofError::new(
                "setup",
                "Validate this version before configuring it.",
            ));
        }
        let defs = validation.report.controls_contract.unwrap_or_default();
        let needs_assets = defs["controls"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|def| matches!(assignment(def), Some("audio" | "image")));
        let assets = if needs_assets {
            self.bundle_view("setup", &record)?.assets
        } else {
            BTreeMap::new()
        };
        self.read_setup(&record, &defs, &assets)
    }

    fn read_setup(
        &self,
        record: &GoofRecord,
        defs: &Value,
        assets: &BTreeMap<String, BootAsset>,
    ) -> GoofResult<Setup> {
        let mut setup = Setup {
            goof: record.id.clone(),
            tree: record.tree_sha256.clone(),
            fields: fields(defs, assets),
            defs: defs.clone(),
            values: json!({}),
            library: vec![],
            voices: None,
            active_voice: None,
        };
        if setup.fields.iter().any(|field| field.group == "voice")
            && self
                .core
                .storage()
                .setting("integration.tts.mode")?
                .is_some_and(|mode| mode.eq_ignore_ascii_case("local"))
        {
            let root = &self.core.paths().root;
            setup.voices = Some(local_tts::installed_models(root));
            setup.active_voice = local_tts::resolve_active_model(self.core.storage(), root, None)
                .ok()
                .map(|m| m.id);
        }
        if setup
            .fields
            .iter()
            .any(|f| matches!(f.group.as_str(), "image" | "audio"))
        {
            setup.library = media::library(&self.core)?;
        }
        if !setup.fields.is_empty() {
            let saved = self
                .core
                .storage()
                .setting(&setup.key())?
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .unwrap_or_default();
            let defaults = controls_map(defs);
            for field in &setup.fields {
                let entry = &saved[&field.id];
                let slot = entry.get("slot").unwrap_or(entry);
                let value = if field.options.contains(slot) {
                    slot
                } else {
                    &defaults[&field.id]
                };
                if field.options.contains(value) {
                    validate_control_update(defs, &field.id, value)?;
                    setup.values[&field.id] = if slot == value
                        && ((entry.get("media").is_some()
                            && matches!(field.group.as_str(), "audio" | "image"))
                            || (entry.get("localVoice").is_some() && field.group == "voice"))
                    {
                        entry.clone()
                    } else {
                        value.clone()
                    };
                }
            }
        }
        Ok(setup)
    }

    pub fn import_media(
        &self,
        setup: &mut Setup,
        id: &str,
        path: &std::path::Path,
    ) -> GoofResult<()> {
        let field = setup
            .fields
            .iter()
            .find(|f| f.id == id && f.options.contains(setup.selected(f)))
            .ok_or_else(|| GoofError::new("setup", "Select a slot first."))?;
        if self.goofs.record(&setup.goof)?.tree_sha256 != setup.tree {
            return Err(GoofError::new("setup", "Reopen setup for this version."));
        }
        let item = media::import(&self.core, path, &field.group)?;
        setup.library = media::library(&self.core)?;
        self.assign(
            setup,
            id,
            json!({"slot":setup.selected(field),"media":item.asset.hash}),
        )
    }

    pub fn assign(&self, setup: &mut Setup, id: &str, value: Value) -> GoofResult<()> {
        let slot = value.get("slot").unwrap_or(&value);
        if self.goofs.record(&setup.goof)?.tree_sha256 != setup.tree
            || !setup
                .fields
                .iter()
                .any(|f| f.id == id && f.options.contains(slot))
        {
            return Err(GoofError::new(
                "setup",
                "Reopen setup for the current version.",
            ));
        }
        validate_control_update(&setup.defs, id, slot)?;
        let mut next = setup.clone();
        next.values[id] = value;
        if next.values[id].get("localVoice").is_some()
            && !next
                .fields
                .iter()
                .any(|f| f.id == id && f.group == "voice" && next.voice(f).is_some())
        {
            return Err(GoofError::new("setup", "Refresh the installed voices."));
        }
        next.overrides()?;
        self.core
            .storage()
            .set_setting(&setup.key(), &next.values.to_string())?;
        *setup = next;
        Ok(())
    }

    pub(super) fn configure(
        &self,
        record: &GoofRecord,
        boot: &mut BootInfo,
        controls: &mut Value,
    ) -> GoofResult<()> {
        let setup = self.read_setup(record, &boot.control_defs, &boot.assets)?;
        for field in &setup.fields {
            if setup.selected(field).is_null() {
                return Err(GoofError::new(
                    "setup",
                    format!("Choose a valid {} in Ready before starting.", field.label),
                ));
            }
        }
        setup.apply(controls);
        boot.media = setup.overrides()?;
        boot.local_voices = setup.voice_bindings()?;
        boot.setup_tree = Some(record.tree_sha256.clone());
        Ok(())
    }
}
