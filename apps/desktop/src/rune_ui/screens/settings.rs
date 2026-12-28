//! The settings of the app and the state of the integrations.

mod navigation;
use navigation::Search;

use crate::integrations::tts::{self, Setup};
use crate::rune_ui::i18n::message;
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

use crate::rune_ui::app::connections;
use crate::rune_ui::i18n::{self, Language, tr};
use crate::rune_ui::model::{
    KEY_LLM_MODE, KEY_SERVER_MODE, KEY_SERVER_URL, KEY_TTS_MODE, KEY_TTS_VENDOR, TtsModelRow,
    TtsSort,
};
use crate::rune_ui::surface;
use crate::rune_ui::theme::{Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button_state, divider, field, key_value, neutral_button,
    neutral_button_state, status_dot,
};
use crate::rune_ui::{Command, Layout, Ui};

impl SettingsPage {
    pub const ALL: [Self; 11] = [
        SettingsPage::General,
        SettingsPage::Appearance,
        SettingsPage::Shortcuts,
        SettingsPage::Twitch,
        SettingsPage::Obs,
        SettingsPage::Models,
        SettingsPage::Tts,
        SettingsPage::Updates,
        SettingsPage::Extensions,
        SettingsPage::Service,
        SettingsPage::Workspace,
    ];

    pub fn anchor(self) -> String {
        format!("settings-{self:?}")
    }

    pub fn nav_key(self) -> String {
        format!("nav-{self:?}")
    }

    pub fn destination(self) -> Self {
        if self == Self::Models && crate::integrations::server::beta_url().is_some() {
            Self::Twitch
        } else {
            self
        }
    }

    fn section_label(self) -> &'static str {
        if self == Self::Twitch && Self::Models.destination() == self {
            tr("Twitch & AI service")
        } else {
            self.label()
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SettingsPage::General => tr("General"),
            SettingsPage::Appearance => tr("Appearance"),
            SettingsPage::Shortcuts => tr("Shortcuts"),
            SettingsPage::Twitch => "Twitch",
            SettingsPage::Obs => "OBS",
            SettingsPage::Models => tr("AI service"),
            SettingsPage::Tts => "TTS",
            SettingsPage::Updates => tr("Library & Updates"),
            SettingsPage::Extensions => tr("Extensions"),
            SettingsPage::Service => tr("Local service"),
            SettingsPage::Workspace => tr("Workspace"),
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
    Tts,
    Updates,
    Extensions,
    Service,
    Workspace,
}

/// The settings and the integrations.
pub fn view(state: &Ui, pal: &Pal, layout: Layout, feedback_in_settings: bool) -> El {
    let mut actions = row().gap(6.).child(connections(state, pal));
    if feedback_in_settings && crate::integrations::server::beta_url().is_some() {
        actions = actions.child(crate::rune_ui::feedback::icon(state, pal));
    }
    let header = surface::header(pal, layout, tr("Settings"), actions);
    let mut search = Search::new(state, pal);
    let narrow = layout.width < 840.;
    let mut sections = col()
        .key("settings-content")
        .min_w(0.)
        .min_h(0.)
        .grow(1.)
        .shrink()
        .px(6.)
        .scroll(rune::ScrollSpec::default())
        .on_layout_tx(|s: &mut Ui, [_, top, _, _], tx| {
            s.settings_top = top;
            tx.live_only();
        });
    for page in SettingsPage::ALL {
        if page.destination() != page {
            continue;
        }
        search.section(page);
        let mut group = col()
            .key(page.anchor())
            .w_full()
            .min_w(0.)
            .gap(18.)
            .on_layout_tx(move |s: &mut Ui, [_, y, _, h], tx| {
                let top = s.settings_top + 1.;
                if y <= top && y + h > top && s.settings_page != page {
                    s.settings_page = page;
                    tx.scroll_into_view(page.nav_key());
                } else {
                    tx.live_only();
                }
            });
        group = match page {
            SettingsPage::General => {
                let mut general = group.child(general_card(state, pal, &mut search));
                let server = &state.snapshot.integrations.server;
                if crate::integrations::server::beta_url().is_some()
                    && server.connected
                    && !server.account_id.is_empty()
                {
                    general = general
                        .child(diagnostics_card(state, pal).key(
                            search.target("Crash and error reports", "telemetry diagnostics"),
                        ));
                }
                general
            }
            SettingsPage::Appearance => group.child(appearance_card(state, pal, &mut search)),
            SettingsPage::Shortcuts => group.child(shortcuts_card(state, pal, &mut search)),
            SettingsPage::Twitch if crate::integrations::server::beta_url().is_some() => group
                .child(titled_card(pal, page.section_label(), None).child(
                    crate::rune_ui::beta::account(
                        state,
                        pal,
                        search.target("Refresh usage", "daily tokens"),
                        search.target("Sign out", "account"),
                    ),
                )),
            SettingsPage::Twitch => group.child(twitch_card(state, pal, &mut search)),
            SettingsPage::Obs => group.child(obs_card(state, pal, &mut search)),
            SettingsPage::Models => group
                .child(llm_card(state, pal, &mut search))
                .child(server_account_card(state, pal, &mut search)),
            SettingsPage::Tts => group.child(if state.tts_catalog_open {
                tts_catalog_card(state, pal)
            } else {
                tts_card(state, pal, &mut search)
            }),
            SettingsPage::Updates => group
                .child(library_sync_card(state, pal, &mut search))
                .child(
                    updates_card(state, pal)
                        .key(search.target("Updates", "check download restart version")),
                ),
            SettingsPage::Extensions => group.child(extensions_card(state, pal, &mut search)),
            SettingsPage::Service => group.child(service_card(state, pal, &mut search)),
            // Let the last heading reach the same reading position as every other destination.
            SettingsPage::Workspace => group.min_h_frac(1.).child(workspace_card(state, pal)),
        };
        if page != SettingsPage::Workspace {
            group = group.child(surface::rule(pal)).pb(18.);
        }
        sections = sections.child(group);
    }
    let nav = search.navigation(state, narrow, layout.height);
    let body = if narrow {
        col().gap(14.).child(nav).child(sections.w_full())
    } else {
        row()
            .gap(if layout.compact() { 20. } else { 34. })
            .child(nav.w(if layout.compact() { 184. } else { 218. }))
            .child(sections.h_full())
    };
    surface::page(layout)
        .pb(12.)
        .gap(18.)
        .child(header)
        .child(body.w_full().h_full().min_w(0.).min_h(0.).grow(1.).shrink())
}

fn titled_card(p: &Pal, title: &str, subtitle: Option<&str>) -> El {
    let mut block = col().w_full().min_w(0.).gap(11.).child(
        surface::txt(title, 17., 590., 23., -0.42, p.text)
            .role("heading")
            .level(2),
    );
    if let Some(detail) = subtitle {
        block = block.child(surface::small(detail, p.text_muted).w_full().wrap());
    }
    block
}

fn version_row(pal: &Pal, version: &str) -> El {
    let line = key_value(pal, tr("Version"), version);
    if !crate::rune_ui::changelog::available() {
        return line;
    }
    line.items_center()
        .child(crate::rune_ui::changelog::trigger(pal))
}

fn general_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let profile = &state.snapshot.profile;
    let mut out = titled_card(
        pal,
        tr("General"),
        Some(tr("The running app, profile and local service")),
    );
    let mut choices = row().gap(4.).flex_wrap();
    for language in Language::ALL {
        let selected = profile.language == language;
        let mut chip = choice_chip(pal, language.name(), selected);
        if selected {
            chip = chip.key(search.target("Language", "English Русский язык"));
        }
        choices = choices.child(chip.on_press(move |s: &mut Ui| {
            if s.snapshot.profile.language != language {
                s.send(Command::SetSetting {
                    key: i18n::KEY.into(),
                    value: language.code().into(),
                });
            }
        }));
    }
    out = out.child(
        row()
            .w_full()
            .gap(8.)
            .items_center()
            .flex_wrap()
            .child(text(tr("Language")).font(UI).color(pal.text))
            .child(el().grow(1.))
            .child(choices),
    );
    out = out.child(
        version_row(pal, &profile.version).key(search.target("Version", "what’s new changelog")),
    );
    out = out.child(key_value(pal, tr("Profile"), &profile.root));
    out = out.child(key_value(pal, tr("Server"), &profile.url));
    out = out.child(key_value(
        pal,
        tr("Mode"),
        if profile.test_mode {
            tr("test")
        } else if profile.live {
            tr("live")
        } else {
            tr("offline")
        },
    ));
    out
}

