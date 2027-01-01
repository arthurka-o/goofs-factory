//! Live checks reflect the active host and current grants. Starting remains a separate action.
use super::{
    Sheet, activity, setup,
    studio::{self, Split},
};
use crate::desktop::placement::PlacementState;
use crate::integrations::twitch::{TwitchEventKind, scopes_for_binding};
use crate::rune_ui::{
    Command, Layout, PanelTarget, SettingsPage, Ui, Workspace,
    i18n::{message, tr},
    model::{GoofRow, InstanceRow, grant_label, wire_name},
    placement,
    surface::{self, Glyph, body, glyph, link, rule, small, txt},
    theme::Pal,
    widgets::Clickable,
};
use rune::{Color, El, col, el, row};

pub(super) struct Requirements<'a> {
    goof: &'a GoofRow,
    run: Option<&'a InstanceRow>,
}

#[derive(Clone, Copy)]
pub(super) enum TwitchWarning {
    Access,
    Subscription,
    GoofGrant,
    Partial,
    Disabled,
}

impl TwitchWarning {
    pub(super) fn title(self) -> &'static str {
        match self {
            Self::Access => tr("Twitch needs access"),
            Self::Subscription | Self::Partial => tr("Check Twitch events"),
            Self::GoofGrant => tr("Check goof permissions"),
            Self::Disabled => tr("Viewer triggers are off"),
        }
    }
}

pub(super) struct TwitchCheck {
    pub required: bool,
    pub warning: Option<TwitchWarning>,
    pub manual_only: bool,
    has_input: bool,
}

impl<'a> Requirements<'a> {
    pub(super) fn new(goof: &'a GoofRow, run: Option<&'a InstanceRow>) -> Self {
        Self { goof, run }
    }

    fn access(&self) -> Option<&crate::instances::LiveAccess> {
        self.run.and_then(|i| i.access.as_deref())
    }

    fn has_action(&self, check: impl Fn(&str) -> bool) -> bool {
        if let Some(live) = self.access() {
            live.grants.iter().any(|grant| {
                grant.effect == crate::runner::PermissionEffect::Allow && check(&grant.action)
            })
        } else {
            self.goof.grants.iter().any(|grant| {
                grant.effect != goofs_protocol::Effect::Deny && check(&wire_name(&grant.action))
            })
        }
    }

    fn needs(&self, kind: &str) -> bool {
        let declared = match self.access() {
            Some(live) => live.integrations.iter().any(|i| wire_name(i) == kind),
            None => self.goof.integrations.iter().any(|i| i == kind),
        };
        declared || self.has_action(|name| name.split_once('.').is_some_and(|(k, _)| k == kind))
    }

    fn chat(&self) -> bool {
        self.has_action(|name| name == "twitch.chat.read")
            || self.access().map_or(self.goof.uses_chat, |a| a.uses_chat)
    }

