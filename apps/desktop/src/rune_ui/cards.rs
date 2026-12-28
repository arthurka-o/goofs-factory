//! Shared Home and Library rows for installed goofs.

use rune::{El, Icon, Pixels, col, el, row};
use std::sync::LazyLock;

use super::Ui;
use super::i18n::{message, tr};
use super::model::{GoofRow, InstanceRow};
use super::surface::{Glyph, glyph, txt};
use super::theme::{Pal, Tone};
use super::widgets::{Clickable, status_dot};

static TOMATO: LazyLock<Pixels> = LazyLock::new(|| {
    let image = rune::image::png_rgba8(include_bytes!(
        "../../../../goofs/tomato-throw/assets/red.png"
    ))
    .expect("bundled tomato");
    let (w, h) = image.dimensions();
    Pixels::from_rgba(w, h, image.into_raw())
});

static METER: Icon = Icon {
    name: "gf-meter",
    view: 64.,
    body: r##"<g transform="rotate(-7 32 32)" stroke="#101720" stroke-width="2.7" stroke-linejoin="round" stroke-linecap="round">
    <path d="M5 38A27 27 0 0 1 59 38v8q0 7-6 7H11q-6 0-6-7z" fill="#63d2b5"/>
    <path d="M10 37a22 22 0 0 1 44 0" fill="#1e403d"/><path d="M14 30a20 20 0 0 1 15-12" fill="none" stroke="#fded89" stroke-width="5"/><path d="M35 18q11 1 15 13" fill="none" stroke="#ff8d65" stroke-width="5"/>
    <path d="M29 36 45 21 35 40Z" fill="#fff"/><circle cx="32" cy="38" r="6" fill="#ebf3ee"/><path d="M16 45h4m24 0h4"/>
   </g>"##,
};

static BATTLE: Icon = Icon {
    name: "gf-rps",
    view: 64.,
    body: r##"<g stroke="#191527" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
    <path fill="#ad9af3" d="m4 31 8-12 15-3 10 12-5 13-16 5L4 39Z"/><path d="m10 30 7-6 9-1" stroke="#eee2ff" fill="none"/>
    <path fill="#ffdf91" d="m27 6 22 3 8 11-2 23-26-5z"/><path fill="#f3a965" d="m49 9-2 11h10"/><path d="m34 19 7 1m-6 5 15 2m-14 3 11 2" stroke="#885c3a" stroke-width="2"/>
    <g transform="rotate(18 36 43)"><path d="M28 46 43 19 42 39 35 51ZM38 45 24 22l1 14 8 13" fill="#e1dfed"/>
    <circle cx="33" cy="40" r="1" fill="#151629"/><circle cx="26" cy="51" r="7" fill="#ff987e"/><circle cx="41" cy="51" r="7" fill="#ff987e"/><circle cx="26" cy="51" r="2" fill="#241d27"/><circle cx="41" cy="51" r="2" fill="#241d27"/></g>
   </g>"##,
};

pub fn emblem(p: &Pal, goof: Option<&GoofRow>, size: f32) -> El {
    let bundled = goof.filter(|g| g.bundled_content).map(|g| g.id.as_str());
    match bundled {
        Some("tomato-throw") => el()
            .size(size, size)
            .pixels_fit(&TOMATO, rune::SurfaceFit::Fit),
        Some("chat-chaos-meter") => rune::icon(&METER, size),
        Some("rps-battle-royale") => rune::icon(&BATTLE, size),
        _ => {
            let icon = match goof {
                None => Glyph::Import,
                Some(g) if g.example.is_some() => Glyph::Chat,
                Some(g) if g.visual == Some(true) => Glyph::Layers,
                _ => Glyph::Work,
            };
            el().size(size, size)
                .radius(11.)
                .fill(p.layer2)
                .center()
                .child(glyph(icon, size * 0.48, p.text_accent))
        }
    }
    .a11y_hidden()
}

pub fn description(goof: &GoofRow) -> &str {
    if goof.bundled_content {
        match goof.id.as_str() {
            "tomato-throw" => return tr("Let chat splatter your screen with tomatoes."),
            "chat-chaos-meter" => return tr("Chat turns a shared chaos meter up or down."),
            "rps-battle-royale" => {
                return tr("Viewers join rock, paper or scissors and watch the teams battle.");
            }
            _ => {}
        }
    }
    if goof.description.trim().is_empty() {
        tr("No description yet")
    } else {
        goof.display_description()
    }
}

pub fn instance<'a>(state: &'a Ui, goof: &GoofRow) -> Option<&'a InstanceRow> {
    state.snapshot.preferred_instance(&goof.id)
}

pub fn library_instance<'a>(state: &'a Ui, goof: &GoofRow) -> Option<&'a InstanceRow> {
    let query = state.input("library.search").text.trim();
    if !query.is_empty()
        && let Some(run) = matching_run(state, goof, &query.to_lowercase())
    {
        return Some(run);
    }
    instance(state, goof)
}

pub fn copy(p: &Pal, name: &str, description: &str, narrow: bool) -> El {
    let title = if narrow { 15. } else { 16. };
    let body = if narrow { 13. } else { 13.5 };
    col()
        .min_w(0.)
        .grow(1.)
        .shrink()
        .gap(3.)
        .child(
            txt(name, title, 590., title * 1.45, -title * 0.025, p.text)
                .min_w(0.)
                .wrap(),
        )
        .child(
            txt(description, body, 445., body * 1.55, -0.162, p.text_muted)
                .min_w(0.)
                .wrap(),
        )
}