fn diagnostics_card(state: &Ui, pal: &Pal) -> El {
    let account = &state.snapshot.integrations.server.account_id;
    let selected = crate::telemetry::enabled(account);
    let mut choices = row().gap(4.);
    for (enabled, label) in [(false, tr("Off")), (true, tr("On"))] {
        let account = account.clone();
        choices = choices.child(choice_chip(pal, label, selected == enabled).on_press(
            move |s: &mut Ui| {
                if selected != enabled {
                    s.dispatch(
                        "telemetry",
                        Command::SetTelemetry {
                            account: account.clone(),
                            enabled,
                        },
                    );
                }
            },
        ));
    }
    titled_card(
        pal,
        tr("Crash and error reports"),
        Some(tr("Automatically share the app version, OS, recent screens and actions, and the type and cause of failures. Reports exclude private messages, file paths and screenshots.")),
    )
    .child(text(tr("Crash reports are sent the next time you sign in after restarting. Turning this off clears pending reports.")).font(UI_SMALL).color(pal.text_muted).w_full().wrap())
    .child(choices)
}

fn appearance_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let mut out = titled_card(pal, tr("Appearance"), None);
    out =
        out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(text(tr("Theme")).font(UI).color(pal.text))
                .child(el().grow(1.0))
                .child(
                    row()
                        .gap(4.0)
                        .flex_wrap()
                        .child(theme_chip(state, pal, "dark").key(
                            search.target("Theme", "dark light system тёмная светлая системная"),
                        ))
                        .child(theme_chip(state, pal, "light"))
                        .child(theme_chip(state, pal, "system")),
                ),
        );
    out
}

