use super::*;

#[derive(Clone, Debug)]
pub enum Change {
    List,
    Rename { hash: String, name: String },
    Remove(String),
}

#[derive(Clone, Debug)]
pub struct Library {
    pub items: Vec<Item>,
    pub assignments: BTreeMap<String, std::collections::BTreeSet<String>>,
}

fn references(core: &AppCore) -> GoofResult<Vec<(String, String)>> {
    Ok(core.storage().with_writer(|conn|{
        let mut stmt=conn.prepare("SELECT key,value FROM settings WHERE (key GLOB 'studio.setup.*' OR key GLOB 'instance.boot.*') AND value != ''")?;
        stmt.query_map([],|r|Ok((r.get(0)?,r.get(1)?)))?.collect()
    })?)
}

fn describe(core: &AppCore, items: Vec<Item>) -> GoofResult<Library> {
    let mut result = Library {
        items,
        assignments: Default::default(),
    };
    for (key, raw) in references(core)? {
        if let Some((id, _)) = key
            .strip_prefix("studio.setup.")
            .and_then(|k| k.rsplit_once('.'))
        {
            let values: BTreeMap<String, Value> = serde_json::from_str(&raw)?;
            for value in values.values() {
                if let Some(hash) = value.get("media").and_then(Value::as_str) {
                    result
                        .assignments
                        .entry(hash.to_owned())
                        .or_default()
                        .insert(id.to_owned());
                }
            }
        }
    }
    Ok(result)
}
pub fn update(manager: &InstanceManager, change: Change) -> GoofResult<Library> {
    let core = &manager.core;
    let _guard = matches!(change, Change::Remove(_)).then(|| {
        manager
            .media_pins
            .write()
            .unwrap_or_else(|e| e.into_inner())
    });
    let mut items = library(core)?;
    let mut reset = Vec::new();
    let mut unused = None;
    match change {
        Change::List => return describe(core, items),
        Change::Rename { hash, name } => {
            let name = name.trim();
            if name.is_empty()
                || name.chars().count() > 32
                || name
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '/' | '\\'))
            {
                return Err(error(
                    "Use a name of 1–32 characters without path separators.",
                ));
            }
            let item = items
                .iter_mut()
                .find(|i| i.asset.hash == hash)
                .ok_or_else(|| error("This file is no longer in the library."))?;
            item.name = name.to_owned();
        }
        Change::Remove(hash) => {
            let Some(index) = items.iter().position(|i| i.asset.hash == hash) else {
                return Err(error("This file is no longer in the library."));
            };
            for (key, raw) in references(core)? {
                if raw.is_empty() || !raw.contains(&hash) {
                    continue;
                }
                if key.starts_with("instance.boot.") {
                    let boot: BootInfo = serde_json::from_str(&raw)
                        .map_err(|_| error("Could not check saved runs."))?;
                    if boot.media.values().any(|asset| asset.hash == hash) {
                        return Err(error(&format!(
                            "{} still uses this file. Select a different file in Configure, then start fresh.",
                            boot.name
                        )));
                    }
                } else if key.starts_with("studio.setup.") {
                    let mut data: Value = serde_json::from_str(&raw)
                        .map_err(|_| error("Could not check saved assignments."))?;
                    if let Some(fields) = data.as_object_mut() {
                        for value in fields.values_mut() {
                            if value.get("media").and_then(Value::as_str) == Some(&hash) {
                                *value = value["slot"].take();
                            }
                        }
                    }
                    reset.push((key, data.to_string()));
                }
            }
            unused = Some(path(core, &hash)?);
            items.remove(index);
        }
    }
    let encoded = serde_json::to_string(&items).map_err(|_| error("Could not save library."))?;
    core.storage().with_transaction(|conn| {
        for (key, value) in reset {
            crate::storage::upsert_setting(conn, &key, &value)?;
        }
        crate::storage::upsert_setting(conn, INDEX, &encoded)?;
        Ok(())
    })?;
    if let Some(file) = unused
        && let Err(e) = std::fs::remove_file(file)
        && e.kind() != std::io::ErrorKind::NotFound
    {
        return Err(error(
            "Removed from the library, but the local copy could not be deleted.",
        ));
    }
    describe(core, items)
}
