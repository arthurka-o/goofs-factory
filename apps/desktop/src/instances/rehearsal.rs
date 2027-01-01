//! A disposable runner. Only its private view shares transport with live instances.
use super::*;
use crate::integrations::twitch::{TwitchEvent, TwitchEventKind as Kind};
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
    pub at_ms: i64,
    pub kind: ActivityKind,
    pub failed: bool,
    pub user: FeedText,
    pub body: FeedText,
    pub persona: Option<Persona>,
    pub outcome: Vec<FeedText>,
}

impl Line {
    fn new(kind: ActivityKind, user: impl Into<FeedText>, body: impl Into<FeedText>) -> Self {
        Self {
            at_ms: now_ms(),
            kind,
            failed: false,
            user: user.into(),
            body: body.into(),
            persona: None,
            outcome: Vec::new(),
        }
    }

    fn from_event(event: &HostEvent, view: &View) -> Option<Self> {
        let (kind, actor, summary) =
            live_feed::describe(event, view.example_panel.is_some(), &view.defs)?;
        Some(Self::new(kind, actor, summary))
    }

    fn fail(&mut self, reason: &'static str) {
        self.failed = true;
        self.outcome = vec![reason.into()];
    }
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

fn effect_label(binding: &str) -> FeedText {
    match binding {
        "obs.stream.stop" => "Would stop the OBS stream".into(),
        "chat.send" | "twitch.chat.send" => "Would send a Twitch message".into(),
        "tts.speak" => "Would speak aloud".into(),
        "llm.complete" => "Would ask the AI model".into(),
        "audio.play" => "Audio cue".into(),
        _ => FeedText::arg("Simulated {}", readable(binding)),
    }
}

pub(crate) fn events() -> impl Iterator<Item = (&'static str, &'static str, &'static str)> {
    Kind::activities().map(|kind| {
        let (name, detail) = event_meta(kind);
        (kind.wire(), name, detail)
    })
}

fn event_meta(kind: Kind) -> (&'static str, &'static str) {
    match kind {
        Kind::Subscription => ("Subscription", "Tier 1"),
        Kind::Raid => ("Raid", "128"),
        Kind::Cheer => ("Cheer", "500"),
        Kind::Redemption => ("Channel Points", "Reward title"),
        Kind::StreamOnline => ("Stream online", ""),
        Kind::StreamOffline => ("Stream offline", ""),
        Kind::Follow => ("Follow", ""),
        Kind::Gift => ("Gift subscription", "5"),
        Kind::Poll => ("Poll", "Which goof?"),
        Kind::Prediction => ("Prediction", "Who wins?"),
        Kind::ChatMessage => ("Chat", ""),
    }
}

fn parse_tier(detail: &str) -> GoofResult<&'static str> {
    match detail.trim().to_ascii_lowercase().as_str() {
        "1" | "1000" | "tier 1" | "tier1" | "t1" => Ok("1000"),
        "2" | "2000" | "tier 2" | "tier2" | "t2" => Ok("2000"),
        "3" | "3000" | "tier 3" | "tier3" | "t3" => Ok("3000"),
        _ => Err(error(
            "Enter a subscription tier: 1, 2, 3, 1000, 2000 or 3000.",
        )),
    }
}

fn parse_count(detail: &str, what: &str, max: i64) -> GoofResult<i64> {
    let value: i64 = detail
        .trim()
        .parse()
        .map_err(|_| error(&format!("Enter {what} as a whole number.")))?;
    if !(0..=max).contains(&value) {
        return Err(error(&format!("{what} must be between 0 and {max}.")));
    }
    Ok(value)
}

fn configured_reward_id(view: &View, title: &str) -> Option<String> {
    view.defs["controls"].as_array()?.iter().find_map(|def| {
        if def["group"] != "ready.trigger" || !def["reward"].is_string() {
            return None;
        }
        let binding = def["bindingId"].as_str()?;
        if view.controls[format!("{binding}_reward_title")] != title {
            return None;
        }
        view.controls[format!("{binding}_reward_id")]
            .as_str()
            .map(str::to_owned)
    })
}