pub fn goof_row(
    state: &Ui,
    p: &Pal,
    goof: &GoofRow,
    section: &str,
    index: usize,
    width: f32,
) -> El {
    let home = section != "library";
    let narrow = width <= 650.;
    let stacked = narrow && (!home || width < 470.);
    let size = if narrow {
        if home { 43. } else { 45. }
    } else {
        53.
    };
    let gap = if home {
        if narrow { 10. } else { 18. }
    } else if narrow {
        14.
    } else if width <= 820. {
        15.
    } else {
        21.
    };
    let selected = if home {
        instance(state, goof)
    } else {
        library_instance(state, goof)
    };
    let retry = selected.is_some_and(|i| i.retry_on_restart);
    let target = selected
        .filter(|i| i.status == "running" || retry)
        .map(|i| i.id.clone());
    let live = target.is_some() && !retry;
    let status = if retry {
        Some(status_dot(p, tr("Stop not saved"), Tone::Warning))
    } else if live {
        Some(status_dot(p, tr("Running"), Tone::Success))
    } else if goof.generated_error.is_some() || goof.consent_error.is_some() {
        Some(status_dot(p, tr("Error"), Tone::Danger))
    } else if goof.stale {
        Some(status_dot(p, tr("Needs rebuild"), Tone::Warning))
    } else {
        None
    };
    let action = if retry {
        tr("Review")
    } else if live {
        tr("Live controls")
    } else if section == "feed" {
        tr("Try it")
    } else if goof.needs_setup {
        tr("Set up")
    } else {
        tr("Rehearse")
    };
    let link = row()
        .min_h(28.)
        .gap(if narrow { 4. } else { 7. })
        .items_center()
        .child(txt(
            action,
            if narrow { 13. } else { 13.5 },
            540.,
            18.,
            -0.16,
            p.text_accent,
        ))
        .child(if home {
            glyph(Glyph::Arrow, 17., p.text_accent)
        } else {
            glyph(Glyph::Right, 14., p.text_accent)
        });
    let text = if home && target.is_none() && goof.bundled_content && goof.id == "tomato-throw" {
        tomato_hint(state, goof)
    } else {
        description(goof).to_owned()
    };
    let mut line = row()
        .min_w(0.)
        .grow(1.)
        .shrink()
        .gap(gap)
        .radius(10.)
        .child(emblem(p, Some(goof), size));
    let body = copy(p, &goof.name, &text, narrow);
    line = if stacked {
        line.items_start().child(
            body.child(
                row()
                    .w_full()
                    .min_w(0.)
                    .items_center()
                    .gap(8.)
                    .flex_wrap()
                    .children(status)
                    .child(link),
            ),
        )
    } else {
        line.items_center().child(body).children(status).child(link)
    };
    let id = goof.id.clone();
    line.key(format!("goof-card-{section}-{index}-{id}"))
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, message("Open {}", &[&goof.name]))
        .description(format!("{action}. {text}"))
        .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            match &target {
                Some(instance) => s.open_instance(instance, &id),
                None => s.open_goof(&id),
            }
        })
}

fn matches_triggers(
    controls: Option<&serde_json::Value>,
    example: Option<&(String, String)>,
    query: &str,
) -> bool {
    let contains = |text: &str| text.to_lowercase().contains(query);
    if let Some(found) =
        controls.and_then(|values| crate::instances::setup::triggers::matches_saved(values, query))
    {
        return found;
    }
    example.is_some_and(|(rule, sample)| contains(rule) || contains(sample))
}

fn matching_run<'a>(state: &'a Ui, goof: &GoofRow, query: &str) -> Option<&'a InstanceRow> {
    state.snapshot.instances.iter().find(|i| {
        i.goof_id == goof.id
            && i.status == "running"
            && i.access.as_ref().is_some_and(|run| {
                run.triggers.terms.iter().any(|term| term.contains(query))
                    || (!run.triggers.complete
                        && matches_triggers(Some(&i.controls), run.example.as_ref(), query))
            })
    })
}

pub fn matches_trigger(state: &Ui, goof: &GoofRow, query: &str) -> bool {
    if instance(state, goof).is_some_and(|i| i.status == "running") {
        matching_run(state, goof, query).is_some()
    } else {
        matches_triggers(trigger_values(state, goof), goof.example.as_ref(), query)
    }
}

fn trigger_values<'a>(state: &'a Ui, goof: &'a GoofRow) -> Option<&'a serde_json::Value> {
    instance(state, goof)
        .filter(|i| i.status == "running")
        .map(|i| &i.controls)
        .or_else(|| {
            state
                .snapshot
                .setup
                .as_ref()
                .filter(|s| s.goof == goof.id && s.tree == goof.tree_sha256)
                .map(|s| s.controls(false).1)
        })
        .or(goof.saved_triggers.as_deref())
}

fn tomato_hint(state: &Ui, goof: &GoofRow) -> String {
    let command = if let Some(saved) = trigger_values(state, goof) {
        if saved["chat_enabled"] == true && saved["chat_audience"] == "Everyone" {
            saved["chat_command"].as_str()
        } else {
            None
        }
    } else if goof.needs_setup {
        goof.example.as_ref().map(|(_, sample)| sample.as_str())
    } else {
        None
    };
    command.map_or_else(
        || tr("Try a throw with the manual controls.").to_owned(),
        |cmd| message("Type {command} to splat the screen.", &[&cmd]),
    )
}

/// A readable title from an identifier such as a curated id.
pub fn pretty_id(id: &str) -> String {
    id.split(['-', '_'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}
