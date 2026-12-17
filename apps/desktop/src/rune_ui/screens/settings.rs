//! The settings of the app and the state of the integrations.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::model::{
    KEY_LLM_BUDGET, KEY_LLM_MODE, KEY_LLM_VENDOR, KEY_SERVER_URL, KEY_TTS_BUDGET, KEY_TTS_MODE,
    KEY_TTS_VENDOR,
};
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, divider, field, key_value, nav_row, neutral_button, section, status_dot,
    titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

impl SettingsPage {
    /// The name of the page in the settings rail.
    pub fn label(self) -> &'static str {
        match self {
            SettingsPage::General => "General",
            SettingsPage::Appearance => "Appearance",
            SettingsPage::Shortcuts => "Shortcuts",
            SettingsPage::Twitch => "Twitch",
            SettingsPage::Obs => "OBS",
            SettingsPage::Models => "Models & Voice",
            SettingsPage::Updates => "Server & Updates",
            SettingsPage::Extensions => "Extensions",
            SettingsPage::Service => "Local service",
            SettingsPage::Workspace => "Workspace",
        }
    }
}

/// The pages of the settings rail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsPage {
    General,
    Appearance,
    Shortcuts,
    Twitch,
    Obs,
    Models,
    Updates,
    Extensions,
    Service,
    Workspace,
}

/// The settings and the integrations.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let page = state.settings_page;
    let header = page_header(
        pal,
        "Settings",
        &format!("{} · {}", page.label(), state.snapshot.profile.url),
        vec![neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh))],
    );
    let mut cards = col().h_full().gap(8.0).min_w(0.0).min_h(0.0);
    match page {
        SettingsPage::General => cards = cards.child(general_card(state, pal)),
        SettingsPage::Appearance => cards = cards.child(appearance_card(state, pal)),
        SettingsPage::Shortcuts => cards = cards.child(shortcuts_card(state, pal)),
        SettingsPage::Twitch => cards = cards.child(twitch_card(state, pal)),
        SettingsPage::Obs => cards = cards.child(obs_card(state, pal)),
        SettingsPage::Models => {
            cards = cards
                .child(model_card(state, pal, "Language model", "llm"))
                .child(model_card(state, pal, "Voice", "tts"))
                .child(usage_card(state, pal));
        }
        SettingsPage::Updates => {
            cards = cards
                .child(server_account_card(state, pal))
                .child(library_sync_card(state, pal))
                .child(updates_card(state, pal));
        }
        SettingsPage::Extensions => cards = cards.child(extensions_card(state, pal)),
        SettingsPage::Service => cards = cards.child(service_card(state, pal)),
        SettingsPage::Workspace => cards = cards.child(workspace_card(state, pal)),
    }
    let cards = cards
        .scroll(rune::ScrollSpec::default())
        .shrink()
        .min_h(0.0)
        .grow(1.0);
    let body = if layout.width >= 900.0 {
        row()
            .w_full()
            .h_full()
            .gap(8.0)
            .min_w(0.0)
            .min_h(0.0)
            .grow(1.0)
            .child(
                rail(state, pal)
                    .shrink()
                    .w(if layout.compact() { 180.0 } else { 200.0 })
                    .h_full(),
            )
            .child(cards.grow(1.0).min_w(0.0))
    } else {
        col()
            .w_full()
            .h_full()
            .min_w(0.0)
            .min_h(0.0)
            .gap(8.0)
            .child(settings_tabs(state, pal).shrink())
            .child(cards.w_full())
    };
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(8.0)
        .child(header)
        .child(body)
}