fn simulate_event(
    view: &View,
    user: &str,
    kind: &str,
    detail: &str,
    at_ms: i64,
) -> GoofResult<(HostEvent, String, FeedText, FeedText)> {
    let kind = Kind::parse(kind).ok_or_else(|| error(&format!("Unknown Twitch event: {kind}.")))?;
    let (friendly, default_detail) = event_meta(kind);
    let actor = viewer_name(user);
    let (detail, input) =
        if kind == Kind::Redemption && configured_reward_id(view, detail).is_none() {
            detail.split_once(" | ").unwrap_or((detail, ""))
        } else {
            (detail, "")
        };
    let detail = if detail.trim().is_empty() {
        default_detail.to_string()
    } else {
        detail.trim().chars().take(120).collect()
    };
    let channel = "rehearsal".to_string();
    let event = match kind {
        Kind::Subscription => TwitchEvent::Subscription {
            channel,
            user: actor.clone(),
            tier: parse_tier(&detail)?.to_string(),
            months: 1,
        },
        Kind::Raid => TwitchEvent::Raid {
            channel,
            from: actor.clone(),
            viewers: parse_count(&detail, "raid viewers", 1_000_000)?,
        },
        Kind::Cheer => {
            let bits = parse_count(&detail, "cheer bits", 1_000_000)?;
            TwitchEvent::Cheer {
                channel,
                user: actor.clone(),
                bits,
                message: format!("Cheer {bits}"),
            }
        }
        Kind::Redemption => TwitchEvent::Redemption {
            channel,
            redemption_id: uuid::Uuid::new_v4().to_string(),
            user_id: format!("sim:{}", actor.to_lowercase()),
            user_input: input.to_string(),
            user: actor.clone(),
            reward: detail.clone(),
            reward_id: configured_reward_id(view, &detail).unwrap_or_default(),
        },
        Kind::StreamOnline => TwitchEvent::StreamOnline { channel },
        Kind::StreamOffline => TwitchEvent::StreamOffline { channel },
        Kind::Follow => TwitchEvent::Follow {
            channel,
            user: actor.clone(),
        },
        Kind::Gift => TwitchEvent::Gift {
            channel,
            user: actor.clone(),
            total: parse_count(&detail, "gift count", 1_000_000)?,
            tier: "1000".into(),
            anonymous: false,
        },
        Kind::Poll | Kind::Prediction => {
            let poll = kind == Kind::Poll;
            let mut data = if poll {
                json!({"choices":[{"id":"rock","title":"Rock"},{"id":"paper","title":"Paper"}]})
            } else {
                json!({"outcomes":[{"id":"red","title":"Red"},{"id":"blue","title":"Blue"}]})
            };
            data["title"] = json!(detail);
            data["id"] = json!(uuid::Uuid::new_v4().to_string());
            crate::integrations::twitch::activity_event(channel, poll, "begin", &data, None)
        }
        Kind::ChatMessage => return Err(error("Send chat as a chat message.")),
    };
    let (kind, payload) = event.for_host(at_ms, "");
    let (actor, summary) = live_feed::twitch_entry(kind.wire(), &payload);
    let who = actor.english();
    let label = if detail.is_empty() {
        format!("{friendly} from {who}")
    } else {
        format!("{friendly} ({detail}) from {who}")
    };
    Ok((
        HostEvent::Twitch {
            kind: kind.wire().to_string(),
            payload,
        },
        label,
        actor,
        summary,
    ))
}