fn shortcuts_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let mut out = titled_card(
        pal,
        tr("Shortcuts"),
        Some(tr(
            "mod is Ctrl on Linux and Windows, Cmd on macOS; separate alternatives with commas",
        )),
    );
    for item in &state.snapshot.profile.shortcuts {
        let key = item.key.clone();
        let input_key = item.key.clone();
        let placeholder = if item.valid {
            item.default_value.clone()
        } else {
            message("invalid: {}", &[&item.value])
        };
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(text(tr(&item.label)).font(UI).color(pal.text).w(120.0))
                .child(
                    field(pal, state.input(&input_key), &placeholder)
                        .grow(1.0)
                        .min_w(120.0)
                        .max_w(180.0)
                        .key(search.target(&item.label, "keyboard shortcut"))
                        .label(tr(&item.label))
                        .on_edit(move |s: &mut Ui| s.input_mut(&input_key)),
                )
                .child(neutral_button(pal, tr("Save")).on_press(move |s: &mut Ui| {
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
    choice_chip(pal, tr(label), selected).on_press(move |s: &mut Ui| s.set_theme(&value))
}

fn choice_chip(pal: &Pal, label: &str, selected: bool) -> El {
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
    chip.checked(selected).clickable(pal, label)
}

fn twitch_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let twitch = &state.snapshot.integrations.twitch;
    let mut out = titled_card(pal, "Twitch", None);
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text(tr("Channel")).font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if twitch.connected {
                    tr("connected")
                } else {
                    tr("not connected")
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
            .child(text(tr("Identity")).font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("twitch.identity"),
                    &twitch.identity,
                )
                .key(search.target("Identity", "channel"))
                .label(tr("Identity"))
                .on_edit(|s: &mut Ui| s.input_mut("twitch.identity")),
            ),
    );
    let scopes = if twitch.scopes.is_empty() {
        "—".to_string()
    } else {
        twitch.scopes.join(", ")
    };
    out = out.child(key_value(pal, tr("Scopes"), &scopes));
    if let Some(code) = twitch.user_code.as_ref() {
        out = out.child(
            row()
                .w_full()
                .items_center()
                .gap(8.)
                .child(key_value(pal, tr("Device code"), code).grow(1.).min_w(0.))
                .child(crate::rune_ui::widgets::copy_code(
                    pal,
                    code,
                    state.code_copied_until.is_some(),
                )),
        );
    }
    if let Some(uri) = twitch.verification_uri.as_ref() {
        out = out.child(key_value(pal, tr("Confirm at"), uri));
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
            .child(
                neutral_button_state(pal, tr("Connect"), state.is_pending("twitch-connect"))
                    .key(search.target("Connect", ""))
                    .on_press(|s: &mut Ui| {
                        let mut identity = s.input_text("twitch.identity");
                        if identity.trim().is_empty() {
                            identity = s.snapshot.integrations.twitch.identity.clone();
                        } else {
                            identity = identity.trim().to_string();
                        }
                        s.dispatch("twitch-connect", Command::TwitchConnect { identity });
                    }),
            )
            .child(
                neutral_button_state(pal, tr("Device code"), state.is_pending("twitch-device"))
                    .key(search.target("Device code", ""))
                    .on_press(|s: &mut Ui| {
                        let mut identity = s.input_text("twitch.identity");
                        if identity.trim().is_empty() {
                            identity = s.snapshot.integrations.twitch.identity.clone();
                        } else {
                            identity = identity.trim().to_string();
                        }
                        s.dispatch("twitch-device", Command::TwitchDeviceCode { identity });
                    }),
            )
            .child(
                neutral_button_state(pal, tr("Check"), state.is_pending("twitch-poll"))
                    .key(search.target("Check", ""))
                    .on_press(|s: &mut Ui| {
                        s.dispatch("twitch-poll", Command::TwitchPoll);
                    }),
            )
            .child(
                neutral_button_state(pal, tr("Disconnect"), state.is_pending("twitch-disconnect"))
                    .key(search.target("Disconnect", ""))
                    .on_press(|s: &mut Ui| {
                        s.dispatch("twitch-disconnect", Command::TwitchDisconnect);
                    }),
            ),
    );
    out
}

fn llm_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let integrations = &state.snapshot.integrations;
    let llm = &integrations.llm;
    let server = &integrations.server;
    let managed = llm.mode.eq_ignore_ascii_case("managed");
    let mut out = titled_card(
        pal,
        tr("AI service"),
        Some(if managed {
            tr("MiniMax DeepSeek-Flash through the managed gateway. No local API key is needed.")
        } else {
            tr("MiniMax DeepSeek-Flash with a direct MiniMax API key")
        }),
    );
    out = out.child(key_value(pal, tr("Provider"), "MiniMax"));
    out = out.child(key_value(pal, tr("Model"), &llm.model));
    out =
        out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(text(tr("Mode")).font(UI).color(pal.text))
                .child(el().grow(1.0))
                .child(
                    row()
                        .gap(4.0)
                        .flex_wrap()
                        .child(
                            vendor_chip(pal, KEY_LLM_MODE, &llm.mode, "managed", tr("Managed"))
                                .test_id("llm-mode-managed")
                                .key(search.target(
                                    "Mode",
                                    "managed direct MiniMax key provider model API",
                                )),
                        )
                        .child(
                            vendor_chip(
                                pal,
                                KEY_LLM_MODE,
                                &llm.mode,
                                "byok",
                                tr("Direct MiniMax key"),
                            )
                            .test_id("llm-mode-byok"),
                        ),
                ),
        );
    if managed {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(status_dot(
                    pal,
                    if server.connected {
                        tr("Managed gateway ready")
                    } else {
                        tr("Sign in to your server account below to use the managed gateway")
                    },
                    if server.connected {
                        Tone::Success
                    } else {
                        Tone::Muted
                    },
                ))
                .child(el().grow(1.0)),
        );
        return out;
    }
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(
                text(tr("MiniMax API key"))
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            )
            .child(
                field(pal, state.input("llm.key"), tr("your MiniMax API key"))
                    .secure()
                    .test_id("secure-field")
                    .key(search.target("MiniMax API key", "save"))
                    .label(tr("MiniMax API key"))
                    .on_edit(|s: &mut Ui| s.input_mut("llm.key")),
            ),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(status_dot(
                pal,
                if llm.key_set {
                    tr("A MiniMax API key is stored in the keychain")
                } else {
                    tr("No MiniMax API key is stored yet")
                },
                if llm.key_set {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            ))
            .child(el().grow(1.0))
            .child(
                neutral_button_state(pal, tr("Save key"), state.is_pending("llm-key-save"))
                    .on_press(|s: &mut Ui| {
                        let key = s.input_text("llm.key");
                        let account = s.snapshot.integrations.llm.account.clone();
                        if s.dispatch(
                            "llm-key-save",
                            Command::SetByokKey {
                                kind: "llm".to_string(),
                                vendor: crate::integrations::DEFAULT_LLM_VENDOR.to_string(),
                                account,
                                key,
                            },
                        ) {
                            s.input_mut("llm.key").text.clear();
                        }
                    }),
            ),
    );
    out
}