fn rail(state: &Ui, pal: &Pal) -> El {
    let mut out = col().w_full().h_full().gap(2.0);
    out = out.child(section(pal, "CLIENT"));
    for page in [
        SettingsPage::General,
        SettingsPage::Appearance,
        SettingsPage::Shortcuts,
    ] {
        out = out.child(
            nav_row(pal, page.label(), state.settings_page == page, None, None)
                .on_press(move |s: &mut Ui| s.settings_page = page),
        );
    }
    out = out.child(section(pal, "INTEGRATIONS"));
    for page in [
        SettingsPage::Twitch,
        SettingsPage::Obs,
        SettingsPage::Models,
    ] {
        out = out.child(
            nav_row(pal, page.label(), state.settings_page == page, None, None)
                .on_press(move |s: &mut Ui| s.settings_page = page),
        );
    }
    out = out.child(section(pal, "ACCOUNT"));
    let page = SettingsPage::Updates;
    out = out.child(
        nav_row(pal, page.label(), state.settings_page == page, None, None)
            .on_press(move |s: &mut Ui| s.settings_page = page),
    );
    out = out.child(section(pal, "ADVANCED"));
    for page in [
        SettingsPage::Extensions,
        SettingsPage::Service,
        SettingsPage::Workspace,
    ] {
        out = out.child(
            nav_row(pal, page.label(), state.settings_page == page, None, None)
                .on_press(move |s: &mut Ui| s.settings_page = page),
        );
    }
    out = out.child(el().grow(1.0));
    out = out.child(divider(pal));
    out = out.child(text("Goofs Factory").font(UI_SMALL).color(pal.text_faint));
    out
}

fn settings_tabs(state: &Ui, pal: &Pal) -> El {
    let mut out = row().w_full().min_w(0.0).gap(4.0).flex_wrap();
    for page in [
        SettingsPage::General,
        SettingsPage::Appearance,
        SettingsPage::Shortcuts,
        SettingsPage::Twitch,
        SettingsPage::Obs,
        SettingsPage::Models,
        SettingsPage::Updates,
        SettingsPage::Extensions,
        SettingsPage::Service,
        SettingsPage::Workspace,
    ] {
        let selected = state.settings_page == page;
        out = out.child(
            row()
                .h(26.0)
                .px(9.0)
                .items_center()
                .radius(6.0)
                .fill(if selected { pal.layer2 } else { pal.bg_base })
                .border(
                    1.0,
                    if selected {
                        pal.border_base
                    } else {
                        pal.border_muted
                    },
                )
                .hover(pal.hover)
                .press(pal.pressed)
                .child(
                    text(page.label())
                        .font(if selected { UI_MED } else { UI_SMALL })
                        .color(if selected { pal.text } else { pal.text_muted }),
                )
                .on_press(move |s: &mut Ui| s.settings_page = page),
        );
    }
    out
}

fn general_card(state: &Ui, pal: &Pal) -> El {
    let profile = &state.snapshot.profile;
    let mut out = titled_card(
        pal,
        "General",
        Some("The running app, profile and local service"),
    );
    out = out.child(key_value(pal, "Version", &profile.version));
    out = out.child(key_value(pal, "Profile", &profile.root));
    out = out.child(key_value(pal, "Server", &profile.url));
    out = out.child(key_value(
        pal,
        "Mode",
        if profile.test_mode {
            "test"
        } else if profile.live {
            "live"
        } else {
            "offline"
        },
    ));
    out
}

fn appearance_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Appearance", None);
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("Theme").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(theme_chip(state, pal, "dark"))
                    .child(theme_chip(state, pal, "light"))
                    .child(theme_chip(state, pal, "system")),
            ),
    );
    out
}

fn shortcuts_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Shortcuts",
        Some("mod is Ctrl on Linux and Windows, Cmd on macOS; separate alternatives with commas"),
    );
    for item in &state.snapshot.profile.shortcuts {
        let key = item.key.clone();
        let input_key = item.key.clone();
        let placeholder = if item.valid {
            item.default_value.clone()
        } else {
            format!("invalid: {}", item.value)
        };
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(text(item.label.clone()).font(UI).color(pal.text).w(120.0))
                .child(
                    field(pal, state.input(&input_key), &placeholder)
                        .grow(1.0)
                        .min_w(120.0)
                        .max_w(180.0)
                        .on_edit(move |s: &mut Ui| s.input_mut(&input_key)),
                )
                .child(neutral_button(pal, "Save").on_press(move |s: &mut Ui| {
                    let value = s.input_text(&key);
                    s.send(Command::SetSetting {
                        key: key.clone(),
                        value,
                    });
                }))
                .child(el().grow(1.0))
                .child(
                    text(item.display.clone())
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .truncate(),
                ),
        );
    }
    out
}

