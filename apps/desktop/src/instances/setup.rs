//! Configure edits defaults for a checked goof version, separate from running controls.
use super::*;
use crate::integrations::local_tts;

pub(crate) mod triggers;

#[cfg(feature = "rune-ui")]
#[derive(Clone, Debug, Default)]
pub enum Rewards {
    #[default]
    Idle,
    Loading,
    Ready(Vec<(String, String, u64)>),
    Failed(String),
}

#[derive(Clone, Debug)]
pub struct Setup {
    #[cfg(feature = "rune-ui")]
    pub rewards: Rewards,
    pub goof: String,
    pub tree: String,
    pub configured: bool,
    pub draft: uuid::Uuid,
    pub images: BTreeMap<String, std::path::PathBuf>,
    pub fields: Vec<Field>,
    defs: Value,
    values: Value,
    saved: Arc<Value>,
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
    pub range: Option<(f64, f64, f64)>,
    pub text: bool,
    pub collection: Option<(usize, usize)>,
    pub argument: Option<(String, String)>,
    pub binding: Option<String>,
}

impl Field {
    pub fn reward(&self) -> bool {
        self.group == "trigger"
            && self.text
            && self.binding.as_ref().is_some_and(|b| {
                self.id == format!("{b}_reward_id") || self.id == format!("{b}_reward_title")
            })
    }

    pub fn input(&self) -> bool {
        (self.text && !self.reward()) || (self.group == "trigger" && self.range.is_some())
    }

    fn accepts(&self, value: &Value) -> bool {
        if self.collection.is_some() {
            value.is_array()
        } else if self.text {
            value.is_string()
        } else if self.range.is_some() {
            value.as_f64().is_some_and(f64::is_finite)
        } else {
            self.options.contains(value)
        }
    }
}

fn settings_key(goof: &str, tree: &str) -> String {
    format!("studio.setup.{goof}.{tree}")
}

#[cfg(feature = "rune-ui")]
pub(crate) fn trigger_fields(controls: &Value) -> Value {
    let fields = controls
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, value)| {
            triggers::studio_field(key)
                || (key.ends_with("_enabled") && value.is_boolean())
                || (value.is_string()
                    && ["_command", "_reward_title", "_reward_id", "_audience"]
                        .iter()
                        .any(|suffix| key.ends_with(suffix)))
        });
    Value::Object(
        fields
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    )
}

pub(crate) fn saved_setup(
    storage: &crate::storage::Storage,
    record: &GoofRecord,
) -> GoofResult<Option<Value>> {
    Ok(storage
        .setting(&settings_key(&record.id, &record.tree_sha256))?
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(Value::is_object))
}