    pub(super) fn twitch_check(&self, s: &Ui) -> TwitchCheck {
        let twitch = &s.snapshot.integrations.twitch;
        let missing = |scopes: &[&str]| {
            scopes
                .iter()
                .any(|scope| !twitch.scopes.iter().any(|v| v == scope))
        };
        let subscribed = |kind: &TwitchEventKind| {
            twitch
                .subscribed
                .as_ref()
                .is_none_or(|subscriptions| subscriptions.active.contains(kind))
        };
        let access = self.access();
        let setup = self
            .run
            .or_else(|| s.focused_instance(&self.goof.id))
            .filter(|i| i.status != "running" && i.defs.is_object())
            .map(|i| (&i.defs, &i.controls))
            .or_else(|| setup::current(s, self.goof).map(|config| config.controls(false)));
        let manual = access.map_or_else(
            || setup.is_some_and(|(defs, _)| crate::instances::setup::manual_controls(defs)),
            |active| active.manual_controls,
        );
        let mut inputs = match access {
            Some(active) => active.triggers.clone(),
            None => setup.map_or_else(Default::default, |(defs, values)| {
                crate::instances::setup::triggers::viewer_triggers(
                    defs,
                    values,
                    self.goof.bundled_content,
                )
            }),
        };
        let event_grant = access.map_or(self.goof.event_grant, |a| a.event_grant);
        let chat = TwitchEventKind::ChatMessage;
        if !inputs.complete && self.chat() && !inputs.kinds.contains(&chat) {
            inputs.kinds.push(chat);
        }
        let other_events = !inputs.complete && self.has_action(|name| name == "twitch.events.read");
        let needs_events = other_events || inputs.kinds.iter().any(|kind| *kind != chat);
        let has_input = other_events || !inputs.kinds.is_empty();
        let required = has_input || inputs.complete || self.needs("twitch") || self.needs("chat");
        let available = |kind: &TwitchEventKind| {
            (*kind == chat || event_grant) && !missing(kind.required_scopes()) && subscribed(kind)
        };
        let any_input = inputs.kinds.iter().any(available)
            || (other_events
                && TwitchEventKind::ALL
                    .iter()
                    .any(|kind| *kind != chat && available(kind)));
        let other_missing = self.has_action(|name| {
            !matches!(name, "twitch.chat.read" | "twitch.events.read")
                && missing(scopes_for_binding(name))
        });
        let warning = if !required {
            None
        } else if needs_events && !event_grant {
            Some(TwitchWarning::GoofGrant)
        } else if inputs.complete && !has_input && !other_missing {
            Some(TwitchWarning::Disabled)
        } else if !twitch.connected
            || other_missing
            || inputs
                .kinds
                .iter()
                .any(|kind| missing(kind.required_scopes()))
        {
            Some(TwitchWarning::Access)
        } else if inputs.kinds.iter().any(|kind| !subscribed(kind)) {
            Some(TwitchWarning::Subscription)
        } else if other_events
            && (twitch.subscribed.as_ref().is_some_and(|s| s.partial)
                || TwitchEventKind::ALL
                    .iter()
                    .any(|kind| *kind != chat && !available(kind)))
        {
            Some(TwitchWarning::Partial)
        } else {
            None
        };
        TwitchCheck {
            required,
            warning,
            has_input,
            manual_only: manual
                && (matches!(warning, Some(TwitchWarning::Disabled))
                    || has_input && (!twitch.connected || !any_input)),
        }
    }

    pub(super) fn uses_overlay(&self) -> bool {
        self.access()
            .map_or(self.goof.visual != Some(false), |a| a.visual)
            || self.has_action(|name| matches!(name, "audio.play" | "tts.speak"))
    }
}

pub(super) fn permission_detail(action: &str) -> Option<&'static str> {
    Some(match action {
        "twitch.chat.read" => tr("Read chat."),
        "twitch.events.read" => tr("Read Twitch events."),
        "chat.send" | "twitch.chat.send" => tr("Send chat messages."),
        "audio.play" => tr("Play audio."),
        "tts.speak" => tr("Speak aloud."),
        "llm.complete" => tr("Ask the AI model."),
        "twitch.stream.read" => tr("Read Twitch stream details."),
        "twitch.poll.manage" => tr("Manage Twitch polls."),
        "twitch.prediction.manage" => tr("Manage Twitch predictions."),
        "twitch.points.manage" => tr("Manage Channel Points rewards."),
        "obs.state.read" => tr("Read the OBS status."),
        "obs.scene.switch" => tr("Switch OBS scenes."),
        "obs.input.write" => tr("Change OBS sources."),
        "obs.filter.write" => tr("Change OBS filters."),
        "obs.stream.stop" => tr("Stop the broadcast when armed."),
        _ => return None,
    })
}

fn permission_summary(
    actions: impl ExactSizeIterator<Item = Option<String>>,
    live: bool,
) -> String {
    let count = actions.len();
    if count == 0 {
        return tr("No permissions requested.").into();
    }
    let mut list = Vec::new();
    for action in actions {
        let action = action.as_deref().unwrap_or_default();
        // The runner adds these local grants to every goof. Keep them in the detailed list.
        if live && matches!(action, "state.read" | "state.write" | "controls.update") {
            continue;
        }
        let Some(name) = permission_detail(action) else {
            return message("Review the access rules for this goof ({}).", &[&count]);
        };
        if !list.contains(&name) {
            list.push(name);
        }
    }
    if list.is_empty() {
        return message("Review the access rules for this goof ({}).", &[&count]);
    }
    list.join(" ")
}