fn theme_chip(state: &Ui, pal: &Pal, value: &str) -> El {
    let selected = state.snapshot.profile.theme == value;
    let label = match value {
        "dark" => "Dark",
        "light" => "Light",
        _ => "System",
    };
    let value = value.to_string();
    let chip = row()
        .h(24.0)
        .px(9.0)
        .items_center()
        .radius(6.0)
        .fill(if selected {
            pal.accent
        } else {
            pal.button_neutral
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_SMALL).color(if selected {
            pal.text_contrast
        } else {
            pal.text
        }));
    chip.on_press(move |s: &mut Ui| s.set_theme(&value))
}

fn twitch_card(state: &Ui, pal: &Pal) -> El {
    let twitch = &state.snapshot.integrations.twitch;
    let mut out = titled_card(pal, "Twitch", None);
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text("Channel").font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if twitch.connected {
                    "connected"
                } else {
                    "not connected"
                },
                if twitch.connected {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            )),
    );
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(text("Identity").font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("twitch.identity"),
                    &twitch.identity,
                )
                .on_edit(|s: &mut Ui| s.input_mut("twitch.identity")),
            ),
    );
    let scopes = if twitch.scopes.is_empty() {
        "—".to_string()
    } else {
        twitch.scopes.join(", ")
    };
    out = out.child(key_value(pal, "Scopes", &scopes));
    if let Some(code) = twitch.user_code.as_ref() {
        out = out.child(key_value(pal, "Device code", code));
    }
    if let Some(uri) = twitch.verification_uri.as_ref() {
        out = out.child(key_value(pal, "Confirm at", uri));
    }
    if let Some(error) = twitch.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .flex_wrap()
            .child(neutral_button(pal, "Connect").on_press(|s: &mut Ui| {
                let mut identity = s.input_text("twitch.identity");
                if identity.trim().is_empty() {
                    identity = s.snapshot.integrations.twitch.identity.clone();
                } else {
                    identity = identity.trim().to_string();
                }
                s.send(Command::TwitchConnect { identity });
            }))
            .child(neutral_button(pal, "Device code").on_press(|s: &mut Ui| {
                let mut identity = s.input_text("twitch.identity");
                if identity.trim().is_empty() {
                    identity = s.snapshot.integrations.twitch.identity.clone();
                } else {
                    identity = identity.trim().to_string();
                }
                s.send(Command::TwitchDeviceCode { identity });
            }))
            .child(neutral_button(pal, "Check").on_press(|s: &mut Ui| s.send(Command::TwitchPoll)))
            .child(
                neutral_button(pal, "Disconnect")
                    .on_press(|s: &mut Ui| s.send(Command::TwitchDisconnect)),
            ),
    );
    out
}