impl Setup {
    fn index_images(&mut self, core: &AppCore) {
        for item in &self.library {
            if item.asset.mime == "image/png"
                && let Ok(path) = media::path(core, &item.asset.hash)
            {
                self.images
                    .insert(format!("media:{}", item.asset.hash), path);
            }
        }
    }
    pub fn preview(&self, f: &Field) -> Option<&std::path::PathBuf> {
        if f.group != "image" {
            return None;
        }
        if let Some(hash) = self.replacement(f) {
            self.images.get(&format!("media:{hash}"))
        } else {
            self.images.get(self.selected(f).as_str()?)
        }
    }
    #[cfg(feature = "rune-ui")]
    pub(crate) fn controls(&self, editing: bool) -> (&Value, &Value) {
        (&self.defs, if editing { &self.values } else { &self.saved })
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn discard(&mut self) {
        self.replace_draft((*self.saved).clone());
    }

    fn replace_draft(&mut self, values: Value) {
        self.values = values;
        self.draft = uuid::Uuid::new_v4();
        #[cfg(feature = "rune-ui")]
        {
            self.rewards = Rewards::Idle;
        }
    }

    #[cfg(feature = "rune-ui")]
    pub fn choose_reward(&mut self, binding: &str, id: &str) {
        let key = format!("{binding}_reward_id");
        if !self.fields.iter().any(|f| f.id == key && f.reward()) {
            return;
        }
        let Rewards::Ready(list) = &self.rewards else {
            return;
        };
        if let Some((_, title, _)) = list.iter().find(|r| r.0 == id) {
            self.values[&key] = json!(id);
            self.values[format!("{binding}_reward_title")] = json!(title);
        }
    }

    #[cfg(feature = "rune-ui")]
    pub fn toggle_trigger(&mut self, id: &str) {
        triggers::toggle(&self.defs, &mut self.values, id);
    }

    #[cfg(feature = "rune-ui")]
    pub fn toggle_audience(&mut self, id: &str, role: &str) {
        let Some(field) = self
            .fields
            .iter()
            .find(|f| f.id == id && f.group == "trigger" && f.id.ends_with("_audience"))
        else {
            return;
        };
        let current = self.selected(field).as_str().unwrap_or_default();
        let mut next = if role == "Everyone" {
            if current == "Everyone" {
                String::new()
            } else {
                "Everyone".to_owned()
            }
        } else {
            ["Subscribers", "VIPs", "Moderators"]
                .into_iter()
                .filter(|name| current.split(" or ").any(|r| r == *name) != (*name == role))
                .collect::<Vec<_>>()
                .join(" or ")
        };
        if next.is_empty() {
            next = "Nobody".into();
        }
        if field.options.iter().any(|v| v == &next) {
            self.values[id] = Value::String(next);
        }
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn unlinked_title(&self, field: &Field) -> bool {
        field.reward()
            && field.binding.as_ref().is_some_and(|binding| {
                field.id == format!("{binding}_reward_title")
                    && self.values[format!("{binding}_reward_id")] == ""
            })
    }

    pub fn selected(&self, field: &Field) -> &Value {
        selected_slot(&self.values, field)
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
                        format!(
                            "Choose an installed voice for {} in Configure.",
                            field.label
                        ),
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
            if shared_slot(&self.fields, &self.values, field) {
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
        settings_key(&self.goof, &self.tree)
    }

    fn apply(&self, controls: &mut Value) {
        for field in &self.fields {
            controls[&field.id] = self.selected(field).clone();
        }
    }

    #[cfg(feature = "test-tooling")]
    pub(super) fn simulation_controls(&self) -> GoofResult<Value> {
        validate_setup(self)?;
        let mut controls = controls_map(&self.defs);
        self.apply(&mut controls);
        Ok(controls)
    }
}

#[cfg(feature = "rune-ui")]
pub(crate) fn manual_controls(defs: &Value) -> bool {
    defs["controls"].as_array().is_some_and(|controls| {
        controls
            .iter()
            .any(|d| assignment(d).is_none() && d["id"].is_string())
    })
}

pub(crate) fn assignment(def: &Value) -> Option<&str> {
    let group = def["group"].as_str()?.strip_prefix("ready.")?;
    match (def["kind"].as_str()?, group) {
        ("text" | "toggle" | "select" | "slider", "trigger")
        | ("slider", "argument")
        | ("select", "audio" | "image" | "voice" | "setting")
        | ("toggle" | "slider" | "text" | "collection", "setting") => Some(group),
        _ => None,
    }
}

fn selected_slot<'a>(values: &'a Value, field: &Field) -> &'a Value {
    let v = &values[&field.id];
    v.get("slot").unwrap_or(v)
}

fn shared_slot(fields: &[Field], values: &Value, field: &Field) -> bool {
    let cue = selected_slot(values, field);
    fields.iter().any(|other| {
        other.id != field.id
            && matches!(other.group.as_str(), "audio" | "image")
            && selected_slot(values, other) == cue
    })
}

// Use the same bundled audio and valid defaults as Configure, including generated cues.
pub(crate) fn recording_slots(
    dir: &std::path::Path,
    artifact: &crate::goofs::sidecar_job::BundleArtifact,
    defs: &Value,
) -> GoofResult<Vec<String>> {
    let view = InstanceManager::read_view(dir, artifact)?;
    let defaults = controls_map(defs);
    let fields = fields(defs, &view.assets);
    Ok(fields
        .iter()
        .filter_map(|field| {
            let cue = &defaults[&field.id];
            if field.group != "audio"
                || !field.accepts(cue)
                || shared_slot(&fields, &defaults, field)
            {
                return None;
            }
            cue.as_str().map(str::to_owned)
        })
        .collect())
}

fn fields(defs: &Value, assets: &BTreeMap<String, BootAsset>) -> Vec<Field> {
    let list = defs["controls"].as_array().into_iter().flatten();
    list.filter_map(|def| {
        let group = assignment(def)?;
        let mime = match group {
            "trigger" | "argument" | "setting" | "voice" => None,
            "audio" => Some("audio/"),
            "image" => Some("image/"),
            _ => return None,
        };
        let id = def["id"].as_str()?;
        let kind = def["kind"].as_str()?;
        let range = if kind == "slider" {
            let min = def["min"].as_f64()?;
            let max = def["max"].as_f64()?;
            if !min.is_finite() || !max.is_finite() || min >= max {
                return None;
            }
            let step = def["step"]
                .as_f64()
                .filter(|step| step.is_finite() && *step > 0.0)
                .unwrap_or(1.0);
            Some((min, max, step))
        } else {
            None
        };
        let options = match kind {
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
            "slider" | "text" | "collection" => vec![],
            _ => return None,
        };
        Some(Field {
            id: id.into(),
            label: def["label"].as_str().unwrap_or(id).into(),
            group: group.into(),
            options,
            range,
            text: kind == "text",
            collection: if kind == "collection" {
                Some(collection_bounds(def)?)
            } else {
                None
            },
            binding: def["bindingId"].as_str().map(str::to_owned),
            argument: if group == "argument" {
                Some((
                    def["command"]
                        .as_str()
                        .or_else(|| def["reward"].as_str())
                        .map(str::to_owned)
                        .or_else(|| def["cheer"].as_u64().map(|n| format!("Cheer · {n}+ bits")))?,
                    def["actionLabel"].as_str()?.into(),
                ))
            } else {
                None
            },
        })
    })
    .collect()
}

fn merge_values(setup: &Setup, defaults: &Value, saved: &Value) -> GoofResult<Value> {
    let mut values = json!({});
    for field in &setup.fields {
        let entry = &saved[&field.id];
        let slot = entry.get("slot").unwrap_or(entry);
        let fallback = &defaults[&field.id];
        let chosen = if field.accepts(slot) { slot } else { fallback };
        if !field.accepts(chosen) {
            continue;
        }
        validate_control_update(&setup.defs, &field.id, chosen)?;
        values[&field.id] = if slot == chosen
            && ((entry.get("media").is_some() && matches!(field.group.as_str(), "audio" | "image"))
                || (entry.get("localVoice").is_some() && field.group == "voice"))
        {
            entry.clone()
        } else {
            chosen.clone()
        };
    }
    triggers::project(&mut values, &triggers::disabled(&setup.defs, saved));
    Ok(values)
}

fn validate_setup(setup: &Setup) -> GoofResult<()> {
    for field in &setup.fields {
        let value = setup.selected(field);
        if value.is_null() || !field.accepts(value) {
            return Err(GoofError::new(
                "setup",
                format!("Choose a valid {} in Configure before saving.", field.label),
            ));
        }
        validate_control_update(&setup.defs, &field.id, value)?;
    }
    let mut commands = HashSet::new();
    for field in setup
        .fields
        .iter()
        .filter(|f| f.group == "trigger" && f.text && !f.reward())
    {
        let command = setup.selected(field).as_str().unwrap_or_default();
        if !commands.insert(command.to_ascii_lowercase()) {
            return Err(GoofError::new(
                "setup",
                "Choose a different command for each chat trigger.",
            ));
        }
    }
    setup.overrides()?;
    setup.voice_bindings()?;
    Ok(())
}

#[cfg(feature = "rune-ui")]
#[derive(Debug, Clone)]
pub struct ExamplePanel {
    pub manifest: goofs_protocol::PanelManifest,
    pub images: BTreeMap<String, std::path::PathBuf>,
}

#[cfg(feature = "rune-ui")]
impl ExamplePanel {
    // Bundled examples have no installed panel. Keep their checked tree local to this run.
    fn checked(
        record: &GoofRecord,
        panel: Option<&goofs_protocol::PanelManifest>,
    ) -> Option<Arc<Self>> {
        let manifest = panel.filter(|_| record.bundled_content())?;
        let images = crate::goofs::panel::bundled_panel_images(&record.path).ok()?;
        crate::goofs::panel::validate_panel_image_aliases(&manifest.tree, &images).ok()?;
        Some(Arc::new(Self {
            manifest: manifest.clone(),
            images,
        }))
    }
}

#[cfg(feature = "rune-ui")]
pub(crate) fn panel_action(
    storage: &crate::storage::Storage,
    panel_id: &str,
    action_id: &str,
    payload: Option<Value>,
    example: Option<&ExamplePanel>,
) -> GoofResult<goofs_protocol::PanelAction> {
    match example {
        Some(ex) if ex.manifest.panel_id == panel_id => {
            crate::goofs::panel::check_declared_action(&ex.manifest, action_id, payload)
        }
        Some(_) => Err(GoofError::new(
            "panel_inactive",
            "The selected goof changed.",
        )),
        None => crate::goofs::panel::checked_action(storage, panel_id, action_id, payload),
    }
}

pub(super) struct StudioBuild {
    #[cfg(feature = "test-tooling")]
    pub(super) probe_panel: Option<goofs_protocol::PanelManifest>,
    #[cfg(feature = "rune-ui")]
    example_panel: Option<Arc<ExamplePanel>>,
    path: std::path::PathBuf,
    pub(super) manifest: goofs_protocol::GoofManifest,
    pub(super) contract: Option<goofs_protocol::StateContract>,
    pub(super) defs: Value,
    pub(super) view: Option<BundledView>,
    pub(super) initial: Value,
    pub(super) logic: LogicBundle,
}

#[cfg(feature = "rune-ui")]
impl StudioBuild {
    pub(super) fn session_panel(
        &self,
        core: &AppCore,
        boot: &BootInfo,
    ) -> Option<Arc<ExamplePanel>> {
        let mut panel = self.example_panel.clone()?;
        // A bundled panel uses the default slot as its thumbnail. Show this run's pinned assignment.
        let source = &self.example_panel.as_ref()?.images;
        for def in self.defs["controls"].as_array().into_iter().flatten() {
            if assignment(def) != Some("image") {
                continue;
            }
            let (Some(key), Some(slot)) = (def["id"].as_str(), def["default"].as_str()) else {
                continue;
            };
            let Some(chosen) = boot.controls[key].as_str() else {
                continue;
            };
            let path = if let Some(asset) = boot.media.get(chosen) {
                media::path(core, &asset.hash).ok()
            } else {
                source.get(chosen).cloned()
            };
            if let Some(path) = path
                && source.get(slot) != Some(&path)
            {
                Arc::make_mut(&mut panel).images.insert(slot.into(), path);
            }
        }
        Some(panel)
    }
}

impl InstanceManager {
    // Share only the last checked build. Consent, grants, stored settings and media are read afresh.
    pub(super) fn studio_build(
        &self,
        record: &GoofRecord,
    ) -> GoofResult<(Arc<StudioBuild>, GrantSet)> {
        let consent = self.goofs.runtime_consent_for(record)?;
        let grants = grants_for(
            record,
            consent.as_deref().unwrap_or(&record.authoring.permissions),
        )?;
        if record.authoring.extensions.is_empty()
            && let Some(build) = self
                .studio
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
            && build.logic.build_id == record.tree_sha256
            && build.path == record.path
        {
            return Ok((build.clone(), grants));
        }
        Ok((self.checked_build(record, true)?, grants))
    }