fn requested_summary(g: &GoofRow) -> String {
    let actions = g.grants.iter().map(|grant| {
        (grant.effect == goofs_protocol::Effect::Allow).then(|| wire_name(&grant.action))
    });
    permission_summary(actions, false)
}

fn requests_stop(g: &GoofRow) -> bool {
    g.grants.iter().any(|grant| {
        wire_name(&grant.action) == "obs.stream.stop"
            && grant.effect != goofs_protocol::Effect::Deny
    })
}

pub(super) fn permissions(s: &Ui, p: &Pal, g: &GoofRow, live: Option<&InstanceRow>) -> El {
    let mut out = col().w_full().min_w(0.).gap(12.);
    if let Some(run) = live {
        let Some(access) = &run.access else {
            return out.child(body(tr("Loading…"), p.text_muted));
        };
        let grants = &access.grants;
        let actions = grants.iter().map(|grant| {
            (grant.effect == crate::runner::PermissionEffect::Allow).then(|| grant.action.clone())
        });
        out = out.child(body(permission_summary(actions, true), p.text).wrap());
        for grant in grants {
            let effect = wire_name(&grant.effect);
            let label = format!("{} {} ({effect})", grant.action, grant.resource);
            out = out
                .child(rule(p))
                .child(small(label, p.text_muted).w_full().wrap());
        }
        return permission_notes(
            s,
            p,
            out,
            Requirements::new(g, live).twitch_check(s).required,
            run.can_arm_stream_stop,
        );
    }
    if let Some(reason) = &g.consent_error {
        out = out.child(body(tr(reason), p.warning_fg).wrap());
    }
    out = out.child(body(requested_summary(g), p.text).wrap());
    for grant in &g.grants {
        out = out
            .child(rule(p))
            .child(small(grant_label(grant), p.text_muted).w_full().wrap());
    }
    out = permission_notes(
        s,
        p,
        out,
        Requirements::new(g, None).twitch_check(s).required,
        requests_stop(g),
    );
    if g.consent_error.is_some() || g.stale || g.generated_error.is_some() {
        let id = g.id.clone();
        out = out.child(link(p, tr("Open Workbench")).on_press(move |s: &mut Ui| {
            s.workbench_selected = Some(format!("changes:{id}"));
            s.goto(super::Screen::Workbench)
        }));
    }
    out
}

fn permission_notes(s: &Ui, p: &Pal, mut out: El, needs_twitch: bool, stop: bool) -> El {
    let twitch = &s.snapshot.integrations.twitch;
    if needs_twitch
        && twitch.connected
        && !twitch
            .scopes
            .iter()
            .any(|v| v == "channel:read:subscriptions")
    {
        out = out.child(
            small(
                tr("Subscriber tiers are unknown. Reconnect Twitch to enable tier lookup."),
                p.warning_fg,
            )
            .wrap(),
        );
    }
    if stop {
        out = out.child(
            body(
                tr("Stopping the stream requires one-shot arming in Live."),
                p.warning_fg,
            )
            .wrap(),
        );
    }
    out
}

struct Checks<'a> {
    p: &'a Pal,
    l: Layout,
    w: f32,
}