fn server_account_card(state: &Ui, pal: &Pal) -> El {
    let server = &state.snapshot.integrations.server;
    let mut out = titled_card(
        pal,
        "Server account",
        Some(if server.connected {
            "uses the managed gateway and curated library"
        } else {
            "optional; connect to use managed keys and the curated library"
        }),
    );
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text("Account").font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if server.connected {
                    "signed in"
                } else {
                    "signed out"
                },
                if server.connected {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            )),
    );
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(text("Server URL").font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("server.url"),
                    "https://goofs.example or http://127.0.0.1:8787",
                )
                .on_edit(|s: &mut Ui| s.input_mut("server.url")),
            ),
    );
    if server.connected {
        if !server.email.is_empty() {
            out = out.child(key_value(pal, "Email", &server.email));
        }
        let plan = match (server.plan.as_str(), server.subscription_status.as_str()) {
            ("", _) | (_, "") => "—".to_string(),
            (plan, status) => format!("{plan} · {status}"),
        };
        out = out.child(key_value(pal, "Plan", &plan));
        if !server.account_id.is_empty() {
            out = out.child(key_value(pal, "Account id", &server.account_id));
        }
    }
    if let Some(error) = server.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .flex_wrap()
            .child(neutral_button(pal, "Save URL").on_press(|s: &mut Ui| {
                let url = s.input_text("server.url");
                s.send(Command::SetSetting {
                    key: KEY_SERVER_URL.to_string(),
                    value: url,
                });
            }))
            .child(
                neutral_button(pal, "Sign in").on_press(|s: &mut Ui| s.send(Command::ServerSignIn)),
            )
            .child(
                neutral_button(pal, "Refresh")
                    .on_press(|s: &mut Ui| s.send(Command::ServerRefresh)),
            )
            .child(
                neutral_button(pal, "Sign out")
                    .on_press(|s: &mut Ui| s.send(Command::ServerSignOut)),
            ),
    );
    out
}

fn library_sync_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Library sync",
        Some("Signed curated artifacts cached from the server"),
    );
    out = out.child(row().w_full().min_w(0.0).gap(8.0).flex_wrap().child(
        neutral_button(pal, "Sync library").on_press(|s: &mut Ui| s.send(Command::LibrarySync)),
    ));
    if state.snapshot.curated.is_empty() {
        out = out.child(status_dot(
            pal,
            "No curated artifact is cached",
            Tone::Muted,
        ));
        return out;
    }
    for item in &state.snapshot.curated {
        out = out.child(key_value(
            pal,
            &item.id,
            &format!("{} · {} · {} bytes", item.version, item.channel, item.bytes),
        ));
    }
    out
}

fn updates_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Updates",
        Some("The signed release channel of the app"),
    );
    out = out.child(row().w_full().min_w(0.0).gap(8.0).flex_wrap().child(
        neutral_button(pal, "Check updates").on_press(|s: &mut Ui| s.send(Command::UpdatesCheck)),
    ));
    if let Some(update) = state.snapshot.update.as_ref() {
        if update.available {
            out = out.child(key_value(
                pal,
                "Update",
                &format!("{} · sequence {}", update.release_id, update.sequence),
            ));
            if let Some(path) = update.downloaded_path.as_ref() {
                out = out.child(key_value(pal, "Downloaded", path));
                out = out.child(
                    neutral_button(pal, "Install update")
                        .on_press(|s: &mut Ui| s.send(Command::UpdatesInstall)),
                );
            } else {
                out = out.child(
                    neutral_button(pal, "Download update")
                        .on_press(|s: &mut Ui| s.send(Command::UpdatesDownload)),
                );
            }
        } else {
            out = out.child(status_dot(
                pal,
                "No newer release on this channel",
                Tone::Muted,
            ));
        }
    }
    if let Some(release) = update_installed_label(state) {
        out = out.child(key_value(pal, "Installed", &release));
    }
    let rollback_available = state
        .snapshot
        .update
        .as_ref()
        .is_some_and(|update| update.rollback_available);
    if rollback_available {
        out = out.child(
            neutral_button(pal, "Roll back update")
                .on_press(|s: &mut Ui| s.send(Command::UpdatesRollback)),
        );
    }
    out
}

fn update_installed_label(state: &Ui) -> Option<String> {
    let update = state.snapshot.update.as_ref()?;
    let release = update.installed_release_id.as_ref()?;
    Some(format!(
        "{} · sequence {}",
        release, update.installed_sequence
    ))
}

