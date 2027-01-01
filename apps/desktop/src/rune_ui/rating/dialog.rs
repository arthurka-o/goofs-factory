use super::{Submission, Target};
use crate::rune_ui::{
    Command, Level, Ui,
    i18n::tr,
    theme::{DIALOG_RADIUS, H1, Pal, ROW_RADIUS, UI_MED, UI_SMALL},
    widgets::{Clickable, button, neutral_button, text, text_area},
};
use rune::{El, col, el, row};

const INPUT: &str = "rating.comment";

pub(crate) struct Draft {
    target: Target,
    choice: Option<String>,
    attempt: Option<Submission>,
    sending: bool,
}

pub(crate) fn reset(s: &mut Ui) {
    s.rating = None;
    s.inputs.remove(INPUT);
}

pub(crate) fn dismiss(s: &mut Ui) {
    if !s.rating.as_ref().is_some_and(|d| d.sending) {
        reset(s);
    }
}

pub(crate) fn begin(s: &mut Ui) {
    s.studio_sheet = None;
    if let Some(t) = s.snapshot.rating.clone() {
        s.rating = Some(Draft {
            choice: t.verdict().map(str::to_owned),
            target: t,
            attempt: None,
            sending: false,
        });
    }
}

pub(crate) fn sync(s: &mut Ui) {
    if let Some(d) = &s.rating
        && s.snapshot.rating.as_ref().is_none_or(|t| {
            t.job != d.target.job || t.account != d.target.account || t.tree != d.target.tree
        })
    {
        reset(s);
    }
}

pub(crate) fn prompt(s: &Ui, p: &Pal, width: f32) -> Option<El> {
    let t = s.snapshot.rating.as_ref()?;
    if t.hidden() || s.focus.goof_id.as_ref() != Some(&t.goof) {
        return None;
    }
    let mut bar = row().key("rating-prompt").items_center().gap(8.).py(7.);
    if width < 850. {
        bar = bar.w_full();
    }
    if width >= 1220. || (650. ..850.).contains(&width) {
        bar = bar.child(
            text(tr("How did this version work for you?"))
                .font(UI_MED)
                .color(p.text)
                .min_w(0.)
                .shrink()
                .wrap(),
        );
    }
    Some(
        bar.children((width < 850.).then(|| el().grow(1.)))
            .child(
                neutral_button(p, tr("Not now"))
                    .key("rating-later")
                    .on_press(|s: &mut Ui| {
                        if let Some(t) = s.snapshot.rating.take() {
                            s.send(Command::DismissRating(Box::new(t)));
                        }
                    }),
            )
            .child(
                button(p, tr("Rate goof"))
                    .key("rating-open")
                    .on_press(begin),
            ),
    )
}

fn submit(s: &mut Ui) {
    let note = s.input(INPUT).text.trim().to_owned();
    let Some(d) = &mut s.rating else { return };
    let Some(choice) = &d.choice else { return };
    if d.sending || note.chars().count() > 4000 || note.contains('\0') {
        return;
    }
    let attempt = d
        .attempt
        .take()
        .filter(|a| a.verdict == *choice && a.note == note)
        .unwrap_or_else(|| Submission {
            id: uuid::Uuid::new_v4().to_string(),
            target: d.target.clone(),
            verdict: choice.clone(),
            note,
        });
    d.attempt = Some(attempt.clone());
    d.sending = true;
    s.send(Command::SubmitRating(Box::new(attempt)));
}

pub(crate) fn submitted(s: &mut Ui, id: &str, success: bool) {
    let Some(d) = &mut s.rating else { return };
    if d.attempt.as_ref().is_none_or(|a| a.id != id) {
        return;
    }
    d.sending = false;
    if success {
        reset(s);
        s.push_toast(Level::Success, "Rating sent".into(), String::new(), None);
    }
}