impl Checks<'_> {
    fn line(&self, icon: Glyph, color: Color, title: &str, hint: &str, action: Option<El>) -> El {
        let p = self.p;
        let (height, space) = if self.l.tight_studio() {
            (66., 9.)
        } else if self.l.height <= 750. {
            (72., 13.)
        } else if self.l.height <= 820. {
            (76., 15.)
        } else {
            (82., 17.)
        };
        let narrow = self.w < 422.;
        let mut copy = col()
            .min_w(0.)
            .grow(1.)
            .shrink()
            .gap(3.)
            .child(txt(title, 14., 565., 21., -0.16, p.text).wrap())
            .children((!hint.is_empty()).then(|| small(hint, p.text_muted).wrap()));
        let mut action = action;
        if narrow {
            copy = copy.children(action.take().map(|a| row().min_w(0.).child(a)));
        }
        col()
            .w_full()
            .min_w(0.)
            .child(
                row()
                    .w_full()
                    .min_w(0.)
                    .min_h(height - 1.)
                    .py(space)
                    .items_center()
                    .gap(if narrow { 11. } else { 16. })
                    .child(glyph(icon, 19., color))
                    .child(copy)
                    .children(action),
            )
            .child(rule(p))
    }

    fn overlay(&self, run: &InstanceRow) -> El {
        let p = self.p;
        let id = run.id.clone();
        let placed = &run.placement;
        let open = move |s: &mut Ui| placement::open(s, id.clone());
        match &placed.state {
            PlacementState::Unplaced => self.line(
                Glyph::Alert,
                p.warning_fg,
                tr("OBS overlay"),
                if run.access.as_ref().is_some_and(|a| !a.visual) {
                    tr("Viewers hear this goof through an OBS Browser Source.")
                } else {
                    tr("Add this goof to a scene so viewers can see it.")
                },
                Some(surface::primary(p, tr("Place overlay"), true).on_press(open)),
            ),
            PlacementState::Unverified(reason) => self.line(
                Glyph::Alert,
                p.warning_fg,
                tr("Check scene in OBS"),
                &reason.as_ref().map_or_else(
                    || tr("Check for an existing Browser Source before adding one.").to_owned(),
                    |cause| {
                        message(
                            "Tracking stopped. {} Check the browser source in OBS.",
                            &[&tr(cause)],
                        )
                    },
                ),
                Some(link(p, tr("Overlay setup")).on_press(|s: &mut Ui| {
                    s.studio_sheet = Some(Sheet::Manual);
                })),
            ),
            PlacementState::Following => {
                let id = run.id.clone();
                self.line(
                    Glyph::Select,
                    p.success_fg,
                    &message("Placed in {}", &[&placed.scene]),
                    &placement::target(placed),
                    Some(
                        link(p, tr("Stop following"))
                            .help(tr("Stopping tracking leaves the Browser Source in OBS."))
                            .on_press(move |s: &mut Ui| placement::stop(s, id.clone())),
                    ),
                )
            }
            PlacementState::Failed(reason) => self.line(
                Glyph::Alert,
                p.danger_fg,
                tr("Couldn’t add overlay"),
                tr(reason),
                Some(surface::secondary(p, tr("Try again"), Some(Glyph::Rotate)).on_press(open)),
            ),
        }
    }

    fn connections(&self, s: &Ui, g: &GoofRow, live: Option<&InstanceRow>) -> El {
        let p = self.p;
        let services = &s.snapshot.integrations;
        let mut out = col()
            .min_w(0.)
            .w_full()
            .role("group")
            .label(tr("Goof readiness"))
            .child(rule(p));
        let requirements = Requirements::new(g, live);
        let check = requirements.twitch_check(s);
        if check.required {
            if let Some(warning) = check.warning {
                let hint = match warning {
                    TwitchWarning::GoofGrant => {
                        tr("This goof doesn’t have permission to receive Twitch events.")
                    }
                    TwitchWarning::Disabled => {
                        tr("Turn on a trigger in Configure for the next run.")
                    }
                    TwitchWarning::Subscription => {
                        tr("Twitch didn’t start all requested events. Reconnect and try again.")
                    }
                    TwitchWarning::Partial => {
                        tr("Some Twitch events are unavailable. Check which ones this goof uses.")
                    }
                    TwitchWarning::Access if live.is_some() && check.manual_only => {
                        tr("Viewers can’t trigger this goof on Twitch.")
                    }
                    TwitchWarning::Access if services.twitch.connected && !check.manual_only => {
                        tr("Reconnect Twitch to grant the requested permissions.")
                    }
                    TwitchWarning::Access
                        if requirements.chat()
                            && requirements.has_action(|name| name == "twitch.events.read") =>
                    {
                        tr("Reconnect for chat and Twitch events.")
                    }
                    TwitchWarning::Access => tr("Reconnect to use Twitch."),
                };
                let action = (!matches!(
                    warning,
                    TwitchWarning::GoofGrant | TwitchWarning::Disabled
                ))
                .then(|| {
                    link(p, tr("Reconnect Twitch"))
                        .child(glyph(Glyph::Arrow, 14., p.text_accent))
                        .disabled(s.is_pending("twitch-connect"))
                        .on_press(|s: &mut Ui| {
                            let identity = s.snapshot.integrations.twitch.identity.clone();
                            s.dispatch("twitch-connect", Command::TwitchConnect { identity });
                        })
                });
                out =
                    out.child(self.line(Glyph::Alert, p.warning_fg, warning.title(), hint, action));
            } else {
                out = out.child(self.line(
                    Glyph::Select,
                    p.success_fg,
                    tr("Twitch connected"),
                    if check.has_input {
                        tr("Ready for Twitch inputs.")
                    } else {
                        tr("Twitch access is ready.")
                    },
                    None,
                ));
            }
        }
        let settings = |label: &str, page| {
            Some(
                link(p, label)
                    .on_press(move |s: &mut Ui, tx: &mut rune::Tx| s.goto_settings(page, tx)),
            )
        };
        let overlay = requirements.uses_overlay();
        if overlay || requirements.needs("obs") {
            let online = services.obs.online;
            let (icon, color, title) = if online {
                (Glyph::Select, p.success_fg, tr("OBS connected"))
            } else {
                (Glyph::Alert, p.warning_fg, tr("OBS is offline"))
            };
            let stop = live.map_or_else(|| requests_stop(g), |run| run.can_arm_stream_stop);
            let hint = if stop {
                tr("Stopping the stream requires one-shot arming in Live.")
            } else if !online && !requirements.needs("obs") {
                if live.is_some() {
                    tr("The goof runs without OBS.")
                } else {
                    tr("You can start without OBS.")
                }
            } else {
                ""
            };
            let action = if online {
                requirements.needs("obs").then(|| {
                    link(p, tr("Open OBS settings")).on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                        s.goto_settings(SettingsPage::Obs, tx)
                    })
                })
            } else {
                Some(
                    link(p, tr("Connect OBS"))
                        .key("live-connect-obs")
                        .disabled(s.is_pending("obs-probe") || services.obs.waiting)
                        .on_press(|s: &mut Ui| {
                            if s.dispatch("obs-probe", Command::ObsRefresh) {
                                s.studio_sheet = Some(Sheet::Obs);
                            }
                        }),
                )
            };
            out = out.child(self.line(icon, color, title, hint, action));
        }
        if overlay && let Some(run) = live {
            out = out.child(self.overlay(run));
        }
        if requirements.needs("tts") && !services.tts_ready() {
            out = out.child(self.line(
                Glyph::Alert,
                p.warning_fg,
                tr("Voice setup needed"),
                "",
                settings(tr("Open voice settings"), SettingsPage::Tts),
            ));
        }
        if requirements.needs("llm") && !services.llm_ready() {
            out = out.child(self.line(
                Glyph::Alert,
                p.warning_fg,
                tr("AI setup needed"),
                "",
                settings(tr("Open AI settings"), SettingsPage::Models),
            ));
        }
        if live.is_some() {
            return out;
        }
        let problem = g
            .consent_error
            .as_deref()
            .or(g.generated_error.as_deref())
            .or_else(|| {
                g.stale
                    .then(|| tr("Review the changed files in Workbench before starting."))
            });
        let hint = problem.map_or_else(|| requested_summary(g), |e| tr(e).into());
        out = out.child(
            self.line(
                Glyph::Shield,
                if problem.is_some() {
                    p.warning_fg
                } else {
                    p.success_fg
                },
                tr("Goof permissions"),
                &hint,
                Some(
                    link(p, tr("Review"))
                        .key("review-permissions")
                        .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Permissions)),
                ),
            ),
        );
        out
    }
}