fn extensions_card(state: &Ui, pal: &Pal) -> El {
    let extensions = &state.snapshot.extensions;
    let mut out = titled_card(
        pal,
        "Extensions",
        Some("Extension packs contribute only after consent"),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("extensions.path"),
                    "/path/to/extension-pack",
                )
                .grow(1.0)
                .min_w(0.0)
                .on_edit(|s: &mut Ui| s.input_mut("extensions.path")),
            )
            .child(neutral_button(pal, "Install pack").on_press(|s: &mut Ui| {
                let path = s.input_text("extensions.path");
                if !path.trim().is_empty() {
                    s.send(Command::ExtensionInstall { path });
                }
            })),
    );
    if extensions.is_empty() {
        out = out.child(status_dot(pal, "No extension is installed", Tone::Muted));
        return out;
    }
    for extension in extensions {
        out = out.child(divider(pal));
        out = out.child(key_value(
            pal,
            "Pack",
            &format!("{}@{}", extension.id, extension.version),
        ));
        out = out.child(key_value(pal, "Status", &extension.status));
        out = out.child(key_value(pal, "Tree", &extension.tree_sha256));
        if let Some(rejected) = extension.rejected.as_ref() {
            out = out.child(status_dot(pal, rejected, Tone::Danger));
        }
        let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
        let id = extension.id.clone();
        let version = extension.version.clone();
        let tree = extension.tree_sha256.clone();
        if extension.active {
            let id = id.clone();
            let version = version.clone();
            let tree = tree.clone();
            actions = actions.child(neutral_button(pal, "Withdraw").on_press(move |s: &mut Ui| {
                s.send(Command::ExtensionConsent {
                    id: id.clone(),
                    version: version.clone(),
                    tree_sha256: tree.clone(),
                    granted: false,
                })
            }));
        } else {
            if extension.needs_consent {
                let id = id.clone();
                let version = version.clone();
                let tree = tree.clone();
                actions = actions.child(button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::ExtensionConsent {
                        id: id.clone(),
                        version: version.clone(),
                        tree_sha256: tree.clone(),
                        granted: true,
                    })
                }));
            }
            actions = actions.child(neutral_button(pal, "Reload").on_press(move |s: &mut Ui| {
                s.send(Command::ExtensionReload {
                    id: id.clone(),
                    version: version.clone(),
                })
            }));
        }
        out = out.child(actions);
    }
    out
}

fn service_card(state: &Ui, pal: &Pal) -> El {
    let service = &state.snapshot.integrations.service;
    let mut out = titled_card(
        pal,
        "Local service",
        Some("The loopback overlay server and its capabilities"),
    );
    out = out.child(key_value(pal, "URL", &service.url));
    if service.re_pair_required {
        out = out.child(status_dot(
            pal,
            "The preferred port was busy; update the browser sources to the new URL",
            Tone::Warning,
        ));
        for url in &service.re_pair_urls {
            out = out.child(key_value(pal, "Browser source", url));
        }
    } else {
        out = out.child(status_dot(
            pal,
            "The server is on its stable port",
            Tone::Muted,
        ));
    }
    if let Some(code) = service.pairing_code.as_ref() {
        let label = match service.pairing_instance.as_ref() {
            Some(instance) => format!("{code} (instance {instance})"),
            None => format!("{code} (install)"),
        };
        out = out.child(key_value(pal, "Pairing code", &label));
    }
    let pair_instance = state
        .snapshot
        .integrations
        .obs
        .instance_id
        .clone()
        .or_else(|| {
            state
                .snapshot
                .instances
                .first()
                .map(|instance| instance.id.clone())
        });
    let rotate_instance = pair_instance.clone();
    let mut buttons = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    buttons = buttons.child(neutral_button(pal, "Issue pairing code").on_press(
        move |s: &mut Ui| {
            s.send(Command::OverlayPair {
                instance_id: pair_instance.clone(),
            })
        },
    ));
    if let Some(instance) = rotate_instance {
        buttons = buttons.child(neutral_button(pal, "Rotate instance key").on_press(
            move |s: &mut Ui| {
                s.send(Command::OverlayRotate {
                    instance_id: Some(instance.clone()),
                })
            },
        ));
    }
    buttons = buttons.child(
        neutral_button(pal, "Rotate install key").on_press(|s: &mut Ui| {
            s.send(Command::OverlayRotate { instance_id: None });
        }),
    );
    out = out.child(buttons);
    out
}

