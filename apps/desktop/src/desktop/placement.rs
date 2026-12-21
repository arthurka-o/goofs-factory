//! Studio owns the OBS browser source. A goof only draws inside its transparent canvas.

use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::{Value, json};

use super::{
    ObsBackend, ObsRequest, ObsRuntime, ObsWebSocketClient, ObsWriteMode, is_loopback_url,
    obs_error,
};
use crate::goofs::error::{GoofError, GoofResult};

#[derive(Debug, Clone, Default)]
pub struct PlacementView {
    pub instance_id: String,
    pub scenes: Vec<String>,
    pub scene: String,
    pub sources: Vec<(i64, String)>,
    pub preview: Option<String>,
    pub canvas: [f32; 2],
    pub region: [f32; 4],
    pub selected: Option<i64>,
    pub status: String,
    pub following: bool,
}

#[derive(Debug, Clone)]
pub enum PlacementAction {
    Scenes,
    Scene(String),
    Preview(i64),
    Add {
        scene: String,
        source: i64,
        region: [f32; 4],
    },
    Stop,
}

#[derive(Clone, Default)]
pub(super) struct Placement {
    view: PlacementView,
    client: Weak<ObsWebSocketClient>,
    target: Option<Item>,
    generation: Arc<()>,
}

#[derive(Clone, PartialEq)]
struct Item {
    id: i64,
    name: String,
    uuid: Option<String>,
}

fn error(message: &str) -> GoofError {
    GoofError::new("obs_placement", message.to_string())
}

impl Item {
    fn parse(item: &Value) -> Option<Self> {
        Some(Self {
            id: item["sceneItemId"].as_i64()?,
            name: item["sourceName"].as_str()?.to_owned(),
            uuid: item["sourceUuid"].as_str().map(String::from),
        })
    }

    fn find<'a>(&self, items: &'a [Value]) -> GoofResult<&'a Value> {
        items
            .iter()
            .find(|i| Self::parse(i).as_ref() == Some(self))
            .ok_or_else(|| error("The scene item changed or disappeared. Choose the source again."))
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn read(item: &Value) -> GoofResult<Self> {
        let t = &item["sceneItemTransform"];
        let unsupported = || {
            error("Use manual placement for grouped, cropped, rotated, flipped or fitted sources.")
        };
        if item["isGroup"] == true
            || t["rotation"].as_f64().unwrap_or_default() != 0.0
            || ["cropLeft", "cropTop", "cropRight", "cropBottom"]
                .iter()
                .any(|k| t[*k].as_f64().unwrap_or_default() != 0.0)
            || ["scaleX", "scaleY"]
                .iter()
                .any(|k| t[*k].as_f64().unwrap_or(1.0) <= 0.0)
        {
            return Err(unsupported());
        }
        let (width, height) = match t["boundsType"].as_str() {
            Some("OBS_BOUNDS_NONE") => ("width", "height"),
            Some("OBS_BOUNDS_STRETCH") => ("boundsWidth", "boundsHeight"),
            _ => return Err(unsupported()),
        };
        let w = t[width].as_f64().ok_or_else(unsupported)?;
        let h = t[height].as_f64().ok_or_else(unsupported)?;
        if w < 1.0 || h < 1.0 || w > 8192.0 || h > 8192.0 {
            return Err(error(
                "The source has no usable size. Check its dimensions in OBS.",
            ));
        }
        let align = t["alignment"].as_i64().ok_or_else(unsupported)?;
        let offset = |bit: i64, size: f64| {
            if align & bit != 0 {
                0.0
            } else if align & (bit << 1u32) != 0i64 {
                size
            } else {
                size / 2.0
            }
        };
        Ok(Self {
            x: t["positionX"].as_f64().ok_or_else(unsupported)? - offset(1i64, w),
            y: t["positionY"].as_f64().ok_or_else(unsupported)? - offset(4i64, h),
            w,
            h,
        })
    }

    fn matches(self, other: Self) -> bool {
        [
            (self.x, other.x),
            (self.y, other.y),
            (self.w, other.w),
            (self.h, other.h),
        ]
        .iter()
        .all(|(a, b)| (a - b).abs() < 0.5)
    }

    fn region(self) -> [f32; 4] {
        [self.x as f32, self.y as f32, self.w as f32, self.h as f32]
    }

    fn preview(self, name: &str) -> String {
        format!(
            "{name} · {:.0} × {:.0} px at ({:.0}, {:.0})",
            self.w, self.h, self.x, self.y
        )
    }
}

