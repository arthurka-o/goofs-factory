//! Beta feedback stays in memory until the user sends or discards it.

use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use rune::{El, Pixels, Tx, col, el, row};

use super::i18n::{message, tr};
use super::model::BetaStep;
use super::reports::{self, Diagnostics, Report};
use super::theme::{DIALOG_RADIUS, H1, Pal, ROW_RADIUS, UI, UI_MED, UI_SMALL};
use super::widgets::{Clickable, IconName, button, icon_color, neutral_button, text, text_area};
use super::{Command, Ui};

const ROOT: &str = "feedback-window";
const INPUT: &str = "feedback.message";

struct Screenshot {
    pixels: Pixels,
    png: String,
}

enum Capture {
    Waiting(Receiver<Option<Screenshot>>, f64),
    Attached(Screenshot),
    Unavailable,
    Removed,
}

pub(super) struct Draft {
    capture: Capture,
    diagnostics: Diagnostics,
    include: bool,
    preview: bool,
    paused: bool,
    sending: bool,
    attempt: Option<(String, Report)>,
    receipt: Option<String>,
}

pub(super) fn reset(state: &mut Ui) {
    state.inputs.remove(INPUT);
    state.feedback = None;
}

pub(super) fn open(state: &Ui) -> bool {
    state
        .feedback
        .as_ref()
        .is_some_and(|d| !d.paused && !matches!(d.capture, Capture::Waiting(..)))
}

pub(super) fn dismiss(state: &mut Ui) {
    if let Some(d) = &mut state.feedback {
        if d.preview {
            d.preview = false;
        } else if !d.sending {
            reset(state);
        }
    }
}