fn obs_card(state: &Ui, pal: &Pal) -> El {
    let obs = &state.snapshot.integrations.obs;
    let mut out = titled_card(pal, "OBS", None);
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text("Studio").font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if obs.online {
                    "online"
                } else if obs.waiting {
                    "opening OBS"
                } else {
                    "offline"
                },
                if obs.online {
                    Tone::Success
                } else if obs.waiting {
                    Tone::Warning
                } else {
                    Tone::Muted
                },
            )),
    );
    if !obs.online {
        out = out.child(super::obs::setup(state, pal));
    }
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(
                text("Manual connection")
                    .font(UI_SMALL)
                    .color(pal.text_faint),
            )
            .child(text("Address").font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(pal, state.input("obs.url"), "ws://127.0.0.1:4455")
                    .on_edit(|s: &mut Ui| s.input_mut("obs.url")),
            ),
    );
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(text("Password").font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("obs.password"),
                    "the password of the studio",
                )
                .secure()
                .on_edit(|s: &mut Ui| s.input_mut("obs.password")),
            ),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("Write mode").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(write_mode_chip(state, pal, "read_only"))
                    .child(write_mode_chip(state, pal, "confirm"))
                    .child(write_mode_chip(state, pal, "live")),
            ),
    );
    let scenes = if obs.scenes.is_empty() {
        "—".to_string()
    } else {
        obs.scenes.join(", ")
    };
    out = out.child(key_value(pal, "Scenes", &scenes));
    out = out.child(key_value(
        pal,
        "Current scene",
        obs.current_scene.as_deref().unwrap_or("—"),
    ));
    out = out.child(key_value(
        pal,
        "Streaming",
        if obs.streaming { "yes" } else { "no" },
    ));
    out = out.child(key_value(
        pal,
        "Recording",
        if obs.recording { "yes" } else { "no" },
    ));
    for pending in &obs.pending {
        let allow_id = pending.id.clone();
        let deny_id = pending.id.clone();
        out = out.child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(
                    col()
                        .grow(1.0)
                        .gap(2.0)
                        .child(
                            text(format!("{} {}", pending.operation, pending.target))
                                .font(UI)
                                .color(pal.text),
                        )
                        .child(
                            text(format!("{} -> {}", pending.before, pending.after))
                                .font(UI_SMALL)
                                .color(pal.text_muted),
                        ),
                )
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::ObsConfirm {
                        id: allow_id.clone(),
                        allow: true,
                    })
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::ObsConfirm {
                        id: deny_id.clone(),
                        allow: false,
                    })
                })),
        );
    }
    if obs.pending_reverts > 0 {
        out = out.child(status_dot(
            pal,
            &format!("{} writes wait for a revert", obs.pending_reverts),
            Tone::Warning,
        ));
    }
    if let Some(error) = obs.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .flex_wrap()
            .child(neutral_button(pal, "Connect").on_press(|s: &mut Ui| {
                let url = s.input_text("obs.url");
                let password = s.input_text("obs.password");
                let write_mode = s.snapshot.integrations.obs.write_mode.clone();
                s.input_mut("obs.password").text.clear();
                s.send(Command::ObsConnect {
                    url,
                    password: if password.is_empty() {
                        None
                    } else {
                        Some(password)
                    },
                    write_mode,
                })
            }))
            .child(neutral_button(pal, "Probe").on_press(|s: &mut Ui| s.send(Command::ObsRefresh)))
            .child(
                neutral_button(pal, "Reset OBS state")
                    .on_press(|s: &mut Ui| s.send(Command::ObsReset)),
            ),
    );
    out
}