fn stop_warning() -> &'static str {
    tr(
        "This goof is stopped. Check disk space and retry saving before you quit to keep recent progress. Goofs Factory may retry on restart.",
    )
}

fn retry_stop(s: &Ui, p: &Pal, run: &InstanceRow) -> El {
    let key = format!("save-stopped:{}", run.id);
    let command = Command::SaveStopped {
        instance_id: run.id.clone(),
        updated_at: run.updated_at,
    };
    surface::primary(p, tr("Retry saving Stop"), !s.is_pending(&key)).on_press(move |s: &mut Ui| {
        s.dispatch(key.clone(), command.clone());
    })
}

pub(super) fn recovery(s: &Ui, p: &Pal, run: &InstanceRow, l: Layout) -> El {
    surface::page(l)
        .scroll(Default::default())
        .items_center()
        .child(surface::header(p, l, &run.name, row()))
        .child(
            col()
                .w(l.surface_width().min(660.))
                .min_w(0.)
                .py(30.)
                .gap(16.)
                .child(surface::subheading(p, tr("Goof stopped")))
                .child(body(stop_warning(), p.text_muted).wrap())
                .child(row().child(retry_stop(s, p, run))),
        )
}

fn start_actions(s: &Ui, p: &Pal, g: &GoofRow, i: Option<&InstanceRow>) -> El {
    let id = g.id.clone();
    let target = i.map(|i| i.id.clone());
    let key = format!("start:{id}");
    let pending = s.is_pending(&key);
    let alternative = if let Some(saved) = i {
        let lock = key.clone();
        let data = Command::StartSaved {
            goof_id: id.clone(),
            instance_id: saved.id.clone(),
            replace: saved.saved_progress,
        };
        let warning = message(
            "Reset progress for {name} and use the latest defaults from Configure, including media and voice assignments? This can’t be undone.",
            &[&saved.name],
        );
        link(p, tr("Start fresh"))
            .disabled(pending || saved.saved_progress.is_none())
            .on_press(move |s: &mut Ui| {
                s.open_confirm(
                    tr("Start fresh?"),
                    warning.clone(),
                    tr("Start fresh"),
                    lock.clone(),
                    data.clone(),
                )
            })
    } else {
        surface::tool(p, Glyph::Back, tr("Back to rehearsal"))
            .px(0.)
            .on_press(|s: &mut Ui| s.select_workspace(Workspace::Rehearse))
    };
    if let Some(run) = i.filter(|run| run.retry_on_restart) {
        return row()
            .w_full()
            .min_w(0.)
            .items_center()
            .gap(10.)
            .flex_wrap()
            .child(alternative)
            .child(el().grow(1.))
            .child(retry_stop(s, p, run));
    }
    let manual = Requirements::new(g, i).twitch_check(s).manual_only;
    let label = match (i.is_some(), manual) {
        (true, true) => tr("Resume with manual controls"),
        (true, false) => tr("Resume goof"),
        (false, true) => tr("Start with manual controls"),
        (false, false) => tr("Start goof"),
    };
    let start = row()
        .min_w(0.)
        .min_h(44.)
        .items_center()
        .justify_center()
        .gap(8.)
        .px(19.)
        .py(7.)
        .fill(p.accent)
        .radius(7.)
        .clickable(p, label)
        .key("start-goof")
        .hover(p.hover)
        .press(p.pressed)
        .disabled(pending || g.consent_error.is_some())
        .busy(pending)
        .child(glyph(Glyph::Play, 14., p.text_contrast))
        .child(
            txt(label, 14., 550., 18.2, -0.16, p.text_contrast)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
        .on_press(move |s: &mut Ui| {
            let command = match &target {
                Some(saved) => Command::StartSaved {
                    goof_id: id.clone(),
                    instance_id: saved.clone(),
                    replace: None,
                },
                None => Command::InstanceStart {
                    goof_id: id.clone(),
                },
            };
            s.dispatch(key.clone(), command);
        });
    row()
        .w_full()
        .min_w(0.)
        .items_center()
        .gap(10.)
        .flex_wrap()
        .child(alternative)
        .child(el().grow(1.))
        .child(start)
}

fn ready(s: &Ui, p: &Pal, g: &GoofRow, i: Option<&InstanceRow>, l: Layout) -> El {
    let title = if i.is_some_and(|run| run.retry_on_restart) {
        tr("Goof stopped").to_owned()
    } else if let Some(i) = i {
        message("Resume {name}?", &[&i.name])
    } else {
        tr("Before you start").into()
    };
    let hint = if i.is_some_and(|run| run.retry_on_restart) {
        stop_warning()
    } else if i.is_some() {
        tr("Resume keeps your saved progress and settings.")
    } else if s.snapshot.rehearsal.is_some() {
        tr("Starting this goof ends rehearsal. It doesn’t start an OBS broadcast.")
    } else {
        tr("Starting a goof doesn’t start an OBS broadcast.")
    };
    let width = l.surface_width().min(660.);
    let top = if l.height <= 750. {
        30.
    } else if l.height <= 820. {
        42.
    } else {
        (l.height * 0.07).clamp(38., 86.)
    };
    let gap = if l.height <= 750. { 24. } else { 30. };
    let body = col()
        .w(width)
        .min_w(0.)
        .gap(gap)
        .child(
            col()
                .w_full()
                .min_w(0.)
                .gap(10.)
                .child(
                    txt(title, 24., 610., 32.4, -0.84, p.text)
                        .role("heading")
                        .level(2)
                        .wrap(),
                )
                .child(body(hint, p.text_muted).wrap()),
        )
        .child(Checks { p, l, w: width }.connections(s, g, None))
        .child(start_actions(s, p, g, i));
    col().items_center().pt(top).pb(24.).child(body)
}

pub(super) fn view(s: &Ui, p: &Pal, g: &GoofRow, i: Option<&InstanceRow>, l: Layout) -> El {
    let Some(run) = i.filter(|i| i.status == "running") else {
        return ready(s, p, g, i, l);
    };
    let split = Split::new(l, true);
    let w = split.main;
    let mut header = row()
        .w_full()
        .min_w(0.)
        .gap(12.)
        .min_h(34.)
        .items_center()
        .flex_wrap()
        .child(surface::subheading(p, tr("Live controls")))
        .child(el().grow(1.));
    let controls = if let Some(deck) = studio::deck(
        s,
        p,
        PanelTarget::Live(run.id.clone()),
        &run.defs,
        &run.controls,
        w,
        (l.height * 0.106).clamp(72., 96.),
    ) {
        header = header.children(deck.stats);
        deck.actions
    } else {
        body(tr("This goof runs without manual controls."), p.text_muted).wrap()
    };
    let mut main = col().min_w(0.).child(header).child(
        col()
            .min_w(0.)
            .w_full()
            .pt(if l.tight_studio() { 10. } else { 17. })
            .pb(if l.tight_studio() {
                20.
            } else {
                (l.height * 0.05).clamp(30., 52.)
            })
            .child(controls),
    );
    if run.can_arm_stream_stop || run.stream_stop_armed {
        main = main.child(
            col()
                .w_full()
                .min_w(0.)
                .pb(18.)
                .child(studio::stream_stop_card(s, p, run)),
        );
    }
    let mut connections = Checks { p, l, w }.connections(s, g, Some(run));
    let requirements = Requirements::new(g, Some(run));
    let check = requirements.twitch_check(s);
    if let Some(line) = studio::play_line(s, p, g) {
        let heading = if check.warning.is_some() {
            tr("Configured triggers")
        } else {
            tr("How viewers play")
        };
        connections = connections.child(
            col()
                .w_full()
                .min_w(0.)
                .pt(if l.tight_studio() { 11. } else { 29. })
                .gap(9.)
                .child(txt(heading, 14., 565., 21., -0.16, p.text))
                .child(line),
        );
    }
    let events = activity::live(s, p, run, l, &split);
    if l.width <= 730. {
        split.panes(p, main, events).child(connections.pt(14.))
    } else {
        split.panes(p, main.child(connections), events)
    }
}
