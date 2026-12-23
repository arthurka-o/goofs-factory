use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

use super::bridge::Invite;
use super::i18n::{self, Language, tr};
use super::model::BetaStep;
use super::theme::{H1, H3, Pal, UI};
use super::widgets::{button_state, card, field, neutral_button, neutral_button_state};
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
        .child(text("Goofs Factory").font(H3).color(pal.text))
        .child(el().grow(1.))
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
        BetaStep::Connect => (
            "Closed beta",
            "Connect the Twitch account you stream with. Goofs Factory verifies your Twitch token and saves your Twitch ID and login to track beta access and usage.",
        ),
        BetaStep::Browser => (
            "Finish signing in on Twitch",
            "Approve access in your browser. This window will continue automatically.",
        ),
        BetaStep::Device => (
            "Confirm on Twitch",
            "Enter this code at twitch.tv/activate. This window will continue automatically.",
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
            neutral_button_state(pal, tr("Use a code"), state.is_pending("beta-device")).on_press(
                |s: &mut Ui| {
                    s.dispatch("beta-device", Command::BetaDevice);
                },
            ),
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
    let mut panel = col()
        .w((width - 40.).clamp(240., 420.))
        .gap(16.)
        .child(header)
        .child(body.child(actions));
    if let Some(update) = super::app::update_button(state, pal) {
        panel = panel.child(row().child(update));
    }
    col()
        .w_full()
        .h_full()
        .items_center()
        .justify_center()
        .fill(pal.bg_base)
        .child(panel)
}