fn encode(pixels: Pixels) -> Option<Screenshot> {
    let (w, h) = pixels.size();
    if w > 8192 || h > 8192 || w * h > 16_777_216 {
        return None;
    }
    let mut png = Vec::new();
    pixels.with_rgba(|_, _, rgba| {
        let mut encoder = png::Encoder::new(&mut png, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
        writer.finish().ok()
    })??;
    (png.len() <= 2_100_000).then(|| Screenshot {
        pixels,
        png: STANDARD.encode(png),
    })
}

fn code_visible(state: &Ui) -> bool {
    matches!(
        state.snapshot.integrations.twitch.beta,
        BetaStep::Device | BetaStep::Invite
    )
}

fn start(state: &mut Ui, tx: &mut Tx) {
    if let Some(d) = &mut state.feedback {
        d.paused = false;
        return;
    }
    let mut diagnostics = reports::diagnostics(state.screen);
    if super::beta::gated(state) {
        diagnostics.screen = "beta".into();
    }
    let capture = if code_visible(state) {
        Capture::Unavailable
    } else {
        // The modal mounts after the keyed app subtree has painted, including in headless mode.
        let (sender, receiver) = mpsc::channel();
        tx.capture_subtree(ROOT, move |s: &mut Ui, result, _| {
            if !code_visible(s)
                && let Ok(pixels) = result
            {
                let _ = std::thread::Builder::new()
                    .name("feedback-png".into())
                    .spawn(move || {
                        let _ = sender.send(encode(pixels));
                    });
            }
        });
        tx.wake_after(Duration::from_millis(16));
        Capture::Waiting(receiver, state.now + 5.)
    };
    state.feedback = Some(Draft {
        capture,
        diagnostics,
        include: false,
        preview: false,
        paused: false,
        sending: false,
        attempt: None,
        receipt: None,
    });
}

pub(super) fn poll(state: &mut Ui, tx: &mut Tx) -> bool {
    let Some(d) = &mut state.feedback else {
        return false;
    };
    let Capture::Waiting(rx, deadline) = &d.capture else {
        return false;
    };
    d.capture = match rx.try_recv() {
        Ok(Some(shot)) => Capture::Attached(shot),
        Err(TryRecvError::Empty) if state.now < *deadline => {
            tx.wake_after(Duration::from_millis(16));
            return false;
        }
        _ => Capture::Unavailable,
    };
    true
}

fn valid(value: &str) -> bool {
    !value.is_empty() && !value.contains('\0') && value.chars().count() <= 4000
}

fn send(state: &mut Ui) {
    let value = state.input(INPUT).text.trim().to_owned();
    if !valid(&value) || state.snapshot.integrations.twitch.beta != BetaStep::Ready || !open(state)
    {
        return;
    }
    let Some(d) = &mut state.feedback else { return };
    if d.sending || d.preview || d.receipt.is_some() {
        return;
    }
    if d.attempt.as_ref().is_none_or(|(last, _)| last != &value) {
        let image = match &d.capture {
            Capture::Attached(shot) => Some(shot.png.clone()),
            _ => None,
        };
        let report = Report::feedback(
            value.clone(),
            image,
            d.include.then(|| d.diagnostics.clone()),
        );
        d.attempt = Some((value, report));
    }
    if let Some((_, report)) = &d.attempt {
        let command = Command::SubmitReport(report.clone());
        if state.dispatch("feedback-submit", command)
            && let Some(d) = &mut state.feedback
        {
            d.sending = true;
        }
    }
}

pub(super) fn submitted(state: &mut Ui, success: bool) {
    if let Some(d) = &mut state.feedback
        && d.sending
    {
        d.sending = false;
        if success && let Some((_, report)) = d.attempt.take() {
            d.receipt = Some(report.id().to_owned());
            d.capture = Capture::Removed;
            state.inputs.remove(INPUT);
        }
    }
}

pub(super) fn trigger(state: &Ui, pal: &Pal) -> El {
    let paused = state.feedback.as_ref().is_some_and(|d| d.paused);
    neutral_button(
        pal,
        tr(if paused {
            "Resume feedback"
        } else {
            "Give feedback"
        }),
    )
    .key("feedback-open")
    .on_press(start)
}

fn note(pal: &Pal, value: &str) -> El {
    text(value)
        .font(UI_SMALL)
        .color(pal.text_muted)
        .w_full()
        .min_w(0.)
        .wrap()
}

fn remove(s: &mut Ui) {
    if let Some(d) = &mut s.feedback
        && !d.sending
    {
        d.capture = Capture::Removed;
        d.preview = false;
        d.attempt = None;
    }
}

fn attachment(d: &Draft, pal: &Pal, height: f32) -> El {
    match &d.capture {
        Capture::Attached(shot) => {
            let frame = el()
                .w_full()
                .h((height - 454.).clamp(86., 146.))
                .radius(ROW_RADIUS)
                .clip_rounded(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1., pal.border_base)
                .pixels_fit(&shot.pixels, rune::SurfaceFit::Fit)
                .clickable(pal, tr("Enlarge screenshot"))
                .key("feedback-preview")
                .on_press(|s: &mut Ui| {
                    if let Some(d) = &mut s.feedback {
                        d.preview = true;
                    }
                });
            let header = row()
                .w_full()
                .items_center()
                .flex_wrap()
                .child(text(tr("App screenshot")).font(UI_MED).color(pal.text))
                .child(el().grow(1.))
                .child(
                    neutral_button(pal, tr("Remove screenshot"))
                        .key("feedback-remove")
                        .on_press(remove),
                );
            let warning =
                tr("Click to enlarge. Check for names, chat and private details before sending.");
            col()
                .w_full()
                .gap(6.)
                .child(header)
                .child(frame)
                .child(note(pal, warning))
        }
        Capture::Unavailable => note(
            pal,
            tr("Screenshot unavailable. You can still send a message."),
        ),
        _ => note(pal, tr("No screenshot attached.")),
    }
}

fn diagnostics(d: &Draft, pal: &Pal) -> El {
    let mut check = row()
        .size(16., 16.)
        .items_center()
        .justify_center()
        .radius(4.)
        .fill(if d.include { pal.accent } else { pal.bg_base })
        .border(1., pal.border_base);
    if d.include {
        check = check.child(icon_color(IconName::Check, 13., pal.text_contrast));
    }
    let label = tr("Include diagnostics");
    let info = &d.diagnostics;
    let screen = match info.screen.as_str() {
        "beta" => tr("Closed beta"),
        "dashboard" => tr("Dashboard"),
        "goof_studio" => tr("Goof Studio"),
        "settings" => tr("Settings"),
        "library" => tr("Library"),
        "workbench" => tr("Workbench"),
        other => other,
    };
    let platform = match info.platform.as_str() {
        "linux" => "Linux",
        "windows" => "Windows",
        "macos" => "macOS",
        other => other,
    };
    let mut summary = format!("{} · {platform} · {screen}", info.version);
    if !info.events.is_empty() {
        summary.push_str(" · ");
        for (index, event) in info.events.iter().enumerate() {
            if index > 0 {
                summary.push_str(", ");
            }
            summary.push_str(tr(&event.replace('_', " ")));
        }
    }
    col()
        .w_full()
        .gap(3.)
        .child(
            row()
                .items_center()
                .gap(7.)
                .h(26.)
                .child(check)
                .child(text(label).font(UI_MED).color(pal.text))
                .clickable(pal, label)
                .role("checkbox")
                .checked(d.include)
                .key("feedback-diagnostics")
                .on_press(|s: &mut Ui| {
                    if let Some(d) = &mut s.feedback
                        && !d.sending
                    {
                        d.include = !d.include;
                        d.attempt = None;
                    }
                }),
        )
        .child(note(pal, &summary))
}

fn form(state: &Ui, d: &Draft, pal: &Pal, height: f32) -> El {
    let value = state.input(INPUT).text.trim();
    let ready = state.snapshot.integrations.twitch.beta == BetaStep::Ready;
    let mut body = col().w_full().min_w(0.).gap(12.);
    if !ready {
        body = body.child(note(
            pal,
            tr("Sign in to the beta to send. Your draft stays here while you sign in."),
        ));
    }
    let placeholder = tr("What happened? What did you expect?");
    body = body.child(
        text_area(state.input(INPUT), 94.)
            .key(INPUT)
            .autofocus()
            .w_full()
            .min_w(0.)
            .px(10.)
            .py(8.)
            .radius(ROW_RADIUS)
            .fill(pal.bg_base)
            .border(1., pal.border_base)
            .color(pal.text)
            .placeholder(placeholder, pal.text_faint)
            .role("textbox")
            .label(tr("Feedback message"))
            .focus_ring(2., 1., pal.border_focus)
            .on_edit(|s: &mut Ui| s.input_mut(INPUT)),
    );
    if !value.is_empty() && !valid(value) {
        body = body.child(note(pal, tr("Use up to 4,000 characters.")).color(pal.danger_fg));
    }
    body = body
        .child(attachment(d, pal, height))
        .child(diagnostics(d, pal));
    let mut actions = row()
        .w_full()
        .items_center()
        .gap(8.)
        .child(el().grow(1.))
        .child(
            neutral_button(pal, tr("Cancel"))
                .key("feedback-cancel")
                .on_press(dismiss),
        );
    if ready {
        let retry = d.attempt.as_ref().is_some_and(|(last, _)| last == value);
        let label = tr(if retry { "Retry" } else { "Send feedback" });
        let submit = if valid(value) {
            button(pal, label).on_press(send)
        } else {
            neutral_button(pal, label).disabled(true)
        };
        actions = actions.child(submit.key("feedback-send"));
    } else {
        actions = actions.child(button(pal, tr("Keep draft")).key("feedback-keep").on_press(
            |s: &mut Ui| {
                if let Some(d) = &mut s.feedback {
                    d.paused = true;
                }
            },
        ));
    }
    let mut panel = col()
        .w_full()
        .gap(12.)
        .child(text(tr("Give feedback")).font(H1).color(pal.text))
        .child(
            body.scroll(rune::ScrollSpec::default())
                .max_h((height - 136.).max(60.)),
        );
    if d.attempt.is_some() {
        panel = panel.child(
            note(pal, tr("Couldn’t send feedback. Your draft is saved here.")).color(pal.danger_fg),
        );
    }
    panel.child(actions)
}

pub(super) fn overlay(root: El, state: &Ui, pal: &Pal, w: f32, h: f32) -> El {
    if crate::integrations::server::beta_url().is_none() {
        return root;
    }
    let root = root.key(ROOT);
    let Some(d) = &state.feedback else {
        return root;
    };
    if !open(state) {
        return root;
    }
    let width = (w - 24.)
        .min(if d.preview { 1280. } else { 520. })
        .max(200.);
    let content = if let Some(id) = &d.receipt {
        col()
            .w_full()
            .gap(12.)
            .child(text(tr("Feedback sent")).font(H1).color(pal.text))
            .child(note(pal, &message("Report ID: {}", &[id])))
            .child(
                row()
                    .w_full()
                    .child(el().grow(1.))
                    .child(button(pal, tr("Done")).autofocus().on_press(dismiss)),
            )
    } else if d.sending {
        text(tr("Sending feedback…"))
            .font(UI)
            .color(pal.text)
            .role("status")
    } else if d.preview
        && let Capture::Attached(shot) = &d.capture
    {
        col()
            .w_full()
            .gap(12.)
            .child(
                el().w_full()
                    .h((h - 108.).max(50.))
                    .pixels_fit(&shot.pixels, rune::SurfaceFit::Fit)
                    .role("image")
                    .label(tr("App screenshot")),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .child(el().grow(1.))
                    .child(neutral_button(pal, tr("Remove screenshot")).on_press(remove))
                    .child(button(pal, tr("Back")).autofocus().on_press(dismiss)),
            )
    } else {
        form(state, d, pal, h)
    };
    let dialog = col()
        .key("feedback-dialog")
        .role("dialog")
        .label(tr("Give feedback"))
        .w(width)
        .min_w(0.)
        .padding(16.)
        .radius(DIALOG_RADIUS)
        .fill(pal.layer1)
        .border(1., pal.border_base)
        .modal_tx(true, |s: &mut Ui, _| dismiss(s))
        .child(content);
    root.child(
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .items_center()
            .justify_center()
            .fill(pal.scrim)
            .child(dialog),
    )
}