fn write_mode_chip(state: &Ui, pal: &Pal, value: &str) -> El {
    let selected = state.snapshot.integrations.obs.write_mode == value;
    let label = match value {
        "read_only" => "Read only",
        "live" => "Live",
        _ => "Confirm",
    };
    let value = value.to_string();
    let chip = row()
        .h(24.0)
        .px(9.0)
        .items_center()
        .radius(6.0)
        .fill(if selected {
            pal.accent
        } else {
            pal.button_neutral
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_SMALL).color(if selected {
            pal.text_contrast
        } else {
            pal.text
        }));
    let key = match &state.snapshot.integrations.obs.instance_id {
        Some(id) => format!("{}.{}", crate::rune_ui::model::KEY_OBS_MODE, id),
        None => crate::rune_ui::model::KEY_OBS_MODE.to_string(),
    };
    chip.on_press(move |s: &mut Ui| {
        s.send(Command::SetSetting {
            key: key.clone(),
            value: value.clone(),
        })
    })
}

/// The card of one model: the managed gateway or a key of the user.
fn model_card(state: &Ui, pal: &Pal, title: &str, kind: &str) -> El {
    let model = if kind == "llm" {
        state.snapshot.integrations.llm.clone()
    } else {
        state.snapshot.integrations.tts.clone()
    };
    let kind_is_llm = kind == "llm";
    let (mode_key, vendor_key, budget_key, budget_field, key_field) = if kind_is_llm {
        (
            KEY_LLM_MODE,
            KEY_LLM_VENDOR,
            KEY_LLM_BUDGET,
            "budget.llm",
            "llm.key",
        )
    } else {
        (
            KEY_TTS_MODE,
            KEY_TTS_VENDOR,
            KEY_TTS_BUDGET,
            "budget.tts",
            "tts.key",
        )
    };
    let vendors: &[(&str, &str)] = if kind == "llm" {
        &[
            ("openai", "OpenAI"),
            ("anthropic", "Anthropic"),
            ("openrouter", "OpenRouter"),
        ]
    } else {
        &[
            ("elevenlabs", "ElevenLabs"),
            ("openai-speech", "OpenAI speech"),
        ]
    };
    let mut out = titled_card(
        pal,
        title,
        Some(if model.key_set {
            "A key is stored in the keychain"
        } else {
            "No key is stored"
        }),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("Source").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(mode_chip(pal, mode_key, &model.mode, "managed", "Managed"))
                    .child(mode_chip(pal, mode_key, &model.mode, "byok", "My key")),
            ),
    );
    let mut vendor_row = row().gap(4.0).flex_wrap();
    for (value, label) in vendors {
        vendor_row = vendor_row.child(vendor_chip(pal, vendor_key, &model.vendor, value, label));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("Vendor").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(vendor_row),
    );
    out = out.child(key_value(pal, "Account", &model.account));
    out = out.child(key_value(pal, "Budget", &format!("{:.2}", model.budget)));
    out = out.child(key_value(pal, "Spent", &format!("{:.2}", model.spent)));
    if model.budget > 0.0 {
        let ratio = (model.spent / model.budget).clamp(0.0, 1.0) as f32;
        out = out.child(
            row().w_full().h(6.0).radius(999.0).fill(pal.layer3).child(
                el().w_frac(ratio)
                    .h_full()
                    .radius(999.0)
                    .fill(if ratio >= 1.0 {
                        pal.danger_fg
                    } else {
                        pal.accent
                    }),
            ),
        );
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("Budget").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                crate::rune_ui::widgets::field(pal, state.input(budget_field), "0.00")
                    .w(120.0)
                    .on_edit(move |s: &mut Ui| s.input_mut(budget_field)),
            )
            .child(
                neutral_button(pal, "Save the budget").on_press(|s: &mut Ui| {
                    let value = s.input_text(budget_field);
                    s.send(Command::SetSetting {
                        key: budget_key.to_string(),
                        value,
                    })
                }),
            ),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text("API key").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                crate::rune_ui::widgets::field(pal, state.input(key_field), "paste the vendor key")
                    .secure()
                    .grow(1.0)
                    .min_w(140.0)
                    .max_w(240.0)
                    .on_edit(move |s: &mut Ui| s.input_mut(key_field)),
            )
            .child(
                neutral_button(pal, "Save the key").on_press(move |s: &mut Ui| {
                    let key = s.input_text(key_field);
                    let (vendor, account) = if kind_is_llm {
                        (
                            s.snapshot.integrations.llm.vendor.clone(),
                            s.snapshot.integrations.llm.account.clone(),
                        )
                    } else {
                        (
                            s.snapshot.integrations.tts.vendor.clone(),
                            s.snapshot.integrations.tts.account.clone(),
                        )
                    };
                    s.input_mut(key_field).text.clear();
                    s.send(Command::SetByokKey {
                        kind: if kind_is_llm { "llm" } else { "tts" }.to_string(),
                        vendor,
                        account,
                        key,
                    });
                }),
            ),
    );
    out
}