fn server_account_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let server = &state.snapshot.integrations.server;
    let self_hosted = server.mode == crate::integrations::SERVER_MODE_SELF_HOSTED;
    let mut out = titled_card(
        pal,
        tr("Server account"),
        Some(tr(
            "Sign in for Managed AI, managed TTS and the curated library",
        )),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text(tr("Mode")).font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(
                        vendor_chip(
                            pal,
                            KEY_SERVER_MODE,
                            &server.mode,
                            crate::integrations::SERVER_MODE_MANAGED,
                            tr("Managed"),
                        )
                        .key(search.target("Server account", "mode managed self-hosted")),
                    )
                    .child(vendor_chip(
                        pal,
                        KEY_SERVER_MODE,
                        &server.mode,
                        crate::integrations::SERVER_MODE_SELF_HOSTED,
                        tr("Self-hosted"),
                    )),
            ),
    );
    if self_hosted {
        out = out.child(
            col()
                .w_full()
                .gap(4.0)
                .child(text(tr("Server URL")).font(UI_SMALL).color(pal.text_muted))
                .child(
                    crate::rune_ui::widgets::field(
                        pal,
                        state.input("server.url"),
                        "https://goofs.example or http://127.0.0.1:8787",
                    )
                    .key(search.target("Server URL", ""))
                    .label(tr("Server URL"))
                    .on_edit(|s: &mut Ui| s.input_mut("server.url")),
                ),
        );
    }
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text(tr("Account")).font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if server.connected {
                    tr("signed in")
                } else {
                    tr("signed out")
                },
                if server.connected {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            )),
    );
    if !server.connected {
        out = out.child(
            text(tr(
                "Sign in through your browser to connect. A new email creates the account.",
            ))
            .font(UI_SMALL)
            .color(pal.text_muted)
            .w_full()
            .min_w(0.0)
            .wrap(),
        );
    }
    if server.connected {
        if !server.email.is_empty() {
            out = out.child(key_value(pal, tr("Email"), &server.email));
        }
        let plan = match (server.plan.as_str(), server.subscription_status.as_str()) {
            ("", _) | (_, "") => "—".to_string(),
            (plan, status) => format!("{plan} · {}", tr(status)),
        };
        out = out.child(key_value(pal, tr("Plan"), &plan));
        if !server.account_id.is_empty() {
            out = out.child(key_value(pal, tr("Account id"), &server.account_id));
        }
    }
    if let Some(error) = server.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    if self_hosted {
        actions = actions.child(
            neutral_button_state(pal, tr("Save URL"), state.is_pending("server-url")).on_press(
                |s: &mut Ui| {
                    let url = s.input_text("server.url");
                    s.dispatch(
                        "server-url",
                        Command::SetSetting {
                            key: KEY_SERVER_URL.to_string(),
                            value: url,
                        },
                    );
                },
            ),
        );
    }
    actions = actions
        .child(
            neutral_button_state(pal, tr("Sign in"), state.is_pending("server-sign-in"))
                .key(search.target("Sign in", ""))
                .on_press(
                |s: &mut Ui| {
                    s.dispatch("server-sign-in", Command::ServerSignIn);
                },
            ),
        )
        .child(
            neutral_button_state(pal, tr("Refresh"), state.is_pending("server-refresh"))
                .key(search.target("Refresh", ""))
                .on_press(
                |s: &mut Ui| {
                    s.dispatch("server-refresh", Command::ServerRefresh);
                },
            ),
        )
        .child(
            neutral_button_state(pal, tr("Sign out"), state.is_pending("server-sign-out"))
                .key(search.target("Sign out", ""))
                .on_press(
                |s: &mut Ui| {
                    s.open_confirm(
                        tr("Sign out of the server account?"),
                        tr("The window stops using Managed AI, managed TTS and the curated library until you sign in again."),
                        tr("Confirm sign out"),
                        "server-sign-out",
                        Command::ServerSignOut,
                    );
                },
            ),
        );
    out = out.child(actions);
    out
}

fn library_sync_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let mut out = titled_card(
        pal,
        tr("Library sync"),
        Some(tr("Signed curated artifacts cached from the server")),
    );
    out = out.child(
        row().w_full().min_w(0.0).gap(8.0).flex_wrap().child(
            neutral_button_state(pal, tr("Sync library"), state.is_pending("library-sync"))
                .key(search.target("Library sync", "sync library"))
                .on_press(|s: &mut Ui| {
                    s.dispatch("library-sync", Command::LibrarySync);
                }),
        ),
    );
    if state.snapshot.curated.is_empty() {
        out = out.child(status_dot(
            pal,
            tr("No curated artifact is cached"),
            Tone::Muted,
        ));
        return out;
    }
    for item in &state.snapshot.curated {
        out = out.child(key_value(
            pal,
            &item.id,
            &message(
                "{} · {} · {} bytes",
                &[&item.version, &item.channel, &item.bytes],
            ),
        ));
    }
    out
}

fn updates_card(state: &Ui, pal: &Pal) -> El {
    use crate::updater::Status;
    let status = &state.snapshot.update;
    let detail = crate::rune_ui::app::update_detail(status);
    let mut out = titled_card(pal, tr("Updates"), Some(&detail))
        .child(version_row(pal, crate::build_info::VERSION));
    if let Some(action) = crate::rune_ui::app::update_button(state, pal)
        .or_else(|| crate::rune_ui::app::recovery_button(pal, status))
    {
        out = out.child(row().child(action));
    } else if status.can_check() {
        let label = if *status == Status::Retry {
            tr("Try again")
        } else {
            tr("Check updates")
        };
        out = out.child(
            row().child(neutral_button(pal, label).on_press(|_: &mut Ui| {
                crate::updater::check();
            })),
        );
    }
    out
}

