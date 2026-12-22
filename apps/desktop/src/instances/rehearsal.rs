//! A disposable runner. Only its private view shares transport with live instances.
use super::*;
use crate::overlay::PrivatePreview;
use crate::runner::{Scenario, sim};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Role {
    #[default]
    Viewer,
    Moderator,
    Vip,
    Broadcaster,
}

impl Role {
    pub fn label(self) -> &'static str {
        match self {
            Self::Viewer => "Viewer",
            Self::Moderator => "Moderator",
            Self::Vip => "VIP",
            Self::Broadcaster => "Broadcaster",
        }
    }

    fn badge(self) -> Option<&'static str> {
        match self {
            Self::Viewer => None,
            Self::Moderator => Some("moderator"),
            Self::Vip => Some("vip"),
            Self::Broadcaster => Some("broadcaster"),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Subscription {
    #[default]
    None,
    Unknown,
    Tier1,
    Tier2,
    Tier3,
}

impl Subscription {
    pub fn label(self) -> &'static str {
        match self {
            Self::None => "Not subscribed",
            Self::Unknown => "Unknown tier",
            Self::Tier1 => "Tier 1",
            Self::Tier2 => "Tier 2",
            Self::Tier3 => "Tier 3",
        }
    }

    fn tier(self) -> Option<u8> {
        match self {
            Self::Tier1 => Some(1),
            Self::Tier2 => Some(2),
            Self::Tier3 => Some(3),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Persona {
    pub role: Role,
    pub subscription: Subscription,
}

impl Persona {
    fn from_chat(badges: &[String], is_mod: bool, is_subscriber: bool, tier: Option<u8>) -> Self {
        let has = |badge: &str| badges.iter().any(|b| b == badge);
        let role = if has("broadcaster") {
            Role::Broadcaster
        } else if is_mod || has("moderator") {
            Role::Moderator
        } else if has("vip") {
            Role::Vip
        } else {
            Role::Viewer
        };
        let subscription = match tier {
            Some(1) => Subscription::Tier1,
            Some(2) => Subscription::Tier2,
            Some(3) => Subscription::Tier3,
            _ if is_subscriber || has("subscriber") || has("founder") => Subscription::Unknown,
            _ => Subscription::None,
        };
        Self { role, subscription }
    }
}

#[derive(Clone, Debug)]
pub struct Line {
    pub user: String,
    pub body: String,
    pub persona: Persona,
}

pub(crate) const CROWD: [(&str, Role, Subscription); 6] = [
    ("Ada", Role::Moderator, Subscription::Tier2),
    ("Sam", Role::Viewer, Subscription::None),
    ("Kai", Role::Vip, Subscription::Unknown),
    ("Mo", Role::Viewer, Subscription::Tier1),
    ("Rae", Role::Viewer, Subscription::Tier3),
    ("Nico", Role::Broadcaster, Subscription::None),
];

pub fn viewer_name(user: &str) -> String {
    let name = user.trim();
    if name.is_empty() {
        "Alex".into()
    } else {
        name.chars().take(32).collect()
    }
}

impl View {
    fn edit_viewer(&mut self, user: &str) -> GoofResult<&mut Persona> {
        let key = viewer_name(user).to_lowercase();
        if self.people.len() >= 64 && !self.people.contains_key(&key) {
            return Err(error("Choose an existing viewer or restart rehearsal."));
        }
        let profile = self.persona(user);
        Ok(self.people.entry(key).or_insert(profile))
    }

    pub fn persona(&self, user: &str) -> Persona {
        let name = viewer_name(user).to_lowercase();
        self.people
            .get(&name)
            .copied()
            .or_else(|| {
                CROWD
                    .iter()
                    .find(|(who, ..)| who.eq_ignore_ascii_case(&name))
                    .map(|&(_, role, subscription)| Persona { role, subscription })
            })
            .unwrap_or_default()
    }
}

fn readable(name: &str) -> String {
    let mut label = String::new();
    for c in name.chars().take(48) {
        if c == '_' || c == '.' || c == '-' {
            label.push(' ');
            continue;
        }
        if c.is_uppercase() && label.ends_with(char::is_lowercase) {
            label.push(' ');
        }
        label.push(c.to_ascii_lowercase());
    }
    label
}

fn effect_label(binding: &str) -> String {
    match binding {
        "obs.stream.stop" => "Would stop the OBS stream".into(),
        "twitch.chat.send" => "Would send a Twitch message".into(),
        "tts.speak" => "Would speak aloud".into(),
        "llm.complete" => "Would ask the AI model".into(),
        "audio.play" => "Would play audio".into(),
        _ => format!("Simulated {}", readable(binding)),
    }
}

fn remember<T>(feed: &mut std::collections::VecDeque<T>, entry: T) {
    if feed.len() >= 40 {
        feed.pop_front();
    }
    feed.push_back(entry);
}
#[derive(Clone, Debug)]
pub enum Action {
    Begin,
    End,
    Preview,
    Reset,
    Chat(String, String),
    Control(String, Value),
    Advance,
    Take(usize, bool),
    Next,
    Pause,
    Chatter,
    ChatterRate(u8),
    Role(String, Role),
    Subscription(String, Subscription),
    Resume,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub goof_id: String,
    pub id: String,
    pub visual: bool,
    pub defs: Value,
    pub controls: Value,
    #[serde(skip)]
    pub state: Arc<Value>,
    pub takes: Vec<String>,
    pub feedback: String,
    pub changes: String,
    pub playing: bool,
    pub chatter: bool,
    pub next: bool,
    pub clock: i64,
    pub messages: u64,
    pub chatter_rate: u8,
    pub take: Option<usize>,
    #[serde(skip)]
    people: BTreeMap<String, Persona>,
    #[serde(skip)]
    pub chat: std::collections::VecDeque<Line>,
    #[serde(skip)]
    pub activity: std::collections::VecDeque<String>,
}

pub struct Rehearsal {
    pub view: View,
    logic: LogicBundle,
    grants: GrantSet,
    initial: Value,
    defaults: Value,
    scenarios: Vec<Scenario>,
    runner: PsychoRunner,
    host: Arc<TestHost>,
    bus: OverlayBus,
    cursor: Option<(usize, usize)>,
    url: String,
    inputs: usize,
}

fn error(message: &str) -> GoofError {
    GoofError::new("rehearsal", message.to_owned())
}

fn scenarios(record: &GoofRecord) -> Vec<Scenario> {
    let Some(file) = record.authoring.files().test else {
        return vec![];
    };
    let read = || -> Option<Vec<Scenario>> {
        let path = crate::goofs::fsutil::resolve_confined(&record.path, &file).ok()?;
        let bytes = crate::goofs::fsutil::read_bounded(&path, 1024 * 1024).ok()?;
        sim::parse_scenarios(std::str::from_utf8(&bytes).ok()?).ok()
    };
    read().unwrap_or_default()
}

pub fn chat_example(record: &GoofRecord) -> Option<(String, String)> {
    if record
        .authoring
        .permissions
        .iter()
        .any(|grant| grant.action == goofs_protocol::PermissionAction::ObsStreamStop)
    {
        return None;
    }
    for case in scenarios(record) {
        for step in &case.steps {
            let Some(event) = &step.event else { continue };
            if event["type"] == "chat" {
                let body = event["message"]["body"].as_str()?;
                let description = case.description.unwrap_or_default();
                // Scenario fixtures can contain the answer to a private guessing game.
                let lower = description.to_lowercase();
                if ["secret", "password", "passphrase", "private"]
                    .iter()
                    .any(|word| lower.contains(word))
                    || body.trim().is_empty()
                    || !(description.contains(body)
                        || body.starts_with('!')
                        || matches!(body, "hello" | "hi" | "hey"))
                    || body.contains(['\n', '\r'])
                {
                    return None;
                }
                return Some((description, body.chars().take(500).collect()));
            }
        }
    }
    None
}

impl InstanceManager {
    pub fn rehearse(&self, goof_id: &str) -> GoofResult<Rehearsal> {
        let record = self.goofs.record(goof_id)?;
        let validation = self.goofs.validate(goof_id)?;
        if !validation.ok || validation.tree_sha256 != record.tree_sha256 {
            return Err(error("Check the installed goof before rehearsing."));
        }
        let id = format!("rehearsal-{}", uuid::Uuid::new_v4().simple());
        let logic = self.bundle_logic(&id, &record, &record.tree_sha256);
        let _ =
            crate::goofs::fsutil::remove_tree(&self.core.paths().root.join("instances").join(&id));
        let logic = logic?;
        let permissions = self
            .goofs
            .runtime_consent(goof_id)?
            .unwrap_or_else(|| record.authoring.permissions.clone());
        let grants = grants_for(&record, &permissions)?;
        let defs = validation
            .report
            .controls_contract
            .unwrap_or_else(|| json!({"controls":[]}));
        let initial = validation.report.initial_state.unwrap_or_else(|| json!({}));
        let cases = scenarios(&record)
            .into_iter()
            .filter(|case| !case.steps.is_empty())
            .collect::<Vec<_>>();
        let mut boot = active_boot_placeholder(&id, goof_id, &record.authoring.name);
        let mut assets = HashMap::new();
        if record.path.join(record.authoring.files().view).is_file() {
            let built = self.bundle_view(&id, &record)?;
            boot.view_hash = Some(built.hash.clone());
            boot.assets = built.assets;
            boot.audio_cues = built.audio_cues;
            assets.insert(
                built.hash,
                ("text/javascript; charset=utf-8".into(), built.bytes),
            );
            for (hash, bytes) in built.asset_bytes {
                if let Some(mime) = built.asset_mimes.get(&hash) {
                    assets.insert(hash, (mime.clone(), bytes));
                }
            }
        }
        if self.goofs.record(goof_id)?.tree_sha256 != record.tree_sha256 {
            return Err(error("The goof changed. Reopen rehearsal."));
        }
        let key = crate::core::random_capability();
        let mut defaults = controls_map(&defs);
        boot.control_defs = defs.clone();
        self.configure(&record, &mut boot, &mut defaults)?;
        for asset in boot.media.values() {
            assets.insert(
                format!("media-{}", asset.hash),
                (asset.mime.clone(), media::read(&self.core, asset)?),
            );
        }
        let mut session = Rehearsal {
            url: format!("{}/obs/{id}?key={key}", self.core.base_url()),
            view: View {
                goof_id: goof_id.into(),
                id,
                defs,
                chatter_rate: 1,
                visual: boot.view_hash.is_some(),
                takes: cases
                    .iter()
                    .map(|s| {
                        s.description
                            .as_ref()
                            .filter(|d| !d.trim().is_empty())
                            .unwrap_or(&s.id)
                            .chars()
                            .take(160)
                            .collect()
                    })
                    .collect(),
                ..View::default()
            },
            logic,
            grants,
            initial,
            defaults,
            scenarios: cases,
            runner: PsychoRunner::new(),
            host: Arc::new(TestHost::new(1)),
            bus: self.bus.clone(),
            cursor: None,
            inputs: 0,
        };
        session.reset(1)?;
        boot.initial_state = session.view.state.as_ref().clone();
        boot.controls = session.view.controls.clone();
        session.bus.set_preview(Some(PrivatePreview {
            key,
            boot,
            rev: 1,
            assets,
        }));
        Ok(session)
    }
}

impl Drop for Rehearsal {
    fn drop(&mut self) {
        if self.bus.preview(&self.view.id, |_| ()).is_some() {
            self.bus.set_preview(None);
        }
    }
}

impl Rehearsal {
    pub fn url(&self) -> &str {
        &self.url
    }

    fn reset(&mut self, seed: u64) -> GoofResult<()> {
        let config = RunnerConfig::for_test(
            &self.view.id,
            &self.view.goof_id,
            &self.logic.build_id,
            seed,
        );
        let host = Arc::new(TestHost::new(seed));
        let mut runner = PsychoRunner::new().with_simulation_host(host.clone());
        runner
            .load(&self.logic, &config, &self.grants)
            .map_err(runner_error)?;
        let controls = self.defaults.clone();
        runner.preset_host_state(self.initial.clone(), controls.clone());
        runner.start().map_err(runner_error)?;
        self.host = host;
        self.runner = runner;
        self.view.state = Arc::new(self.runner.state());
        self.view.controls = controls;
        self.cursor = None;
        self.view.next = false;
        self.view.clock = 0;
        self.view.messages = 0;
        self.view.chat.clear();
        self.view.activity.clear();
        self.view.take = None;
        self.inputs = 0;
        self.view.chatter = false;
        self.view.playing = false;
        self.view.feedback = "Ready for a test message.".into();
        self.view.changes.clear();
        Ok(())
    }

    pub fn poll(&mut self) -> GoofResult<()> {
        if self.view.playing {
            return self.apply(Action::Next);
        }
        if self.view.chatter {
            for _ in 0..self.view.chatter_rate {
                let i = self.view.messages as usize;
                let user = CROWD[i % CROWD.len()].0;
                let message = [
                    "hi chat",
                    "wow",
                    "again!",
                    "what did I miss?",
                    "hello",
                    "that was close",
                    "gg",
                    "one more",
                ][i % 8];
                self.apply(Action::Chat(user.into(), message.into()))?;
            }
        }
        Ok(())
    }

    pub fn apply(&mut self, action: Action) -> GoofResult<()> {
        match action {
            Action::ChatterRate(rate) => {
                self.view.chatter_rate = rate.clamp(1, 4);
                return Ok(());
            }
            Action::Role(user, role) => {
                self.view.edit_viewer(&user)?.role = role;
                return Ok(());
            }
            Action::Subscription(user, subscription) => {
                self.view.edit_viewer(&user)?.subscription = subscription;
                return Ok(());
            }
            _ => {}
        }
        let result = self.run(action);
        if result.is_err() {
            self.view.playing = false;
            self.view.chatter = false;
        }
        self.view.state = Arc::new(self.runner.state());
        self.bus.update_preview(
            &self.view.id,
            self.view.state.as_ref().clone(),
            self.view.controls.clone(),
        );
        result
    }

    fn run(&mut self, action: Action) -> GoofResult<()> {
        match action {
            Action::Reset => return self.reset(1),
            Action::Pause => {
                self.view.playing = false;
                self.view.chatter = false;
                return Ok(());
            }
            Action::Chatter => {
                self.view.take = None;
                self.view.chatter = !self.view.chatter;
                self.view.playing = false;
                self.cursor = None;
                self.view.next = false;
                return Ok(());
            }
            Action::Take(i, auto) => {
                let seed = self
                    .scenarios
                    .get(i)
                    .ok_or_else(|| error("Choose a scenario."))?
                    .seed
                    .unwrap_or(1);
                self.reset(seed)?;
                self.view.take = Some(i);
                self.cursor = Some((i, 0));
                self.view.playing = auto;
                return self.step();
            }
            Action::Resume if self.cursor.is_some() => {
                self.view.playing = true;
                return self.step();
            }
            Action::Next => return self.step(),
            _ => {}
        }
        self.cursor = None;
        self.view.next = false;
        self.view.playing = false;
        self.view.take = None;
        let (event, delta, label) = match action {
            Action::Chat(user, text) => {
                if text.trim().is_empty() || text.chars().count() > 500 {
                    return Err(error("Enter a message of 1–500 characters."));
                }
                let user = viewer_name(&user);
                let profile = self.view.persona(&user);
                let mut badges = Vec::new();
                if let Some(b) = profile.role.badge() {
                    badges.push(b.into());
                }
                let is_subscriber = profile.subscription != Subscription::None;
                if is_subscriber {
                    badges.push("subscriber".into());
                }
                (
                    Some(HostEvent::Chat {
                        user: user.clone(),
                        text,
                        channel: "rehearsal".into(),
                        id: Some(uuid::Uuid::new_v4().to_string()),
                        author_id: Some(format!("sim:{}", user.to_lowercase())),
                        subscription_tier: profile.subscription.tier(),
                        badges,
                        is_mod: matches!(profile.role, Role::Moderator | Role::Broadcaster),
                        is_subscriber,
                    }),
                    1000,
                    format!("Message from {user}"),
                )
            }
            Action::Control(id, value) => {
                (Some(HostEvent::Control { id, value }), 0, "Control".into())
            }
            Action::Advance => (None, 1000, "Advanced one second".into()),
            _ => return Err(error("Unknown rehearsal action.")),
        };
        self.drive(event, self.view.clock + delta, &label)
    }

    fn step(&mut self) -> GoofResult<()> {
        let (i, index) = self.cursor.ok_or_else(|| error("Choose a scenario."))?;
        let case = &self.scenarios[i];
        let count = case.steps.len();
        let step = case
            .steps
            .get(index)
            .ok_or_else(|| error("This scenario has no steps."))?
            .clone();
        let clock = step.at_ms.unwrap_or(self.view.clock);
        let event = step
            .event
            .as_ref()
            .map(|v| sim::host_event_from_sdk(v, clock))
            .transpose()
            .map_err(|e| error(&e.message))?;
        let label = format!(
            "Step {} of {count} · {}",
            index + 1,
            event.as_ref().map(HostEvent::kind).unwrap_or("check")
        );
        self.drive(event, clock, &label)?;
        let state = self.runner.state();
        let failed = step
            .expect
            .iter()
            .find(|e| sim::check_expectation(&state, e).is_some());
        if let Some(expect) = failed {
            self.view.feedback = format!("{label} · Check failed: {}", expect.path);
        }
        self.view.next = failed.is_none() && index + 1 < count;
        self.cursor = self.view.next.then_some((i, index + 1));
        if !self.view.next {
            self.view.playing = false;
            if failed.is_none() {
                self.view.feedback.push_str(" · Complete");
            }
        }
        Ok(())
    }

    fn drive(&mut self, event: Option<HostEvent>, clock: i64, label: &str) -> GoofResult<()> {
        if self.inputs >= 500 {
            return Err(error("Rehearsal limit reached. Reset to continue."));
        }
        self.inputs += 1;
        let activity = match &event {
            Some(HostEvent::Control { id, .. }) => self.view.defs["controls"]
                .as_array()
                .and_then(|defs| defs.iter().find(|d| d["id"] == *id))
                .and_then(|d| d["label"].as_str())
                .unwrap_or(id)
                .to_owned(),
            _ => label.to_owned(),
        };
        let idle = event.is_none();
        let before = self.runner.state();
        let mut failures = vec![];
        if !sim::advance_clock(&mut self.runner, clock, self.inputs, &mut failures) {
            return Err(error("The rehearsal timer failed. Reset to try again."));
        }
        self.view.clock = clock;
        if let Some(event) = event {
            if let HostEvent::Control { id, value } = &event {
                validate_control_update(&self.view.defs, id, value)?;
                self.view.controls[id] = value.clone();
                self.runner
                    .preset_host_state(self.runner.state(), self.view.controls.clone());
            }
            if let HostEvent::Chat {
                user,
                text,
                badges,
                is_mod,
                is_subscriber,
                subscription_tier,
                ..
            } = &event
            {
                remember(
                    &mut self.view.chat,
                    Line {
                        user: viewer_name(user),
                        body: text.chars().take(500).collect(),
                        persona: Persona::from_chat(
                            badges,
                            *is_mod,
                            *is_subscriber,
                            *subscription_tier,
                        ),
                    },
                );
                self.view.messages += 1;
            }
            self.runner.push_event(event).map_err(runner_error)?;
            self.runner.tick(clock).map_err(runner_error)?;
        }
        let after = self.runner.state();
        self.view.controls = self.runner.controls();
        self.runner.drain_emitted();
        let calls = self.host.take_calls();
        let mut changes = vec![];
        if let Some(map) = after.as_object() {
            for (key, value) in map {
                if before[key] != *value && (value.is_number() || value.is_boolean()) {
                    let display = match value.as_bool() {
                        Some(true) => "yes".into(),
                        Some(false) => "no".into(),
                        None => value.to_string(),
                    };
                    changes.push(format!("{}: {display}", readable(key)));
                    if changes.len() == 2 {
                        break;
                    }
                }
            }
        }
        for call in calls.iter().take(3) {
            changes.push(effect_label(&call.binding));
        }
        self.view.feedback = if label == "Control" {
            activity.clone()
        } else {
            label.to_owned()
        };
        self.view.changes = if !changes.is_empty() {
            changes.join(" · ")
        } else if before != after {
            "State changed".into()
        } else if idle {
            "No state change.".into()
        } else if self.view.controls["paused"] == true {
            "Paused. Resume to accept messages.".into()
        } else {
            "No change. Check the trigger, pause or cooldown.".into()
        };
        remember(
            &mut self.view.activity,
            format!(
                "{:.1}s  {activity} · {}",
                clock as f64 / 1000.,
                self.view.changes
            ),
        );
        Ok(())
    }
}