fn mode_chip(pal: &Pal, key: &str, current: &str, value: &str, label: &str) -> El {
    let selected = current.eq_ignore_ascii_case(value);
    let key = key.to_string();
    let value = value.to_string();
    let chip = row()
        .h(24.0)
        .px(9.0)
        .items_center()
        .radius(6.0)
        .fill(if selected {
            pal.accent
        } else {
            pal.button_neutral
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_SMALL).color(if selected {
            pal.text_contrast
        } else {
            pal.text
        }));
    chip.on_press(move |s: &mut Ui| {
        s.send(Command::SetSetting {
            key: key.clone(),
            value: value.clone(),
        })
    })
}

fn vendor_chip(pal: &Pal, key: &str, current: &str, value: &str, label: &str) -> El {
    let selected = current.eq_ignore_ascii_case(value);
    let key = key.to_string();
    let value = value.to_string();
    let chip = row()
        .h(24.0)
        .px(9.0)
        .items_center()
        .radius(6.0)
        .fill(if selected {
            pal.accent
        } else {
            pal.button_neutral
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_SMALL).color(if selected {
            pal.text_contrast
        } else {
            pal.text
        }));
    chip.on_press(move |s: &mut Ui| {
        s.send(Command::SetSetting {
            key: key.clone(),
            value: value.clone(),
        })
    })
}

fn usage_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Usage",
        Some("Settled units recorded in the local ledger"),
    );
    if state.snapshot.integrations.usage.is_empty() {
        out = out.child(status_dot(pal, "No usage yet", Tone::Muted));
        return out;
    }
    for row in &state.snapshot.integrations.usage {
        out = out.child(key_value(
            pal,
            &format!("{} / {}", row.vendor, row.account),
            &format!("{:.2}", row.units),
        ));
    }
    out
}

fn workspace_card(state: &Ui, pal: &Pal) -> El {
    let profile = &state.snapshot.profile;
    let mut out = titled_card(pal, "Workspace", None);
    out = out.child(key_value(pal, "Profile", &profile.root));
    out = out.child(key_value(pal, "Workspace", &profile.workspace));
    out = out.child(key_value(pal, "Server", &profile.url));
    out = out.child(key_value(pal, "Version", &profile.version));
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text("Mode").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(badge(
                pal,
                if profile.test_mode {
                    "test"
                } else if profile.live {
                    "live"
                } else {
                    "offline"
                },
                if profile.test_mode {
                    Tone::Warning
                } else {
                    Tone::Muted
                },
            )),
    );
    if profile.test_mode {
        out = out.child(status_dot(
            pal,
            "The test mode uses the file store and the fake vendors",
            Tone::Warning,
        ));
    }
    out
}