    pub(super) fn checked_build(
        &self,
        record: &GoofRecord,
        studio_only: bool,
    ) -> GoofResult<Arc<StudioBuild>> {
        let build =
            self.goofs
                .with_checked_artifacts(record, studio_only, |candidate, manifest| {
                    let report = &candidate.report;
                    let logic = {
                        let artifact = report
                            .checks
                            .logic_bundle
                            .as_ref()
                            .ok_or_else(|| GoofError::new("setup", "Missing checked logic."))?;
                        let source = std::fs::read_to_string(&artifact.out_file)?;
                        if fingerprint_bytes(source.as_bytes()) != artifact.digest {
                            return Err(GoofError::new("setup", "The checked logic changed."));
                        }
                        LogicBundle::new(&record.id, &record.tree_sha256, source)
                    };
                    let view = report
                        .checks
                        .view_bundle
                        .as_ref()
                        .map(|artifact| Self::read_view(&candidate.source, artifact))
                        .transpose()?;
                    Ok(Arc::new(StudioBuild {
                        #[cfg(feature = "test-tooling")]
                        probe_panel: report.checks.panel.clone(),
                        #[cfg(feature = "rune-ui")]
                        example_panel: ExamplePanel::checked(record, report.checks.panel.as_ref()),
                        path: record.path.clone(),
                        manifest,
                        contract: report.state_contract.clone(),
                        defs: report
                            .controls_contract
                            .clone()
                            .unwrap_or_else(|| json!({"controls":[]})),
                        view,
                        initial: report.initial_state.clone().unwrap_or_else(|| json!({})),
                        logic,
                    }))
                })?;
        if self.goofs.record(&record.id)?.tree_sha256 != build.logic.build_id {
            return Err(GoofError::new(
                "setup",
                "The goof changed. Reopen Configure.",
            ));
        }
        *self.studio.lock().unwrap_or_else(|e| e.into_inner()) = Some(build.clone());
        Ok(build)
    }

