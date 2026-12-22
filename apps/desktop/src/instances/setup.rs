//! Ready edits defaults for a checked goof version, separate from running controls.
use super::*;

#[derive(Clone, Debug)]
pub struct Setup {
    pub goof: String,
    pub tree: String,
    pub fields: Vec<Field>,
    defs: Value,
    values: Value,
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
        &self.values[&field.id]
    }

    fn key(&self) -> String {
        format!("studio.setup.{}.{}", self.goof, self.tree)
    }

    fn apply(&self, controls: &mut Value) {
        for field in &self.fields {
            if let Some(value) = self.values.get(&field.id) {
                controls[&field.id] = value.clone();
            }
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
        };
        if setup.fields.iter().any(|field| field.group == "voice")
            && self
                .core
                .storage()
                .setting("integration.tts.mode")?
                .is_some_and(|mode| mode.eq_ignore_ascii_case("local"))
        {
            use crate::integrations::local_tts;
            let root = &self.core.paths().root;
            for field in setup
                .fields
                .iter_mut()
                .filter(|field| field.group == "voice")
            {
                field.options.retain(|value| {
                    value.as_str().is_some_and(|id| {
                        if id == "default" {
                            local_tts::resolve_active_model(self.core.storage(), root, None).is_ok()
                        } else {
                            local_tts::find(id)
                                .is_some_and(|spec| local_tts::is_installed(root, spec))
                        }
                    })
                });
            }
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
                let value = saved
                    .get(&field.id)
                    .filter(|v| field.options.contains(v))
                    .unwrap_or(&defaults[&field.id]);
                if field.options.contains(value) {
                    validate_control_update(defs, &field.id, value)?;
                    setup.values[&field.id] = value.clone();
                }
            }
        }
        Ok(setup)
    }

    pub fn assign(&self, setup: &mut Setup, id: &str, value: Value) -> GoofResult<()> {
        if self.goofs.record(&setup.goof)?.tree_sha256 != setup.tree
            || !setup
                .fields
                .iter()
                .any(|f| f.id == id && f.options.contains(&value))
        {
            return Err(GoofError::new(
                "setup",
                "Reopen setup for the current version.",
            ));
        }
        validate_control_update(&setup.defs, id, &value)?;
        let mut values = setup.values.clone();
        values[id] = value;
        self.core
            .storage()
            .set_setting(&setup.key(), &values.to_string())?;
        setup.values = values;
        Ok(())
    }

    pub(super) fn configure(
        &self,
        record: &GoofRecord,
        defs: &Value,
        assets: &BTreeMap<String, BootAsset>,
        controls: &mut Value,
    ) -> GoofResult<()> {
        let setup = self.read_setup(record, defs, assets)?;
        for field in &setup.fields {
            if setup.selected(field).is_null() {
                return Err(GoofError::new(
                    "setup",
                    format!("Choose a valid {} in Ready before starting.", field.label),
                ));
            }
        }
        setup.apply(controls);
        Ok(())
    }
}