impl ObsRuntime {
    pub(crate) fn placement_view(&self, id: &str) -> PlacementView {
        self.placements
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .map(|p| p.view.clone())
            .unwrap_or_default()
    }

    pub(crate) fn clear_placement(&self, id: &str) {
        self.placements
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
    }

    fn placement_url(&self, id: &str) -> GoofResult<String> {
        if !self
            .core
            .storage()
            .instance(id)?
            .is_some_and(|record| record.status == "running")
        {
            return Err(error("Start the goof before placing it."));
        }
        let key = self
            .core
            .known_instance_capability(id)
            .ok_or_else(|| error("The overlay URL is unavailable."))?;
        let mut url =
            url::Url::parse(&self.core.base_url()).map_err(|_| error("Invalid overlay URL."))?;
        url.path_segments_mut()
            .map_err(|_| error("Invalid overlay URL."))?
            .extend(["obs", id]);
        url.query_pairs_mut().append_pair("key", &key);
        Ok(url.into())
    }

    pub(crate) fn placement_action(
        self: &Arc<Self>,
        id: &str,
        action: PlacementAction,
    ) -> GoofResult<()> {
        if matches!(action, PlacementAction::Stop) {
            self.clear_placement(id);
            return Ok(());
        }
        let url = self.placement_url(id)?;
        let mut p = {
            let mut placements = self.placements.lock().unwrap_or_else(|e| e.into_inner());
            let current = placements.entry(id.to_owned()).or_default();
            if current.view.following {
                return Err(error("Stop following before changing the source."));
            }
            // Invalidate the previous preview before any fallible OBS read.
            if !matches!(action, PlacementAction::Add { .. }) {
                current.view.preview = None;
                current.view.selected = None;
                current.view.status.clear();
                current.target = None;
                if !matches!(action, PlacementAction::Preview(_)) {
                    current.view.scene.clear();
                    current.view.sources.clear();
                }
            }
            current.generation = Arc::new(());
            current.clone()
        };
        let ObsBackend::Live(client) = self.backend() else {
            return Err(error(
                "Connect to local OBS in Settings or use manual placement.",
            ));
        };
        if !is_loopback_url(&client.config().url) {
            return Err(error(
                "Automatic placement requires local OBS. Use manual placement for remote OBS.",
            ));
        }
        if !client.is_online() {
            return Err(error(
                "OBS disconnected. Click Choose OBS source to reconnect and preview again.",
            ));
        }
        if !matches!(action, PlacementAction::Scenes) && !p.client.ptr_eq(&Arc::downgrade(&client))
        {
            return Err(error("OBS reconnected. Refresh the scene list."));
        }
        let mut follow = None;
        match action {
            PlacementAction::Scenes => {
                let data = client
                    .request(ObsRequest::GetSceneList, json!({}))
                    .map_err(obs_error)?;
                p.client = Arc::downgrade(&client);
                p.view.instance_id = id.to_owned();
                p.view.scenes = data["scenes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s["sceneName"].as_str().map(String::from))
                    .collect();
                if p.view.scenes.is_empty() {
                    return Err(error("No OBS scenes found."));
                }
            }
            PlacementAction::Scene(scene) => {
                if !p.view.scenes.contains(&scene) {
                    return Err(error("Select an OBS scene."));
                }
                let items = client.scene_items(&scene).map_err(obs_error)?;
                p.view.sources = items
                    .iter()
                    .filter_map(Item::parse)
                    .filter(|item| !item.name.starts_with("Goofs Factory · "))
                    .map(|item| (item.id, item.name))
                    .collect();
                p.view.scene = scene;
                if p.view.sources.is_empty() {
                    p.view.status = "No sources in this scene.".into();
                }
            }
            PlacementAction::Preview(item_id) => {
                let items = client.scene_items(&p.view.scene).map_err(obs_error)?;
                let target = items
                    .iter()
                    .filter_map(Item::parse)
                    .find(|i| i.id == item_id && p.view.sources.contains(&(i.id, i.name.clone())))
                    .ok_or_else(|| error("Refresh the OBS source list."))?;
                let rect = Rect::read(target.find(&items)?)?;
                let video = client
                    .placement_request(ObsRequest::GetVideoSettings, json!({}))
                    .map_err(obs_error)?;
                p.view.canvas = ["baseWidth", "baseHeight"]
                    .map(|key| video[key].as_u64().unwrap_or_default() as f32);
                p.view.selected = Some(item_id);
                p.view.region = rect.region();
                p.view.preview = Some(rect.preview(&target.name));
                p.target = Some(target);
            }
            PlacementAction::Add {
                scene,
                source,
                region,
            } => {
                if p.view.scene != scene
                    || p.view.selected != Some(source)
                    || p.view.region != region
                {
                    return Err(error("The selection changed. Preview the source again."));
                }
                let target = p
                    .target
                    .clone()
                    .ok_or_else(|| error("Preview a source first."))?;
                let items = client.scene_items(&scene).map_err(obs_error)?;
                let rect = Rect::read(target.find(&items)?)?;
                if p.view.region != rect.region() {
                    return Err(error(
                        "The source moved. Preview it again before adding the overlay.",
                    ));
                }
                if self.mode_for(Some(id)) == ObsWriteMode::ReadOnly {
                    return Err(error(
                        "OBS is read-only. Choose Confirm or Live in Settings before adding an overlay.",
                    ));
                }
                let digest =
                    crate::contract::fingerprint_bytes(format!("{scene}\n{url}").as_bytes());
                let label = self
                    .core
                    .storage()
                    .instance(id)?
                    .ok_or_else(|| error("Instance missing."))?
                    .name;
                let suffix = format!(" · {}", &digest[..12]);
                let name = items
                    .iter()
                    .filter_map(|item| item["sourceName"].as_str())
                    .find(|name| name.starts_with("Goofs Factory · ") && name.ends_with(&suffix))
                    .map(String::from)
                    .unwrap_or_else(|| {
                        format!(
                            "Goofs Factory · {}{suffix}",
                            label.chars().take(48).collect::<String>()
                        )
                    });
                let link = Link {
                    instance: id.to_owned(),
                    scene,
                    client,
                    target,
                    url,
                    generation: p.generation.clone(),
                };
                let browser = link.attach(self, &items, &name)?;
                link.sync(self, &browser, true)?;
                p.view.following = true;
                p.view.status = format!("Following {} in {}.", link.target.name, link.scene);
                follow = Some((link, browser));
            }
            PlacementAction::Stop => unreachable!(),
        }
        {
            let mut placements = self.placements.lock().unwrap_or_else(|e| e.into_inner());
            let slot = placements
                .get_mut(id)
                .filter(|current| Arc::ptr_eq(&current.generation, &p.generation))
                .ok_or_else(|| error("Placement was cancelled."))?;
            *slot = p;
        }
        if let Some((link, browser)) = follow {
            let weak = Arc::downgrade(self);
            std::thread::Builder::new()
                .name("obs-placement".into())
                .spawn(move || {
                    loop {
                        std::thread::sleep(Duration::from_millis(1250));
                        let Some(obs) = weak.upgrade() else { return };
                        if !link.active(&obs) {
                            return;
                        }
                        let result = link.sync(&obs, &browser, false);
                        let mut placements =
                            obs.placements.lock().unwrap_or_else(|e| e.into_inner());
                        let Some(current) = placements
                            .get_mut(&link.instance)
                            .filter(|p| Arc::ptr_eq(&p.generation, &link.generation))
                        else {
                            return;
                        };
                        match result {
                            Ok(rect) => {
                                current.view.region = rect.region();
                                current.view.preview = Some(rect.preview(&link.target.name))
                            }
                            Err(err) => {
                                current.view.following = false;
                                current.view.preview = None;
                                current.view.selected = None;
                                current.target = None;
                                current.view.status = format!(
                                    "Tracking stopped. {} Check the browser source in OBS.",
                                    err.message
                                );
                                return;
                            }
                        }
                    }
                })
                .map_err(|_| {
                    self.clear_placement(id);
                    error("Tracking unavailable. Check the browser source in OBS.")
                })?;
        }
        Ok(())
    }
}

struct Link {
    instance: String,
    scene: String,
    client: Arc<ObsWebSocketClient>,
    target: Item,
    url: String,
    generation: Arc<()>,
}

impl Link {
    fn active(&self, obs: &ObsRuntime) -> bool {
        obs.placements
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&self.instance)
            .is_some_and(|p| Arc::ptr_eq(&p.generation, &self.generation))
    }

