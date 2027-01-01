//! Beta feedback stays in memory until the user sends or discards it.

use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use rune::{El, Pixels, Tx, col, el, row};

use super::i18n::{message, tr};
use super::model::BetaStep;
use super::rating::Target;
use super::reports::{self, Diagnostics, Report};
use super::theme::{DIALOG_RADIUS, H1, Pal, ROW_RADIUS, UI, UI_MED, UI_SMALL};
use super::widgets::{Clickable, button, neutral_button, text, text_area};
use super::{Command, Ui};

const ROOT: &str = "feedback-window";
const INPUT: &str = "feedback.message";

struct Screenshot {
    pixels: Pixels,
    png: String,
}

enum Capture {
    Rating(Box<Target>),
    Waiting(Receiver<Option<Screenshot>>, f64),
    Attached(Screenshot),
    Unavailable,
    Removed,
}

pub(super) struct Draft {
    capture: Capture,
    diagnostics: Diagnostics,
    preview: bool,
    sending: bool,
    attempt: Option<(String, Report)>,
    receipt: Option<String>,
}

impl Draft {
    fn new(capture: Capture, diagnostics: Diagnostics) -> Self {
        Self {
            capture,
            diagnostics,
            preview: false,
            sending: false,
            attempt: None,
            receipt: None,
        }
    }

    fn rating(&self) -> Option<&Target> {
        match &self.capture {
            Capture::Rating(t) => Some(t),
            _ => None,
        }
    }

    fn ready(&self, value: &str) -> bool {
        valid(value)
            && self
                .rating()
                .map_or(!value.is_empty(), |t| t.verdict().is_some())
    }
}

fn valid(value: &str) -> bool {
    value.chars().count() <= 4000 && !value.contains('\0')
}

pub(super) fn reset(state: &mut Ui) {
    state.inputs.remove(INPUT);
    state.feedback = None;
}

pub(super) fn rate(s: &mut Ui) {
    s.studio_sheet = None;
    if let Some(t) = s.snapshot.rating.clone() {
        let mut diagnostics = reports::diagnostics(s.screen);
        diagnostics.screen = "studio".into();
        diagnostics.events = vec!["goof_rating".into()];
        s.feedback = Some(Draft::new(Capture::Rating(Box::new(t)), diagnostics));
    }
}

pub(super) fn sync(state: &mut Ui) {
    if let Some(t) = state.feedback.as_ref().and_then(Draft::rating)
        && state
            .snapshot
            .rating
            .as_ref()
            .is_none_or(|current| current.job != t.job || current.tree != t.tree)
    {
        reset(state);
    }
}