    pub fn load_setup(&self, id: &str) -> GoofResult<Setup> {
        let record = self.goofs.record(id)?;
        let (build, _) = self.studio_build(&record)?;
        let assets = build.view.as_ref().map(|v| &v.assets);
        let mut setup =
            self.read_setup(&record, &build.defs, assets.unwrap_or(&BTreeMap::new()))?;
        setup.saved = Arc::new(setup.values.clone());
        Ok(setup)
    }

    fn read_setup(
        &self,
        record: &GoofRecord,
        defs: &Value,
        assets: &BTreeMap<String, BootAsset>,
    ) -> GoofResult<Setup> {
        let mut setup = Setup {
            #[cfg(feature = "rune-ui")]
            rewards: Rewards::Idle,
            goof: record.id.clone(),
            tree: record.tree_sha256.clone(),
            configured: false,
            draft: uuid::Uuid::new_v4(),
            images: if defs["controls"]
                .as_array()
                .is_some_and(|ds| ds.iter().any(|d| assignment(d) == Some("image")))
            {
                crate::goofs::panel::bundled_panel_images(&record.path)?
            } else {
                BTreeMap::new()
            },
            fields: fields(defs, assets),
            defs: defs.clone(),
            values: json!({}),
            saved: Arc::default(),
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
            setup.index_images(&self.core);
        }
        let stored = saved_setup(self.core.storage(), record)?;
        setup.configured = stored.is_some();
        if !setup.fields.is_empty() {
            let defaults = controls_map(defs);
            let saved = stored.unwrap_or_else(|| json!({}));
            let values = merge_values(&setup, &defaults, &saved)?;
            setup.values = values;
        }
        Ok(setup)
    }