    fn write(&self, obs: &ObsRuntime, request: ObsRequest, data: Value) -> GoofResult<Value> {
        if !self.active(obs)
            || obs.mode_for(Some(&self.instance)) == ObsWriteMode::ReadOnly
            || obs.placement_url(&self.instance)? != self.url
        {
            return Err(error(
                "Placement requires an active overlay and OBS write access.",
            ));
        }
        self.client.placement_request(request, data).map_err(|_| {
            error("OBS could not apply placement. Check the browser source and OBS write mode.")
        })
    }

    fn attach(&self, obs: &ObsRuntime, items: &[Value], name: &str) -> GoofResult<Item> {
        if let Some(item) = items.iter().find(|i| i["sourceName"] == name) {
            let settings = self
                .client
                .placement_request(ObsRequest::GetInputSettings, json!({"inputName":name}))
                .map_err(obs_error)?;
            if item["inputKind"] != "browser_source" || settings["inputSettings"]["url"] != self.url
            {
                return Err(error(
                    "The existing OBS source changed. Check its settings first.",
                ));
            }
            return Item::parse(item).ok_or_else(|| error("Invalid browser source."));
        }
        let settings = json!({
            "sceneName": self.scene, "inputName": name, "inputKind": "browser_source",
            "sceneItemEnabled": false,
            "inputSettings": {"url": self.url, "width": 1920, "height": 1080, "is_local_file": false}
        });
        let created = self.write(obs, ObsRequest::CreateInput, settings)?;
        let id = created["sceneItemId"]
            .as_i64()
            .ok_or_else(|| error("OBS returned no browser source ID."))?;
        let items = self.client.scene_items(&self.scene).map_err(obs_error)?;
        items
            .iter()
            .filter_map(Item::parse)
            .find(|i| i.name == name && i.id == id)
            .ok_or_else(|| error("OBS could not confirm the new browser source."))
    }