#[derive(Clone, Debug)]
pub enum Action {
    Begin,
    End,
    Preview(&'static str),
    Reset,
    Chat(String, String),
    Replay(Box<HostEvent>),
    Control(String, Value),
    Advance,
    Take(usize, bool),
    CloseTake,
    Mute(bool),
    Next,
    Pause,
    Chatter,
    ChatterRate(u8),
    Role(String, Role),
    Subscription(String, Subscription),
    Simulate(String, String, String),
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
    #[serde(skip)]
    pub example_panel: Option<Arc<super::setup::ExamplePanel>>,
    pub takes: Vec<String>,
    pub feedback: String,
    pub changes: String,
    pub playing: bool,
    pub chatter: bool,
    pub muted: bool,
    pub next: bool,
    pub clock: i64,
    pub messages: u64,
    pub chatter_rate: u8,
    pub take: Option<usize>,
    #[serde(skip)]
    people: BTreeMap<String, Persona>,
    #[serde(skip)]
    pub feed: std::collections::VecDeque<Line>,
}

pub struct Rehearsal {
    disabled_triggers: Vec<String>,
    player: Option<audition::Audition>,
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
    pub(crate) attempts: i64,
    pub(crate) failed_attempts: i64,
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

pub struct PracticeExamples {
    pub chat: Option<(String, String)>,
    pub uses_chat: bool,
}

pub fn practice_examples(record: &GoofRecord) -> PracticeExamples {
    let cases = scenarios(record);
    // A private answer is still a chat input even when it must not be suggested to the streamer.
    let uses_chat = cases.iter().flat_map(|case| &case.steps).any(|step| {
        step.event
            .as_ref()
            .is_some_and(|event| event["type"] == "chat")
    });
    PracticeExamples {
        chat: chat_example(record, cases),
        uses_chat,
    }
}

fn chat_example(record: &GoofRecord, cases: Vec<Scenario>) -> Option<(String, String)> {
    if record
        .authoring
        .permissions
        .iter()
        .any(|grant| grant.action == goofs_protocol::PermissionAction::ObsStreamStop)
    {
        return None;
    }
    for case in cases {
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
    pub fn rehearse<'a>(
        &self,
        goof_id: &str,
        previous: &'a mut Option<Rehearsal>,
        replay_build: Option<&str>,
    ) -> GoofResult<&'a mut Rehearsal> {
        let record = self.goofs.record(goof_id)?;
        if replay_build.is_some_and(|tree| tree != record.tree_sha256) {
            return Err(error(
                "This event belongs to a different version of the goof.",
            ));
        }
        if previous
            .as_ref()
            .is_none_or(|s| !s.matches_build(goof_id, &record.tree_sha256))
        {
            *previous = Some(self.new_rehearsal(record)?);
        }
        Ok(previous.as_mut().expect("checked rehearsal"))
    }

