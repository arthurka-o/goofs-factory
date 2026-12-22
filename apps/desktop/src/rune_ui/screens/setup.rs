use crate::rune_ui::{
    Command, Ui,
    model::GoofRow,
    theme::{Pal, UI_MED},
    widgets::{button, neutral_button, neutral_button_state, prose, titled_card},
};
use rune::{El, row, text};

pub(super) fn card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let name = goof.id.clone();
    let Some(setup) = state
        .snapshot
        .setup
        .as_ref()
        .filter(|s| s.goof == name && s.tree == goof.tree_sha256)
    else {
        let pending = state.is_pending("load-setup");
        return row().child(
            neutral_button_state(
                pal,
                if pending {
                    "Checking settings…"
                } else {
                    "Check settings"
                },
                pending,
            )
            .on_press(move |s: &mut Ui| {
                s.dispatch("load-setup", Command::LoadSetup(name.clone()));
            }),
        );
    };
    if setup.fields.is_empty() {
        return prose(pal, "No setup choices for this goof.");
    }
    let mut body = titled_card(
        pal,
        "Settings",
        Some("Saved for new rehearsals and fresh starts. Resume keeps the previous controls."),
    );
    for field in &setup.fields {
        let title = match field.group.as_str() {
            "audio" => "Audio clip",
            "image" => "Image",
            "voice" => "Voice",
            _ => "Setting",
        };
        body = body.child(
            text(format!("{title} · {}", field.label))
                .font(UI_MED)
                .color(pal.text)
                .wrap(),
        );
        if field.options.is_empty() {
            body = body.child(prose(
                pal,
                if field.group == "voice" {
                    "No matching voice installed. Check voice settings, then refresh choices."
                } else {
                    "No matching assets in this version. Request a change in Workbench."
                },
            ));
            continue;
        }
        let mut choices = row().w_full().min_w(0.).gap(6.).flex_wrap();
        for value in &field.options {
            let label = value
                .as_str()
                .unwrap_or(if value == true { "On" } else { "Off" });
            let option = if setup.selected(field) == value {
                button(pal, label)
            } else {
                neutral_button(pal, label)
            };
            let goof = name.clone();
            let tree = setup.tree.clone();
            let id = field.id.clone();
            let value = value.clone();
            choices = choices.child(option.on_press(move |s: &mut Ui| {
                s.send(Command::Assign(
                    goof.clone(),
                    tree.clone(),
                    id.clone(),
                    value.clone(),
                ));
            }));
        }
        body = body.child(choices);
    }
    body.child(row().child(
        neutral_button_state(pal, "Refresh choices", state.is_pending("load-setup")).on_press(
            move |s: &mut Ui| {
                s.dispatch("load-setup", Command::LoadSetup(name.clone()));
            },
        ),
    ))
}
