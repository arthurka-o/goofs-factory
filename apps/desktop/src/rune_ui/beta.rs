use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

use super::bridge::Invite;
use super::i18n::{self, Language, tr};
use super::model::BetaStep;
use super::theme::{H1, H3, Pal, UI, UI_SMALL};
use super::widgets::{button_state, card, divider, field, neutral_button, neutral_button_state};
use super::{Command, Ui};

const CODE: &str = "beta.invite";

pub(super) fn gated(state: &Ui) -> bool {
    crate::integrations::server::beta_url().is_some()
        && state.snapshot.integrations.twitch.beta != BetaStep::Ready
}

fn submit(state: &mut Ui) {
    let code = state.input_text(CODE);
    if !code.trim().is_empty() && state.dispatch("beta-submit", Command::BetaExchange(Invite(code)))
    {
        state.inputs.remove(CODE);
    }
}

fn logout(state: &mut Ui) {
    state.inputs.remove(CODE);
    state.dispatch("beta-logout", Command::BetaLogout);
}

fn count(value: u64) -> String {
    if value < 1000 {
        return value.to_string();
    }
    format!("{} {:03}", count(value / 1000), value % 1000)
}

fn meter(pal: &Pal, label: &str, used: u64, limit: u64) -> El {
    let fraction = used.min(limit) as f32 / limit.max(1) as f32;
    let mut bar = row().w_full().h(5.).fill(pal.border_muted).radius(3.);
    if fraction > 0. {
        bar = bar.child(
            el().grow(fraction)
                .h(5.)
                .fill(if used >= limit {
                    pal.warning_fg
                } else {
                    pal.accent
                })
                .radius(3.),
        );
    }
    if fraction < 1. {
        bar = bar.child(el().grow(1. - fraction));
    }
    col()
        .gap(6.)
        .w_full()
        .child(
            row()
                .w_full()
                .items_center()
                .child(text(tr(label)).font(UI).color(pal.text))
                .child(el().grow(1.))
                .child(
                    text(format!("{} / {}", count(used), count(limit)))
                        .font(UI)
                        .color(pal.text_muted),
                ),
        )
        .child(bar)
}

fn usage(state: &Ui, pal: &Pal) -> El {
    let pending = state.is_pending("beta-usage");
    let mut out = col().w_full().gap(12.).child(
        row()
            .w_full()
            .items_center()
            .child(text(tr("Daily tokens")).font(H3).color(pal.text))
            .child(el().grow(1.))
            .child(
                neutral_button_state(pal, tr("Refresh usage"), pending).on_press(|s: &mut Ui| {
                    s.dispatch("beta-usage", Command::BetaUsage);
                }),
            ),
    );
    let now = crate::storage::now_ms();
    if let Some(tokens) = state
        .snapshot
        .integrations
        .twitch
        .daily_tokens
        .filter(|t| t.resets_at_ms > now)
    {
        let mins = (tokens.resets_at_ms - now + 59_999) / 60_000;
        out = out
            .child(meter(pal, "Your usage", tokens.used, tokens.limit))
            .child(meter(
                pal,
                "All beta users",
                tokens.shared_used,
                tokens.shared_limit,
            ))
            .child(
                text(i18n::message(
                    "Resets in {}h {}m at midnight UTC. Includes pending requests.",
                    &[&(mins / 60), &(mins % 60)],
                ))
                .wrap()
                .font(UI)
                .color(pal.text_muted),
            );
    } else {
        out = out.child(
            text(tr(if pending {
                "Checking usage…"
            } else {
                "Usage unavailable. Refresh to try again."
            }))
            .font(UI)
            .color(pal.text_muted),
        );
    }
    out
}

pub(super) fn account(state: &Ui, pal: &Pal) -> El {
    let integrations = &state.snapshot.integrations;
    card(pal)
        .child(text(tr("Closed beta")).font(H3).color(pal.text))
        .child(
            text(integrations.server.account_id.clone())
                .font(UI)
                .color(pal.text_muted),
        )
        .child(
            text(tr("Beta access verified"))
                .font(UI)
                .color(pal.success_fg),
        )
        .child(usage(state, pal))
        .child(
            row().child(
                neutral_button_state(pal, tr("Sign out"), state.is_pending("beta-logout"))
                    .on_press(logout),
            ),
        )
}