    fn ensure_setup_version(&self, setup: &Setup) -> GoofResult<()> {
        if self.goofs.record(&setup.goof)?.tree_sha256 != setup.tree {
            return Err(GoofError::new(
                "setup",
                "Reopen setup for the current version.",
            ));
        }
        Ok(())
    }

    pub fn save_setup(&self, setup: &mut Setup) -> GoofResult<bool> {
        self.ensure_setup_version(setup)?;
        validate_setup(setup)?;
        let key = setup.key();
        let encoded = serde_json::to_string(&setup.values)?;
        let changed = self.core.storage().setting(&key)?.as_deref() != Some(encoded.as_str());
        if changed {
            self.core.storage().with_transaction(|conn| {
                crate::storage::upsert_setting(conn, &key, &encoded)?;
                Ok(())
            })?;
        }
        setup.saved = Arc::new(setup.values.clone());
        setup.configured = true;
        Ok(changed)
    }

    pub fn reset_setup(&self, setup: &mut Setup) -> GoofResult<()> {
        self.ensure_setup_version(setup)?;
        let defaults = controls_map(&setup.defs);
        let values = merge_values(setup, &defaults, &json!({}))?;
        setup.replace_draft(values);
        Ok(())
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
        let slot = setup.selected(field).clone();
        let item = media::import(&self.core, path, &field.group)?;
        setup.library = media::library(&self.core)?;
        setup.index_images(&self.core);
        self.assign(setup, id, json!({"slot":slot,"media":item.asset.hash}))
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn sample(
        &self,
        setup: &Setup,
        id: &str,
        player: &audition::Audition,
    ) -> GoofResult<()> {
        let Some(field) = setup
            .fields
            .iter()
            .find(|f| f.id == id && f.group == "audio")
        else {
            return Ok(());
        };
        let missing = || GoofError::new("setup", "Choose a valid audio clip.");
        let slot = setup.selected(field).as_str().ok_or_else(missing)?;
        let bytes = if let Some(asset) = setup.overrides()?.get(slot) {
            media::read(&self.core, asset)?
        } else {
            let record = self.goofs.record(&setup.goof)?;
            if record.tree_sha256 != setup.tree {
                return Err(missing());
            }
            let (build, _) = self.studio_build(&record)?;
            let view = build.view.as_ref().ok_or_else(missing)?;
            let asset = view
                .assets
                .get(slot)
                .filter(|a| a.mime.starts_with("audio/"))
                .ok_or_else(missing)?;
            view.asset_bytes
                .get(&asset.hash)
                .ok_or_else(missing)?
                .clone()
        };
        if audition::Audition::enabled(self.test_mode) {
            player.play(bytes, 1., true);
        }
        Ok(())
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn edit_setup(&self, setup: &mut Setup, id: &str, edit: Value) -> GoofResult<()> {
        let field = setup
            .fields
            .iter()
            .find(|f| {
                f.id == id && (f.input() || setup.unlinked_title(f) || f.collection.is_some())
            })
            .ok_or_else(|| GoofError::new("setup", "Reopen Configure."))?;
        let value = if let Some((min, max, _)) = field.range {
            let number = edit
                .as_str()
                .unwrap_or_default()
                .trim()
                .parse::<u64>()
                .ok()
                .filter(|n| (*n as f64) >= min && (*n as f64) <= max)
                .ok_or_else(|| {
                    GoofError::new(
                        "setup",
                        format!("{} needs a whole number from {min} to {max}.", field.label),
                    )
                })?;
            json!(number)
        } else {
            edit
        };
        validate_control_update(&setup.defs, id, &value)?;
        setup.values[id] = value;
        Ok(())
    }

    pub fn assign(&self, setup: &mut Setup, id: &str, value: Value) -> GoofResult<()> {
        let slot = value.get("slot").unwrap_or(&value);
        if self.goofs.record(&setup.goof)?.tree_sha256 != setup.tree
            || !setup.fields.iter().any(|f| f.id == id && f.accepts(slot))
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
        *setup = next;
        Ok(())
    }

    pub(super) fn configure(
        &self,
        record: &GoofRecord,
        boot: &mut BootInfo,
        controls: &mut Value,
        resuming: bool,
    ) -> GoofResult<()> {
        let mut setup = self.read_setup(record, &boot.control_defs, &boot.assets)?;
        if resuming && !setup.configured {
            let mut previous = controls.clone();
            triggers::project(&mut previous, &boot.disabled_triggers);
            setup.values = merge_values(&setup, &setup.values, &previous)?;
            validate_setup(&setup)?;
        }
        for field in &setup.fields {
            if setup.selected(field).is_null() {
                return Err(GoofError::new(
                    "setup",
                    format!(
                        "Choose a valid {} in Configure before starting.",
                        field.label
                    ),
                ));
            }
        }
        boot.disabled_triggers = triggers::disabled(&setup.defs, &setup.values);
        setup.apply(controls);
        boot.media = setup.overrides()?;
        boot.local_voices = setup.voice_bindings()?;
        boot.setup_tree = Some(record.tree_sha256.clone());
        Ok(())
    }
}