pub(super) fn open(state: &Ui) -> bool {
    state
        .feedback
        .as_ref()
        .is_some_and(|d| !matches!(d.capture, Capture::Waiting(..)))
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
    if let Some((d, text)) = state.kept_feedback.take() {
        state.inputs.insert(INPUT.into(), text);
        state.feedback = Some(d);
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
    state.feedback = Some(Draft::new(capture, diagnostics));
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

fn send(state: &mut Ui) {
    if state.snapshot.integrations.twitch.beta != BetaStep::Ready || !open(state) {
        return;
    }
    let value = state.input(INPUT).text.trim().to_owned();
    let Some(d) = &mut state.feedback else { return };
    if !d.ready(&value) || d.sending || d.preview || d.receipt.is_some() {
        return;
    }
    if d.attempt.as_ref().is_none_or(|(last, _)| last != &value) {
        let image = match &d.capture {
            Capture::Attached(shot) => Some(shot.png.clone()),
            _ => None,
        };
        let mut report = Report::feedback(value.clone(), image, d.diagnostics.clone());
        if let Capture::Rating(t) = &d.capture {
            report.rating = Some(t.clone());
        }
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
        if success && d.rating().is_some() {
            reset(state);
            state.push_toast(
                super::Level::Success,
                "Rating sent".into(),
                String::new(),
                None,
            );
        } else if success && let Some((_, report)) = d.attempt.take() {
            d.receipt = Some(report.id().to_owned());
            d.capture = Capture::Removed;
            state.inputs.remove(INPUT);
        }
    }
}

pub(super) fn icon(state: &Ui, pal: &Pal) -> El {
    let paused = state.kept_feedback.is_some();
    let label = tr(if paused {
        "Resume feedback"
    } else {
        "Give feedback"
    });
    super::surface::icon_button(pal, super::surface::Glyph::Chat, label)
        .key("feedback-open")
        .on_press(start)
}

pub(super) fn trigger(state: &Ui, pal: &Pal) -> El {
    let paused = state.kept_feedback.is_some();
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

pub(super) fn prompt(s: &Ui, p: &Pal, width: f32) -> Option<El> {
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
            .child(button(p, tr("Rate goof")).key("rating-open").on_press(rate)),
    )
}

fn choices(t: &Target, p: &Pal) -> El {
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
        let selected = t.verdict() == Some(value);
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
                .child(super::surface::radio(p, selected))
                .child(
                    super::surface::body(label, p.text)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                )
                .on_press(move |s: &mut Ui| {
                    if let Some(d) = &mut s.feedback
                        && let Capture::Rating(t) = &mut d.capture
                        && t.verdict() != Some(value)
                    {
                        t.select(value);
                        d.attempt = None;
                    }
                }),
        );
    }
    choices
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
        Capture::Rating(_) => note(
            pal,
            tr(
                "Includes your request, planning conversation, generated code and test results. No stream chat or recordings.",
            ),
        ),
        Capture::Unavailable => note(
            pal,
            tr("Screenshot unavailable. You can still send a message."),
        ),
        _ => note(pal, tr("No screenshot attached.")),
    }
}

fn form(state: &Ui, d: &Draft, pal: &Pal, height: f32) -> El {
    let rating = d.rating();
    let value = state.input(INPUT).text.trim();
    let ready = state.snapshot.integrations.twitch.beta == BetaStep::Ready;
    let mut body = col().w_full().min_w(0.).gap(12.);
    if !ready {
        body = body.child(note(
            pal,
            tr("Sign in to the beta to send. Your draft stays here while you sign in."),
        ));
    }
    let placeholder = if let Some(t) = rating {
        body = body
            .child(note(pal, &format!("{} · {}", t.name, t.version)))
            .child(choices(t, pal));
        tr("Comment (optional)")
    } else {
        tr("What happened? What did you expect?")
    };
    let label = if rating.is_some() {
        placeholder
    } else {
        tr("Feedback message")
    };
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
            .label(label)
            .focus_ring(2., 1., pal.border_focus)
            .on_edit(|s: &mut Ui| s.input_mut(INPUT)),
    );
    if !valid(value) {
        body = body.child(note(pal, tr("Use up to 4,000 characters.")).color(pal.danger_fg));
    }
    body = body.child(attachment(d, pal, height));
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
        let label = tr(if retry {
            "Retry"
        } else if rating.is_some() {
            "Send rating"
        } else {
            "Send feedback"
        });
        let submit = if d.ready(value) {
            button(pal, label).on_press(send)
        } else {
            neutral_button(pal, label).disabled(true)
        };
        actions = actions.child(submit.key("feedback-send"));
    } else {
        actions = actions.child(button(pal, tr("Keep draft")).key("feedback-keep").on_press(
            |s: &mut Ui| {
                let text = s.inputs.remove(INPUT).unwrap_or_default();
                s.kept_feedback = s.feedback.take().map(|d| (d, text));
            },
        ));
    }
    let title = if rating.is_some() {
        tr("How did this version work for you?")
    } else {
        tr("Give feedback")
    };
    let mut panel = col()
        .w_full()
        .gap(12.)
        .child(text(title).font(H1).color(pal.text))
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
        .label(tr(if d.rating().is_some() {
            "Rate goof"
        } else {
            "Give feedback"
        }))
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