pub(super) fn view(state: &Ui, pal: &Pal, width: f32) -> El {
    let twitch = &state.snapshot.integrations.twitch;
    let language = match state.snapshot.profile.language {
        Language::English => Language::Russian,
        Language::Russian => Language::English,
    };
    let header = row()
        .w_full()
        .items_center()
        .gap(8.)
        .child(
            text("Goofs Factory")
                .font(H3)
                .color(pal.text)
                .min_w(0.)
                .shrink()
                .truncate(),
        )
        .child(el().grow(1.))
        .child(super::feedback::trigger(state, pal))
        .child(
            neutral_button(pal, language.name()).on_press(move |s: &mut Ui| {
                s.send(Command::SetSetting {
                    key: i18n::KEY.into(),
                    value: language.code().into(),
                });
            }),
        );
    let (title, detail) = match twitch.beta {
        BetaStep::Checking | BetaStep::Ready => ("Checking beta access…", ""),
        BetaStep::Connect => ("Closed beta", "Make games and effects your chat controls."),
        BetaStep::Browser => (
            "Finish signing in on Twitch",
            "Approve access in your browser. This window will continue automatically.",
        ),
        BetaStep::Device => (
            "Confirm on Twitch",
            "Enter this device code at twitch.tv/activate. This window will continue automatically.",
        ),
        BetaStep::Invite => (
            "Enter your invite code",
            "This Twitch account has no beta access. A one-time code links access to this account.",
        ),
        BetaStep::Retry => ("Beta sign-in", ""),
    };
    let mut body = card(pal)
        .padding(24.)
        .gap(14.)
        .child(text(tr(title)).font(H1).color(pal.text));
    if !detail.is_empty() {
        body = body.child(
            text(tr(detail))
                .font(UI)
                .w_full()
                .wrap()
                .color(pal.text_muted),
        );
    }
    let mut actions = row().w_full().gap(8.).flex_wrap();
    match twitch.beta {
        BetaStep::Connect => {
            body = body.child(
                text(tr(
                    "Sign in with Twitch, then enter your invite code if asked.",
                ))
                .font(UI)
                .w_full()
                .wrap()
                .color(pal.text),
            );
            actions = actions.child(
                button_state(pal, tr("Connect Twitch"), state.is_pending("beta-connect")).on_press(
                    |s: &mut Ui| {
                        s.dispatch("beta-connect", Command::BetaConnect);
                    },
                ),
            );
        }
        BetaStep::Browser => {
            actions = actions.child(neutral_button(pal, tr("Cancel")).on_press(logout));
        }
        BetaStep::Device => {
            if let Some(code) = twitch.user_code.as_deref() {
                body = body.child(
                    row()
                        .gap(12.)
                        .items_center()
                        .flex_wrap()
                        .child(text(code).key("twitch.code").font(H1).color(pal.text))
                        .child(super::widgets::copy_code(
                            pal,
                            code,
                            state.code_copied_until.is_some(),
                        )),
                );
            }
            actions = actions
                .child(neutral_button(pal, tr("Cancel")).on_press(logout))
                .child(
                    button_state(pal, tr("Open Twitch"), false).on_press(|s: &mut Ui| {
                        s.send(Command::BetaOpen);
                    }),
                );
        }
        BetaStep::Invite | BetaStep::Retry => {
            actions = actions.child(
                neutral_button_state(pal, tr("Sign out"), state.is_pending("beta-logout"))
                    .on_press(logout),
            );
            if twitch.beta == BetaStep::Invite {
                body = body.child(
                    field(pal, state.input(CODE), tr("Invite code"))
                        .key(CODE)
                        .on_edit(|s: &mut Ui| s.input_mut(CODE)),
                );
                actions = actions.child(
                    button_state(pal, tr("Redeem code"), state.is_pending("beta-submit"))
                        .on_press(submit),
                );
            } else {
                actions = actions.child(
                    button_state(pal, tr("Try again"), state.is_pending("beta-retry")).on_press(
                        |s: &mut Ui| {
                            s.dispatch("beta-retry", Command::BetaExchange(Invite::default()));
                        },
                    ),
                );
            }
        }
        _ => {}
    }
    if matches!(twitch.beta, BetaStep::Connect | BetaStep::Browser) {
        actions = actions.child(
            neutral_button_state(
                pal,
                tr("Get Twitch device code"),
                state.is_pending("beta-device"),
            )
            .on_press(|s: &mut Ui| {
                s.dispatch("beta-device", Command::BetaDevice);
            }),
        );
    }
    if let Some(error) = twitch.beta_error {
        body = body.child(
            text(tr(error))
                .font(UI)
                .w_full()
                .wrap()
                .color(pal.danger_fg),
        );
    }
    body = body.child(actions);
    if twitch.beta == BetaStep::Connect {
        let mut privacy = col().w_full().gap(6.);
        for line in [
            tr(
                "We verify your Twitch token and save your ID and login to track beta access and usage.",
            ),
            tr("Crash and error reports are on by default. Opt out in Settings → General."),
        ] {
            privacy = privacy.child(
                text(line)
                    .font(UI_SMALL)
                    .w_full()
                    .wrap()
                    .color(pal.text_muted),
            );
        }
        body = body.child(divider(pal)).child(privacy);
    }
    let mut panel = col()
        .w((width - 40.).clamp(240., 420.))
        .gap(16.)
        .child(header)
        .child(body);
    if let Some(update) = super::app::update_button(state, pal) {
        panel = panel.child(row().child(update));
    }
    col()
        .w_full()
        .h_full()
        .items_center()
        .justify_center()
        .fill(pal.bg_base)
        .child(
            el().absolute(0., 0.)
                .w_full()
                .h(super::app::titlebar_height())
                .window_drag(),
        )
        .child(panel)
}