fn extensions_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let extensions = &state.snapshot.extensions;
    let mut out = titled_card(
        pal,
        tr("Extensions"),
        Some(tr("Extension packs contribute only after consent")),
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
                .key(search.target("Install pack", "path"))
                .label(tr("Install pack"))
                .on_edit(|s: &mut Ui| s.input_mut("extensions.path")),
            )
            .child(
                neutral_button_state(
                    pal,
                    tr("Install pack"),
                    state.is_pending("extension-install"),
                )
                .on_press(|s: &mut Ui| {
                    let path = s.input_text("extensions.path");
                    if !path.trim().is_empty() {
                        s.dispatch("extension-install", Command::ExtensionInstall { path });
                    }
                }),
            ),
    );
    if extensions.is_empty() {
        out = out.child(status_dot(
            pal,
            tr("No extension is installed"),
            Tone::Muted,
        ));
        return out;
    }
    for extension in extensions {
        out = out.child(divider(pal));
        out = out.child(key_value(
            pal,
            tr("Pack"),
            &format!("{}@{}", extension.id, extension.version),
        ));
        out = out.child(key_value(pal, tr("Status"), tr(&extension.status)));
        out = out.child(key_value(pal, tr("Tree"), &extension.tree_sha256));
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
            let consent_key = format!("extension-consent:{id}:{version}:false");
            let warning = message(
                "{}@{title_version} stops contributing until you allow it again.",
                &[&id, &version],
            );
            actions = actions.child(
                neutral_button_state(pal, tr("Withdraw"), state.is_pending(&consent_key)).on_press(
                    move |s: &mut Ui| {
                        let action_key = format!("extension-consent:{id}:{version}:false");
                        s.open_confirm(
                            tr("Withdraw this extension?"),
                            warning.clone(),
                            tr("Confirm withdraw"),
                            action_key,
                            Command::ExtensionConsent {
                                id: id.clone(),
                                version: version.clone(),
                                tree_sha256: tree.clone(),
                                granted: false,
                            },
                        );
                    },
                ),
            );
        } else {
            if extension.needs_consent {
                let id = id.clone();
                let version = version.clone();
                let tree = tree.clone();
                let allow_key = format!("extension-consent:{id}:{version}:true");
                actions = actions.child(
                    button_state(pal, tr("Allow"), state.is_pending(&allow_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("extension-consent:{}:{}:true", id, version),
                                Command::ExtensionConsent {
                                    id: id.clone(),
                                    version: version.clone(),
                                    tree_sha256: tree.clone(),
                                    granted: true,
                                },
                            );
                        },
                    ),
                );
            }
            let reload_key = format!("extension-reload:{id}:{version}");
            actions = actions.child(
                neutral_button_state(pal, tr("Reload"), state.is_pending(&reload_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("extension-reload:{}:{}", id, version),
                            Command::ExtensionReload {
                                id: id.clone(),
                                version: version.clone(),
                            },
                        );
                    },
                ),
            );
        }
        out = out.child(actions);
    }
    out
}

fn service_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let service = &state.snapshot.integrations.service;
    let mut out = titled_card(
        pal,
        tr("Local service"),
        Some(tr("The loopback overlay server and its capabilities")),
    );
    out = out.child(key_value(pal, "URL", &service.url));
    if service.re_pair_required {
        out = out.child(status_dot(
            pal,
            tr("The preferred port was busy; update the browser sources to the new URL"),
            Tone::Warning,
        ));
        for url in &service.re_pair_urls {
            out = out.child(key_value(pal, tr("Browser source"), url));
        }
    } else {
        out = out.child(status_dot(
            pal,
            tr("The server is on its stable port"),
            Tone::Muted,
        ));
    }
    if let Some(code) = service.pairing_code.as_ref() {
        let label = match service.pairing_instance.as_ref() {
            Some(instance) => message("{code} (instance {instance})", &[&code, &instance]),
            None => message("{code} (install)", &[&code]),
        };
        out = out.child(key_value(pal, tr("Pairing code"), &label));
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
    let pair_key = format!(
        "pair:{}",
        pair_instance
            .clone()
            .unwrap_or_else(|| "install".to_string())
    );
    let mut buttons = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    buttons = buttons.child(
        neutral_button_state(pal, tr("Issue pairing code"), state.is_pending(&pair_key))
            .key(search.target("Issue pairing code", "overlay"))
            .on_press(move |s: &mut Ui| {
                let key = format!(
                    "pair:{}",
                    pair_instance
                        .clone()
                        .unwrap_or_else(|| "install".to_string())
                );
                s.dispatch(
                    key,
                    Command::OverlayPair {
                        instance_id: pair_instance.clone(),
                    },
                );
            }),
    );
    if let Some(instance) = rotate_instance {
        let rotate_key = format!("rotate-instance:{instance}");
        let pending = state.is_pending(&rotate_key);
        buttons = buttons.child(
            neutral_button_state(pal, tr("Rotate instance key"), pending)
                .key(search.target("Rotate instance key", ""))
                .on_press(
                move |s: &mut Ui| {
                    s.open_confirm(
                        tr("Rotate the instance key?"),
                        tr("The current overlay capability of the instance stops working; update its browser sources."),
                        tr("Confirm rotate key"),
                        format!("rotate-instance:{}", instance),
                        Command::OverlayRotate {
                            instance_id: Some(instance.clone()),
                        },
                    );
                },
            ),
        );
    }
    buttons = buttons.child(
        neutral_button_state(
            pal,
            tr("Rotate install key"),
            state.is_pending("rotate-install"),
        )
        .key(search.target("Rotate install key", ""))
        .on_press(|s: &mut Ui| {
            s.open_confirm(
                tr("Rotate the install key?"),
                tr("Every existing overlay pairing stops working; pair each instance again."),
                tr("Confirm rotate key"),
                "rotate-install",
                Command::OverlayRotate { instance_id: None },
            );
        }),
    );
    out = out.child(buttons);
    out
}