fn form(s: &Ui, p: &Pal, d: &Draft, h: f32) -> El {
    let mut choices = col()
        .role("radiogroup")
        .label(tr("Rate goof"))
        .gap(4.)
        .w_full();
    for (value, label) in [
        ("loved", tr("Loved it")),
        ("changes", tr("Good, but needs changes")),
        ("missed", tr("Not what I wanted")),
        ("broken", tr("Didn't work")),
    ] {
        let selected = d.choice.as_deref() == Some(value);
        let dot = el()
            .size(15., 15.)
            .radius(8.)
            .border(1., if selected { p.accent } else { p.icon_faint })
            .items_center()
            .justify_center()
            .children(selected.then(|| el().size(9., 9.).radius(5.).fill(p.accent)));
        choices = choices.child(
            row()
                .w_full()
                .min_h(36.)
                .px(10.)
                .gap(10.)
                .items_center()
                .radius(ROW_RADIUS)
                .fill(if selected { p.layer3 } else { p.layer1 })
                .hover(p.hover)
                .clickable(p, label)
                .role("radio")
                .checked(selected)
                .key(format!("rating-{value}"))
                .child(dot)
                .child(
                    text(label)
                        .font(UI_MED)
                        .color(p.text)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                )
                .on_press(move |s: &mut Ui| {
                    if let Some(d) = &mut s.rating {
                        d.choice = Some(value.into());
                    }
                }),
        );
    }
    let note = s.input(INPUT).text.trim();
    let invalid = note.chars().count() > 4000 || note.contains('\0');
    let retry = d
        .attempt
        .as_ref()
        .is_some_and(|a| a.note == note && Some(&a.verdict) == d.choice.as_ref());
    let label = tr("Comment (optional)");
    let disclosure = tr(
        "Includes your request, planning conversation, generated code and test results. No stream chat or recordings.",
    );
    let mut body = col()
        .w_full()
        .gap(10.)
        .child(choices)
        .child(
            text_area(s.input(INPUT), 72.)
                .key(INPUT)
                .w_full()
                .min_w(0.)
                .px(10.)
                .py(8.)
                .radius(ROW_RADIUS)
                .fill(p.bg_base)
                .border(1., p.border_base)
                .color(p.text)
                .placeholder(label, p.text_faint)
                .role("textbox")
                .label(label)
                .focus_ring(2., 1., p.border_focus)
                .on_edit(|s: &mut Ui| s.input_mut(INPUT)),
        )
        .child(
            text(disclosure)
                .font(UI_SMALL)
                .color(p.text_muted)
                .w_full()
                .wrap(),
        );
    if invalid || retry {
        let msg = if invalid {
            tr("Use up to 4,000 characters.")
        } else {
            tr("Couldn’t send your rating. Your comment is still here.")
        };
        body = body.child(
            text(msg)
                .font(UI_SMALL)
                .color(p.danger_fg)
                .w_full()
                .wrap()
                .role("status"),
        );
    }
    let send = tr(if retry { "Try again" } else { "Send rating" });
    let action = if d.choice.is_some() && !invalid {
        button(p, send).on_press(submit)
    } else {
        neutral_button(p, send).disabled(true)
    };
    col()
        .gap(10.)
        .w_full()
        .child(
            text(tr("How did this version work for you?"))
                .font(H1)
                .color(p.text)
                .w_full()
                .wrap(),
        )
        .child(
            text(format!("{} · {}", d.target.name, d.target.version))
                .font(UI_SMALL)
                .color(p.text_muted)
                .w_full()
                .truncate(),
        )
        .child(body.scroll(Default::default()).max_h((h - 200.).max(60.)))
        .child(
            row()
                .w_full()
                .items_center()
                .gap(8.)
                .child(el().grow(1.))
                .child(neutral_button(p, tr("Cancel")).on_press(dismiss))
                .child(action.key("rating-send")),
        )
}

pub(crate) fn overlay(root: El, s: &Ui, p: &Pal, w: f32, h: f32) -> El {
    let Some(d) = &s.rating else { return root };
    let content = if d.sending {
        text(tr("Sending feedback…"))
            .font(UI_MED)
            .color(p.text)
            .role("status")
    } else {
        form(s, p, d, h)
    };
    let dialog = col()
        .key("rating-dialog")
        .role("dialog")
        .label(tr("Rate goof"))
        .w((w - 32.).clamp(200., 460.))
        .min_w(0.)
        .padding(18.)
        .radius(DIALOG_RADIUS)
        .fill(p.layer1)
        .border(1., p.border_base)
        .modal(true, dismiss)
        .child(content);
    root.child(
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .items_center()
            .justify_center()
            .fill(p.scrim)
            .child(dialog),
    )
}