    fn sync(&self, obs: &ObsRuntime, browser: &Item, initial: bool) -> GoofResult<Rect> {
        if obs.mode_for(Some(&self.instance)) == ObsWriteMode::ReadOnly
            || obs.placement_url(&self.instance)? != self.url
        {
            return Err(error("Placement authorization or the overlay URL changed."));
        }
        let items = self.client.scene_items(&self.scene).map_err(obs_error)?;
        let overlay = browser.find(&items)?;
        let set = |request, mut data: Value| {
            data["sceneName"] = json!(self.scene);
            data["sceneItemId"] = json!(browser.id);
            self.write(obs, request, data).map(|_| ())
        };
        let enabled = |value| {
            set(
                ObsRequest::SetSceneItemEnabled,
                json!({"sceneItemEnabled":value}),
            )
        };
        let placement = self
            .target
            .find(&items)
            .and_then(|t| Ok((t, Rect::read(t)?)));
        if placement.is_err() && overlay["sceneItemEnabled"] == true {
            enabled(false)?;
        }
        let (target, rect) = placement?;
        let mut visible = target["sceneItemEnabled"] == true;
        let mut shown = overlay["sceneItemEnabled"] == true;
        let index = |i: &Value| {
            i["sceneItemIndex"]
                .as_i64()
                .ok_or_else(|| error("Unknown layer order."))
        };
        let current = index(overlay)?;
        let target_index = index(target)?;
        let desired = target_index + i64::from(current > target_index);
        if !visible && shown {
            enabled(false)?;
            shown = false;
        }
        // Other overlays can share a target. Only claim the adjacent layer on initial placement.
        let reorder = current < target_index || (initial && current != desired);
        if reorder {
            set(
                ObsRequest::SetSceneItemIndex,
                json!({"sceneItemIndex":desired}),
            )?;
        }
        let moved = !Rect::read(overlay).is_ok_and(|r| rect.matches(r));
        if moved {
            set(
                ObsRequest::SetSceneItemTransform,
                json!({"sceneItemTransform":{
                    "alignment":5,"positionX":rect.x,"positionY":rect.y,"rotation":0.0,
                    "boundsType":"OBS_BOUNDS_STRETCH","boundsWidth":rect.w,"boundsHeight":rect.h,
                    "cropLeft":0,"cropTop":0,"cropRight":0,"cropBottom":0
                }}),
            )?;
        }
        if initial || reorder || moved {
            let check = self.client.scene_items(&self.scene).map_err(obs_error)?;
            let placed = browser.find(&check)?;
            let source = self.target.find(&check)?;
            visible = source["sceneItemEnabled"] == true;
            shown = placed["sceneItemEnabled"] == true;
            if index(placed)? <= index(source)? || !Rect::read(placed)?.matches(Rect::read(source)?)
            {
                return Err(error("OBS did not confirm the overlay position."));
            }
        }
        if visible != shown {
            enabled(visible)?;
        }
        if initial {
            let final_items = self.client.scene_items(&self.scene).map_err(obs_error)?;
            if browser.find(&final_items)?["sceneItemEnabled"]
                != self.target.find(&final_items)?["sceneItemEnabled"]
            {
                return Err(error("OBS did not confirm the browser source visibility."));
            }
        }
        Ok(rect)
    }
}