    fn new_rehearsal(&self, record: GoofRecord) -> GoofResult<Rehearsal> {
        let goof_id = record.id.as_str();
        let (build, grants) = self.studio_build(&record)?;
        let id = format!("rehearsal-{}", uuid::Uuid::new_v4().simple());
        let logic = build.logic.clone();
        let defs = build.defs.clone();
        let initial = build.initial.clone();
        let cases = scenarios(&record)
            .into_iter()
            .filter(|case| !case.steps.is_empty())
            .collect::<Vec<_>>();
        let mut boot = active_boot_placeholder(&id, goof_id, &record.authoring.name);
        let mut assets = HashMap::new();
        if let Some(built) = build.view.clone() {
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
        self.configure(&record, &mut boot, &mut defaults, false)?;
        for asset in boot.media.values() {
            assets.insert(
                format!("media-{}", asset.hash),
                (asset.mime.clone(), media::read(&self.core, asset)?),
            );
        }
        let mut session = Rehearsal {
            disabled_triggers: boot.disabled_triggers.clone(),
            player: audition::Audition::enabled(self.test_mode).then(audition::Audition::default),
            url: format!("{}/obs/{id}?key={key}", self.core.base_url()),
            view: View {
                goof_id: goof_id.into(),
                id,
                defs,
                chatter_rate: 1,
                muted: true,
                visual: boot.view_hash.is_some() && record.visual() != Some(false),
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
            attempts: 0,
            failed_attempts: 0,
        };
        session.start_runner(1)?;
        boot.initial_state = session.view.state.as_ref().clone();
        boot.controls = session.view.controls.clone();
        session.view.example_panel = build.session_panel(&self.core, &boot);
        session.bus.set_preview(PrivatePreview {
            key,
            boot,
            rev: 1,
            assets,
        });
        session.present_startup();
        Ok(session)
    }
}

impl Drop for Rehearsal {
    fn drop(&mut self) {
        if let Some(player) = &self.player {
            player.stop();
        }
        self.bus.end_preview(&self.view.id);
    }
}

impl Rehearsal {
    pub(crate) fn matches_build(&self, id: &str, tree: &str) -> bool {
        self.logic.goof_id == id && self.logic.build_id == tree
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    fn reset(&mut self, seed: u64) -> GoofResult<()> {
        self.start_runner(seed)?;
        self.bus
            .reset_preview_scenes(&self.view.id, &self.view.state, &self.view.controls);
        Ok(())
    }

    pub(crate) fn studio_view(&self) -> View {
        let mut view = self.view.clone();
        setup::triggers::project(&mut view.controls, &self.disabled_triggers);
        view
    }

    fn start_runner(&mut self, seed: u64) -> GoofResult<()> {
        if let Some(player) = &self.player {
            player.stop();
        }
        let mut config = RunnerConfig::for_test(
            &self.view.id,
            &self.view.goof_id,
            &self.logic.build_id,
            seed,
        );
        let mut studio_values = self.defaults.clone();
        setup::triggers::project(&mut studio_values, &self.disabled_triggers);
        config.pin_studio(&self.view.defs, &studio_values);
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
        self.view.feed.clear();
        self.view.take = None;
        self.inputs = 0;
        self.attempts = 0;
        self.failed_attempts = 0;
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

    fn record(&mut self, line: Line) {
        if self.view.feed.len() >= live_feed::FEED_LIMIT {
            self.view.feed.pop_front();
        }
        self.view.feed.push_back(line);
    }

    fn status(&mut self, body: impl Into<FeedText>) {
        self.record(Line::new(ActivityKind::Status, "Goofs Factory", body));
    }

    fn action_context(&self, action: &Action) -> Line {
        match action {
            Action::Chat(user, _) => {
                Line::new(ActivityKind::Event, viewer_name(user), "Chat message")
            }
            Action::Control(id, _) => Line::new(
                ActivityKind::Manual,
                "You",
                live_feed::control_label(self.view.example_panel.is_some(), &self.view.defs, id),
            ),
            Action::Advance => Line::new(ActivityKind::Manual, "You", "Advance one second"),
            Action::Simulate(user, kind, _) => Line::new(
                ActivityKind::Twitch,
                viewer_name(user),
                Kind::parse(kind)
                    .map(|k| event_meta(k).0)
                    .unwrap_or("Twitch event"),
            ),
            Action::Take(..) => Line::new(ActivityKind::Event, "Scenario", "Start scenario"),
            Action::Next => Line::new(ActivityKind::Event, "Scenario", "Next step"),
            Action::Resume => Line::new(ActivityKind::Event, "Scenario", "Resume scenario"),
            Action::Replay(input) => {
                let mut line = Line::from_event(input, &self.view)
                    .unwrap_or_else(|| Line::new(ActivityKind::Event, "You", "Event"));
                if line.kind == ActivityKind::Chat {
                    line.kind = ActivityKind::Event;
                    line.body = "Chat message".into();
                }
                line
            }
            _ => Line::new(ActivityKind::Manual, "You", "Reset rehearsal"),
        }
    }

    fn close_take(&mut self) {
        self.cursor = None;
        self.view.playing = false;
        self.view.next = false;
        self.view.take = None;
    }

    pub fn apply(&mut self, action: Action) -> GoofResult<()> {
        let edited = match &action {
            Action::Pause => {
                if let Some(player) = &self.player {
                    player.stop();
                }
                if self.view.playing || self.view.chatter {
                    self.view.playing = false;
                    self.view.chatter = false;
                    self.status("Playback paused");
                }
                return Ok(());
            }
            Action::Mute(muted) => {
                self.view.muted = *muted;
                if *muted && let Some(player) = &self.player {
                    player.stop();
                }
                return Ok(());
            }
            Action::CloseTake => {
                self.close_take();
                return Ok(());
            }
            Action::ChatterRate(rate) => {
                self.view.chatter_rate = (*rate).clamp(1, 4);
                self.status(FeedText::arg(
                    "Chatter speed: {}×",
                    self.view.chatter_rate.to_string(),
                ));
                return Ok(());
            }
            Action::Role(user, role) => Some((
                user,
                FeedText::arg("Role: {}", role.label()),
                self.view
                    .edit_viewer(user)
                    .map(|persona| persona.role = *role),
            )),
            Action::Subscription(user, subscription) => Some((
                user,
                FeedText::arg("Subscription: {}", subscription.label()),
                self.view
                    .edit_viewer(user)
                    .map(|persona| persona.subscription = *subscription),
            )),
            _ => None,
        };
        if let Some((user, summary, result)) = edited {
            let mut line = Line::new(ActivityKind::Manual, viewer_name(user), summary);
            if let Err(e) = &result {
                line.fail(live_feed::failure(&e.tag));
            }
            self.record(line);
            return result;
        }
        let mut line = self.action_context(&action);
        let result = self.run(action, &mut line);
        if let Err(err) = &result {
            self.view.playing = false;
            self.view.chatter = false;
            line.fail(live_feed::failure(&err.tag));
            self.record(line);
        }
        self.view.state = Arc::new(self.runner.state());
        self.bus.update_preview(
            &self.view.id,
            self.view.state.as_ref().clone(),
            self.view.controls.clone(),
        );
        result
    }

    fn run(&mut self, action: Action, line: &mut Line) -> GoofResult<()> {
        match action {
            Action::Reset => {
                self.reset(1)?;
                self.present_startup();
                self.status("Rehearsal reset");
                return Ok(());
            }
            Action::Chatter => {
                self.close_take();
                self.view.chatter = !self.view.chatter;
                self.status(if self.view.chatter {
                    "Chatter started"
                } else {
                    "Chatter stopped"
                });
                return Ok(());
            }
            Action::Take(i, auto) => {
                let seed = self
                    .scenarios
                    .get(i)
                    .ok_or_else(|| error("Choose a scenario."))?
                    .seed
                    .unwrap_or(1);
                // Step one also accounts for requests made at startup.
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
        self.close_take();
        let (event, delta, label) = match action {
            Action::Replay(mut input) => {
                self.view.chatter = false;
                let fresh = uuid::Uuid::new_v4().to_string();
                let delta = match input.as_mut() {
                    HostEvent::Chat { id, .. } => {
                        *id = Some(fresh);
                        1000
                    }
                    HostEvent::Command { command, .. } => {
                        command.at_ms = self.view.clock + 1000;
                        1000
                    }
                    HostEvent::Control { .. } => 0,
                    HostEvent::Twitch { kind, payload } => {
                        if let Some(obj) = payload.as_object_mut() {
                            if kind != "redemption" || !obj.contains_key("redemptionId") {
                                obj.insert("id".into(), json!(fresh));
                            }
                            obj.insert("atMs".into(), json!(self.view.clock + 1000));
                        }
                        1000
                    }
                    _ => return Err(error("This event cannot be replayed.")),
                };
                let label = format!(
                    "Private replay · {} · {}",
                    line.user.english(),
                    line.body.english()
                );
                line.body = FeedText::arg("Replay · {summary}", line.body.clone());
                (Some(*input), delta, label)
            }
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
                if let Some(command) = live_feed::chat_command(&text) {
                    line.kind = ActivityKind::Command;
                    line.body = command.into();
                } else {
                    line.kind = ActivityKind::Chat;
                    line.body = text.clone().into();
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
                let label = line.body.english();
                line.body = live_feed::control_summary(
                    self.view.example_panel.is_some(),
                    &self.view.defs,
                    &id,
                    &value,
                );
                (Some(HostEvent::Control { id, value }), 0, label)
            }
            Action::Simulate(user, kind, detail) => {
                let at_ms = self.view.clock + 1000;
                let (event, label, actor, summary) =
                    simulate_event(&self.view, &user, &kind, &detail, at_ms)?;
                line.user = actor;
                line.body = summary;
                (Some(event), 1000, label)
            }
            Action::Advance => (None, 1000, "Advanced one second".into()),
            _ => return Err(error("Unknown rehearsal action.")),
        };
        self.drive(event, self.view.clock + delta, &label, line, None)
            .map(|_| ())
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
        let label = FeedText::Message(
            "Step {} of {count} · {}",
            vec![
                (index + 1).to_string().into(),
                count.to_string().into(),
                event
                    .as_ref()
                    .map(HostEvent::kind)
                    .unwrap_or("check")
                    .into(),
            ],
        );
        let mut line = event
            .as_ref()
            .and_then(|event| Line::from_event(event, &self.view))
            .unwrap_or_else(|| Line::new(ActivityKind::Event, "Scenario", label.clone()));
        let speech_ok = self.drive(
            event,
            clock,
            &label.english(),
            &mut line,
            step.expect_speech.as_deref(),
        )?;
        let state = self.runner.state();
        let failed = step
            .expect
            .iter()
            .find(|e| sim::check_expectation(&state, e).is_some())
            .map(|e| e.path.as_str())
            .or_else(|| (!speech_ok).then_some("tts.speak"));
        self.view.next = failed.is_none() && index + 1 < count;
        self.cursor = self.view.next.then_some((i, index + 1));
        if !self.view.next {
            self.view.playing = false;
        }
        let feedback = if let Some(path) = failed {
            FeedText::Message(
                "{label} · Check failed: {}",
                vec![label.clone(), path.to_owned().into()],
            )
        } else if !self.view.next {
            FeedText::Message("{}{}", vec![label.clone(), " · Complete".into()])
        } else {
            label.clone()
        };
        self.view.feedback = feedback.english();
        if let Some(last) = self.view.feed.back_mut() {
            if failed.is_some() && !last.failed && step.event.is_some() {
                self.failed_attempts += 1;
            }
            last.failed |= failed.is_some();
            if last.body == label {
                last.body = feedback;
            } else {
                last.outcome.push(feedback);
            }
        }
        Ok(())
    }

    fn drive(
        &mut self,
        event: Option<HostEvent>,
        clock: i64,
        label: &str,
        line: &mut Line,
        expect_speech: Option<&[String]>,
    ) -> GoofResult<bool> {
        if self.inputs >= 500 {
            return Err(error("Rehearsal limit reached. Reset to continue."));
        }
        self.inputs += 1;
        let idle = event.is_none();
        let initial = idle.then(|| self.runner.state());
        sim::advance_clock(&mut self.runner, clock, self.inputs)
            .map_err(|_| error("The rehearsal timer failed. Reset to try again."))?;
        self.view.clock = clock;
        let before = initial.unwrap_or_else(|| self.runner.state());
        let errors = self.runner.task_errors();
        let mut earlier = Vec::new();
        let mut ignored = None;
        if let Some(event) = event {
            if let HostEvent::Control { id, value } = &event {
                validate_runtime_update(&self.view.defs, id, value)?;
            }
            if let HostEvent::Chat {
                badges,
                is_mod,
                is_subscriber,
                subscription_tier,
                ..
            } = &event
            {
                line.persona = Some(Persona::from_chat(
                    badges,
                    *is_mod,
                    *is_subscriber,
                    *subscription_tier,
                ));
                self.view.messages += 1;
            }
            if let HostEvent::Twitch { kind, payload } = &event {
                self.host.remember_twitch(kind, payload);
            }
            // Timer audio can still play without becoming this input's result.
            earlier = self.host.take_calls();
            self.runner.drain_emitted();
            if self.runner.push_event(event).map_err(runner_error)? == InputStatus::TriggerOff {
                ignored = Some("Ignored · Trigger is off");
            }
            self.runner.tick(clock).map_err(runner_error)?;
        }
        let after = self.runner.state();
        self.view.controls = self.runner.controls();
        let emitted = self.runner.drain_emitted();
        let calls = self.host.take_calls();
        self.present(earlier.iter().chain(&calls));

        let mut changes = live_feed::results(&before, &after);
        for call in calls.iter().take(3) {
            let binding = if call.binding == "twitch" && call.args["binding"] == "twitch.chat.send"
            {
                "twitch.chat.send"
            } else {
                &call.binding
            };
            changes.push(effect_label(binding));
        }
        self.view.feedback = label.to_owned();
        if let Some(reason) = ignored.or_else(|| live_feed::ignored(&emitted)) {
            changes.insert(0, reason.into());
            line.outcome.push(reason.into());
        } else {
            if changes.is_empty() {
                let fallback = if before != after {
                    "State changed"
                } else if idle {
                    "No state change."
                } else if line.kind == ActivityKind::Manual {
                    "Applied"
                } else if self.view.controls["paused"] == true {
                    "Paused. Resume to accept messages."
                } else {
                    "No change. Check the trigger, pause or cooldown."
                };
                changes.push(fallback.into());
            }
            if let Some(result) = live_feed::tomato_result(
                self.view
                    .example_panel
                    .as_ref()
                    .map(|p| p.manifest.panel_id.as_str()),
                &before,
                &after,
            ) {
                line.outcome.push(result);
            } else if line.kind != ActivityKind::Chat || before != after || !calls.is_empty() {
                line.outcome.clone_from(&changes);
            }
        }
        self.view.changes = changes
            .iter()
            .map(FeedText::english)
            .collect::<Vec<_>>()
            .join(" · ");
        if let Some(reason) = live_feed::task_failure(&errors, &self.runner.task_errors()) {
            self.view.changes = reason.into();
            line.fail(reason);
        }
        if !idle {
            self.attempts += 1;
            self.failed_attempts += i64::from(line.failed);
        }
        self.record(line.clone());
        Ok(expect_speech
            .is_none_or(|expected| sim::speech_matches(expected, earlier.iter().chain(&calls))))
    }

    fn present_startup(&self) {
        self.present(self.host.take_calls().iter());
    }

    fn present<'a>(&self, calls: impl Iterator<Item = &'a crate::runner::RecordedCall> + Clone) {
        if self.view.visual {
            for call in calls.clone().filter(|c| c.binding.starts_with("scene.")) {
                if let Ok(effect) = HostEffect::deserialize(&call.args)
                    && let Some((_, Some(message))) = InstanceManager::scene_effect(&effect)
                {
                    self.bus.preview_scene(&self.view.id, message);
                }
            }
        }
        if !self.view.muted {
            self.audition(calls);
        }
    }

    fn audition<'a>(&self, calls: impl Iterator<Item = &'a crate::runner::RecordedCall>) {
        for call in calls.filter(|c| c.binding == "audio.play").take(4) {
            let Some(slot) = call.args["asset"].as_str() else {
                continue;
            };
            let volume = call.args["volume"].as_f64().unwrap_or(1.) as f32;
            self.bus.preview(&self.view.id, |p| {
                let key = if let Some(item) = p.boot.media.get(slot) {
                    format!("media-{}", item.hash)
                } else if let Some(item) = p.boot.assets.get(slot) {
                    item.hash.clone()
                } else {
                    return;
                };
                if let Some((mime, bytes)) = p.assets.get(&key)
                    && mime.starts_with("audio/")
                    && let Some(player) = &self.player
                {
                    player.play(bytes.clone(), volume, false);
                }
            });
        }
    }
}