fn obs_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let obs = &state.snapshot.integrations.obs;
    let mut out = titled_card(pal, "OBS", None);
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text(tr("Studio")).font(UI_MED).color(pal.text))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if obs.online {
                    tr("online")
                } else if obs.waiting {
                    tr("opening OBS")
                } else {
                    tr("offline")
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
                text(tr("Manual connection"))
                    .font(UI_SMALL)
                    .color(pal.text_faint),
            )
            .child(text(tr("Address")).font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(pal, state.input("obs.url"), "ws://127.0.0.1:4455")
                    .key(search.target("Address", "websocket url manual connection"))
                    .label(tr("Address"))
                    .on_edit(|s: &mut Ui| s.input_mut("obs.url")),
            ),
    );
    out = out.child(
        col()
            .w_full()
            .gap(4.0)
            .child(text(tr("Password")).font(UI_SMALL).color(pal.text_muted))
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("obs.password"),
                    tr("the password of the studio"),
                )
                .secure()
                .test_id("secure-field")
                .key(search.target("Password", "websocket manual connection"))
                .label(tr("Password"))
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
            .child(text(tr("Write mode")).font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(
                        write_mode_chip(state, pal, "read_only")
                            .key(search.target("Write mode", "read only confirm live")),
                    )
                    .child(write_mode_chip(state, pal, "confirm"))
                    .child(write_mode_chip(state, pal, "live")),
            ),
    );
    let scenes = if obs.scenes.is_empty() {
        "—".to_string()
    } else {
        obs.scenes.join(", ")
    };
    out = out.child(key_value(pal, tr("Scenes"), &scenes));
    out = out.child(key_value(
        pal,
        tr("Current scene"),
        obs.current_scene.as_deref().unwrap_or("—"),
    ));
    out = out.child(key_value(
        pal,
        tr("Streaming"),
        if obs.streaming { "yes" } else { "no" },
    ));
    out = out.child(key_value(
        pal,
        tr("Recording"),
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
                .child(
                    neutral_button(pal, tr("Allow")).on_press(move |s: &mut Ui| {
                        s.send(Command::ObsConfirm {
                            id: allow_id.clone(),
                            allow: true,
                        })
                    }),
                )
                .child(neutral_button(pal, tr("Deny")).on_press(move |s: &mut Ui| {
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
            &message("{} writes wait for a revert", &[&obs.pending_reverts]),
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
            .child(
                neutral_button_state(pal, tr("Connect"), state.is_pending("obs-connect"))
                    .key(search.target("Connect", ""))
                    .on_press(|s: &mut Ui| {
                        let url = s.input_text("obs.url");
                        let password = s.input_text("obs.password");
                        let write_mode = s.snapshot.integrations.obs.write_mode.clone();
                        if !s.begin_action("obs-connect") {
                            return;
                        }
                        s.input_mut("obs.password").text.clear();
                        s.send(Command::ObsConnect {
                            url,
                            password: if password.is_empty() {
                                None
                            } else {
                                Some(password)
                            },
                            write_mode,
                        });
                    }),
            )
            .child(
                neutral_button_state(pal, tr("Probe"), state.is_pending("obs-probe"))
                    .key(search.target("Probe", ""))
                    .on_press(|s: &mut Ui| {
                        s.dispatch("obs-probe", Command::ObsRefresh);
                    }),
            )
            .child(
                neutral_button_state(pal, tr("Reset OBS state"), state.is_pending("obs-reset"))
                    .key(search.target("Reset OBS state", ""))
                    .on_press(|s: &mut Ui| {
                        s.dispatch("obs-reset", Command::ObsReset);
                    }),
            ),
    );
    out
}

fn write_mode_chip(state: &Ui, pal: &Pal, value: &str) -> El {
    let selected = state.snapshot.integrations.obs.write_mode == value;
    let label = match value {
        "read_only" => tr("Read only"),
        "live" => tr("Live"),
        _ => tr("Confirm"),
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
    chip.checked(selected)
        .clickable(pal, label)
        .on_press(move |s: &mut Ui| {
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
    chip.checked(selected)
        .clickable(pal, label)
        .on_press(move |s: &mut Ui| {
            s.send(Command::SetSetting {
                key: key.clone(),
                value: value.clone(),
            })
        })
}

fn tts_card(state: &Ui, pal: &Pal, search: &mut Search) -> El {
    let integrations = &state.snapshot.integrations;
    let tts = &integrations.tts;
    let local = &integrations.tts_local;
    let mode = tts.mode.as_str();
    let setup = integrations.tts_setup;
    let mut out = titled_card(
        pal,
        tr("Text to speech"),
        Some(tr("The voice engine goofs use when they speak")),
    );
    let status = match setup {
        Setup::ChooseEngine => tr("Choose a voice engine").to_string(),
        Setup::InstallVoice => tr("Local · no model installed").to_string(),
        _ if mode == "local" => message(
            "Local · {name}",
            &[&local.active_name.as_deref().unwrap_or_default()],
        ),
        _ if mode == "byok" => message("API key · {}", &[&tts.vendor]),
        _ => tr("Managed gateway").to_string(),
    };
    let tone = match setup {
        Setup::Ready => Tone::Success,
        Setup::SignIn => Tone::Muted,
        _ => Tone::Warning,
    };
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .child(
                col()
                    .gap(2.0)
                    .min_w(0.0)
                    .shrink()
                    .child(text(tr("Current engine")).font(UI_MED).color(pal.text))
                    .child(
                        text(tr(
                            "Goofs ask the host to speak and the host uses this engine.",
                        ))
                        .w_full()
                        .wrap()
                        .font(UI_SMALL)
                        .color(pal.text_muted),
                    ),
            )
            .child(el().grow(1.0))
            .child(status_dot(pal, &status, tone)),
    );
    let mut modes = row().gap(4.0).flex_wrap().child(
        vendor_chip(pal, KEY_TTS_MODE, mode, "local", tr("Local"))
            .key(search.target("Mode", "engine local managed api key voice speech")),
    );
    if tts::managed_supported() {
        modes = modes.child(vendor_chip(
            pal,
            KEY_TTS_MODE,
            mode,
            "managed",
            tr("Managed"),
        ));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(text(tr("Mode")).font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(modes.child(vendor_chip(pal, KEY_TTS_MODE, mode, "byok", tr("API key")))),
    );
    if mode == "local" {
        if let Some(active_id) = local.active_model.as_deref()
            && let Some(model) = local.catalog.iter().find(|model| model.id == active_id)
        {
            out = out.child(key_value(pal, tr("Active model"), &model.name));
            out = out.child(key_value(pal, tr("License"), &model.license));
            out = out.child(key_value(pal, tr("Download"), &format_tts_download(model)));
            out = out.child(key_value(
                pal,
                tr("Speed"),
                &message(
                    "~{:.1}x real time",
                    &[&format!("{:.1}", 1.0 / model.rtf.max(0.01))],
                ),
            ));
            out = out.child(key_value(
                pal,
                tr("Memory"),
                &message("~{} MB RAM", &[&model.ram_mb]),
            ));
        } else {
            out = out.child(status_dot(
                pal,
                tr("No local voice is installed yet. Install one from the catalog."),
                Tone::Warning,
            ));
        }
    } else if mode == "byok" {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(text(tr("Vendor")).font(UI).color(pal.text))
                .child(el().grow(1.0))
                .child(
                    row()
                        .gap(4.0)
                        .flex_wrap()
                        .child(
                            vendor_chip(
                                pal,
                                KEY_TTS_VENDOR,
                                &tts.vendor,
                                "elevenlabs",
                                "ElevenLabs",
                            )
                            .key(search.target("Vendor", "speech provider")),
                        )
                        .child(vendor_chip(
                            pal,
                            KEY_TTS_VENDOR,
                            &tts.vendor,
                            "openai-speech",
                            tr("OpenAI speech"),
                        )),
                ),
        );
        out = out.child(
            col()
                .w_full()
                .gap(4.0)
                .child(text(tr("API key")).font(UI_SMALL).color(pal.text_muted))
                .child(
                    field(
                        pal,
                        state.input("tts.key"),
                        tr("the API key of the speech vendor"),
                    )
                    .secure()
                    .test_id("secure-field")
                    .key(search.target("API key", "speech save"))
                    .label(tr("API key"))
                    .on_edit(|s: &mut Ui| s.input_mut("tts.key")),
                ),
        );
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(status_dot(
                    pal,
                    if tts.key_set {
                        tr("A key is stored in the keychain")
                    } else {
                        tr("No key is stored yet")
                    },
                    if tts.key_set {
                        Tone::Success
                    } else {
                        Tone::Muted
                    },
                ))
                .child(el().grow(1.0))
                .child(
                    neutral_button_state(pal, tr("Save key"), state.is_pending("tts-key-save"))
                        .on_press(|s: &mut Ui| {
                            let key = s.input_text("tts.key");
                            let vendor = s.snapshot.integrations.tts.vendor.clone();
                            let account = s.snapshot.integrations.tts.account.clone();
                            if s.dispatch(
                                "tts-key-save",
                                Command::SetByokKey {
                                    kind: "tts".to_string(),
                                    vendor,
                                    account,
                                    key,
                                },
                            ) {
                                s.input_mut("tts.key").text.clear();
                            }
                        }),
                ),
        );
    } else if setup == Setup::ChooseEngine {
        out = out.child(
            text(tr("Managed speech isn’t included in the beta. Install a local voice or use your own API key."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    } else if setup == Setup::SignIn {
        out = out.child(
            text(tr("Sign in under AI service to use the managed gateway."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
        out = out.child(row().w_full().min_w(0.0).gap(8.0).flex_wrap().child(
            neutral_button(pal, tr("Open AI service")).on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                s.goto_settings(SettingsPage::Models, tx)
            }),
        ));
    }
    out = out.child(divider(pal));
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                col()
                    .gap(2.0)
                    .min_w(0.0)
                    .grow(1.0)
                    .child(
                        text(tr("Open-source voices"))
                            .font(UI_MED)
                            .color(pal.text),
                    )
                    .child(
                        text(
                            tr("Download a local model to speak offline. Models are ordered by resources, speed and download size."),
                        )
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .wrap(),
                    ),
            )
            .child(
                neutral_button(pal, tr("Install new TTS"))
                    .key(search.target("Install new TTS", "download local voices model catalog голос"))
                    .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                        s.open_tts_catalog();
                        tx.scroll_key_to(SettingsPage::Tts.anchor(), 0.);
                    }),
            ),
    );
    out
}

fn tts_catalog_card(state: &Ui, pal: &Pal) -> El {
    let models = state.sorted_tts_catalog();
    let local = &state.snapshot.integrations.tts_local;
    let installed = models.iter().filter(|model| model.installed).count();
    let mut out = titled_card(
        pal,
        tr("Available TTS"),
        Some(tr(
            "Open-source speech models for local speech, sorted by resource use, speed or download size",
        )),
    );
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(neutral_button(pal, tr("Back to TTS")).on_press(
                |s: &mut Ui, tx: &mut rune::Tx| {
                    s.close_tts_catalog();
                    tx.scroll_key_to(SettingsPage::Tts.anchor(), 0.);
                },
            ))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                &message(
                    "{installed} installed{}",
                    &[
                        &installed,
                        &if local.engine_ready {
                            tr(" · Piper engine ready")
                        } else {
                            ""
                        },
                    ],
                ),
                if installed > 0 {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            )),
    );
    let mut sort_row = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(text(tr("Sort")).font(UI).color(pal.text))
        .child(el().grow(1.0));
    for sort in [TtsSort::Resources, TtsSort::Speed, TtsSort::Size] {
        sort_row = sort_row.child(tts_sort_chip(state, pal, sort));
    }
    out = out.child(sort_row);
    for model in &models {
        out = out.child(tts_model_row(state, pal, model));
    }
    out
}

fn tts_sort_chip(state: &Ui, pal: &Pal, sort: TtsSort) -> El {
    let selected = state.tts_sort == sort;
    let label = tr(sort.label());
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
    chip.checked(selected)
        .clickable(pal, label)
        .on_press(move |s: &mut Ui| s.tts_sort = sort)
}

fn tts_metric(pal: &Pal, label: &str, value: &str) -> El {
    col()
        .gap(1.0)
        .min_w(0.0)
        .max_w(260.0)
        .child(text(label).font(UI_SMALL).color(pal.text_muted))
        .child(text(value).font(UI).color(pal.text).wrap())
}

fn format_tts_download(model: &TtsModelRow) -> String {
    if model.engine_mb > 0 {
        message(
            "{} MB ({} MB voice + {} MB engine)",
            &[&model.size_mb, &model.model_mb, &model.engine_mb],
        )
    } else {
        message("{} MB", &[&model.size_mb])
    }
}

fn tts_model_row(state: &Ui, pal: &Pal, model: &TtsModelRow) -> El {
    let mut row_out = col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer2)
        .border(1.0, pal.border_muted);
    let mut title = row()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(text(model.name.clone()).font(UI_MED).color(pal.text));
    title = title
        .child(badge(pal, &model.license, Tone::Muted))
        .child(badge(
            pal,
            if model.in_app {
                tr("Download in app")
            } else {
                tr("Download link")
            },
            if model.in_app {
                Tone::Info
            } else {
                Tone::Muted
            },
        ));
    if model.installed {
        title = title.child(badge(
            pal,
            if model.active {
                tr("Active")
            } else {
                tr("Installed")
            },
            if model.active {
                Tone::Success
            } else {
                Tone::Info
            },
        ));
    }
    row_out = row_out.child(title);
    row_out = row_out.child(
        text(tr(&model.description))
            .font(UI_SMALL)
            .color(pal.text_muted)
            .w_full()
            .min_w(0.0)
            .wrap(),
    );
    row_out = row_out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(14.0)
            .flex_wrap()
            .child(tts_metric(
                pal,
                tr("Resources"),
                &message("~{} MB RAM", &[&model.ram_mb]),
            ))
            .child(tts_metric(
                pal,
                tr("Speed"),
                &message(
                    "~{:.1}x real time",
                    &[&format!("{:.1}", 1.0 / model.rtf.max(0.01))],
                ),
            ))
            .child(tts_metric(pal, tr("Download"), &format_tts_download(model)))
            .child(tts_metric(pal, tr("Voices"), tr(&model.voices)))
            .child(tts_metric(pal, tr("Languages"), tr(&model.languages)))
            .child(tts_metric(
                pal,
                tr("Platforms"),
                &model.platforms.join(", "),
            )),
    );
    row_out = row_out.child(
        text(model.notes.clone())
            .font(UI_SMALL)
            .color(pal.text_faint)
            .w_full()
            .min_w(0.0)
            .wrap(),
    );
    if !model.in_app {
        row_out = row_out.child(
            text(model.download_url.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .truncate(),
        );
    }
    if model.downloading {
        let percent = model.download_percent.clamp(0.0, 100.0);
        row_out = row_out.child(
            text(format!(
                "{} · {:.0}% · {:.1} / {:.1} MB",
                tr(&model.download_phase),
                percent,
                model.download_downloaded_bytes as f64 / 1_048_576.0,
                model.download_total_bytes as f64 / 1_048_576.0
            ))
            .font(UI_SMALL)
            .color(pal.text_muted)
            .w_full()
            .min_w(0.0),
        );
        row_out = row_out.child(
            row()
                .key(format!("tts-progress:{}", model.id))
                .w_full()
                .min_w(0.0)
                .h(6.0)
                .radius(3.0)
                .fill(pal.layer3)
                .child(
                    el().h(6.0)
                        .radius(3.0)
                        .fill(pal.accent)
                        .w_frac((percent / 100.0).clamp(0.0, 1.0)),
                ),
        );
    }
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap();
    let id = model.id.clone();
    let name = model.name.clone();
    if model.in_app {
        if model.installed {
            if model.active {
                actions = actions.child(status_dot(pal, tr("In use by goofs"), Tone::Success));
            } else {
                let key = format!("tts-use:{id}");
                let pending = state.is_pending(&key);
                actions = actions.child(
                    neutral_button_state(pal, tr("Use"), pending)
                        .label(message("Use {name}", &[&name]))
                        .on_press(move |s: &mut Ui| {
                            s.dispatch(
                                format!("tts-use:{id}"),
                                Command::TtsUse {
                                    model_id: id.clone(),
                                },
                            );
                        }),
                );
            }
        } else {
            let key = format!("tts-install:{id}");
            let downloading = model.downloading;
            let pending = state.is_pending(&key) || downloading;
            let label = if downloading {
                tr("Downloading")
            } else {
                tr("Download")
            };
            actions = actions.child(
                neutral_button_state(pal, label, pending)
                    .label(message("Download {name}", &[&name]))
                    .on_press(move |s: &mut Ui| {
                        if downloading {
                            return;
                        }
                        s.dispatch(
                            format!("tts-install:{id}"),
                            Command::TtsInstall {
                                model_id: id.clone(),
                            },
                        );
                    }),
            );
        }
    } else {
        let key = format!("tts-link:{id}");
        actions = actions.child(
            neutral_button_state(pal, tr("Open download page"), state.is_pending(&key))
                .label(message("Open download page {name}", &[&name]))
                .on_press(move |s: &mut Ui| {
                    s.dispatch(
                        format!("tts-link:{id}"),
                        Command::TtsOpenLink {
                            model_id: id.clone(),
                        },
                    );
                }),
        );
    }
    row_out = row_out.child(actions);
    row_out
}

fn workspace_card(state: &Ui, pal: &Pal) -> El {
    let profile = &state.snapshot.profile;
    let mut out = titled_card(pal, tr("Workspace"), None);
    out = out.child(key_value(pal, tr("Profile"), &profile.root));
    out = out.child(key_value(pal, tr("Workspace"), &profile.workspace));
    out = out.child(key_value(pal, tr("Server"), &profile.url));
    out = out.child(key_value(pal, tr("Version"), &profile.version));
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text(tr("Mode")).font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(badge(
                pal,
                if profile.test_mode {
                    tr("test")
                } else if profile.live {
                    tr("live")
                } else {
                    tr("offline")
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
            tr("The test mode uses the file store and the fake vendors"),
            Tone::Warning,
        ));
    }
    out
}
