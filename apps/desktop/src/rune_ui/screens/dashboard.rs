//! Home opens a private example or sends an idea to Workbench for review.

use rune::{Align, Color, El, Key, TextStyle, col, el, row};

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::surface::{self, Glyph, glyph, txt};
use crate::rune_ui::theme::Pal;
use crate::rune_ui::widgets::{Clickable, styled_area};
use crate::rune_ui::{Layout, Ui, cards};

fn prompt(state: &Ui, p: &Pal, narrow: bool) -> El {
    let enabled =
        !state.dashboard_prompt.text.trim().is_empty() && !state.is_pending("creation-start");
    let (face, ink) = if enabled {
        (p.accent, p.text_contrast)
    } else if p.dark {
        (Color::srgb_u8(60, 60, 62), Color::srgb_u8(195, 195, 197))
    } else {
        (p.layer4, p.text_muted)
    };
    let label = tr("Send idea");
    let mut submit = row()
        .key("dashboard-build")
        .h(34.)
        .px(11.)
        .gap(7.)
        .items_center()
        .radius(7.)
        .fill(face)
        .clickable(p, label)
        .description(tr("Send your idea to the Workbench for review."))
        .disabled(!enabled)
        .child(glyph(Glyph::Send, 15., ink))
        .child(txt(label, 13., 550., 17., -0.156, ink))
        .on_press(|s: &mut Ui| s.build_goof());
    if enabled {
        submit = submit
            .hover(if p.dark {
                Color::srgb_u8(73, 103, 245)
            } else {
                p.text_accent_hover
            })
            .press(p.accent);
    }
    let size = if narrow { 15. } else { 16. };
    let input = styled_area(
        &state.dashboard_prompt,
        TextStyle::new(size, 450.)
            .lh(size * 1.48)
            .tracking(-0.012 * size),
        if narrow { 74. } else { 60. },
    )
    .key("dashboard.prompt")
    .w_full()
    .min_w(0.)
    .max_h(210.)
    .px(1.)
    .color(p.text)
    .placeholder(
        tr("Give chat a shared score I can track in my panel."),
        p.text_faint,
    )
    .role("textbox")
    .label(tr("Describe the goof you want"))
    .on_edit(|s: &mut Ui| &mut s.dashboard_prompt)
    .on_input_key(|s: &mut Ui, event, _tx| {
        if !s.dashboard_prompt.is_composing() && event.key == Key::Enter && event.mods.is_empty() {
            s.build_goof();
            return true;
        }
        false
    });
    col()
        .w_full()
        .min_w(0.)
        .px(if narrow { 13. } else { 17. })
        .pt(if narrow { 14. } else { 18. })
        .pb(14.)
        .gap(10.)
        .radius(13.)
        .fill(if p.dark {
            Color::srgb_u8(36, 36, 37)
        } else {
            p.layer1
        })
        .border(1., p.border_base)
        .focus_within_ring(1.5, 0., p.border_focus)
        .child(input)
        .child(row().w_full().min_w(0.).child(el().grow(1.)).child(submit))
}

pub fn view(state: &Ui, p: &Pal, layout: Layout) -> El {
    let narrow = layout.width <= 650.;
    let short = layout.height <= 750.;
    let top = if narrow {
        (layout.height * 0.08).clamp(42., 85.)
    } else if short {
        53.
    } else {
        (layout.height * 0.11).clamp(54., 132.)
    };
    let size = (layout.width * 0.027).clamp(28., 37.);
    let title = txt(
        tr("What should happen on stream?"),
        size,
        605.,
        size * 1.2,
        -size * 0.049,
        p.text,
    )
    .key("dashboard-hero")
    .w_full()
    .min_w(0.)
    .align(Align::Center)
    .wrap()
    .role("heading")
    .level(1);
    let mut form = col()
        .min_w(0.)
        .w_full()
        .max_w(if layout.width <= 820. { 605. } else { 664. })
        .pt(top)
        .pb(48.)
        .items_center()
        .child(surface::mark(if narrow || short { 78. } else { 90. }))
        .child(el().h(13.))
        .child(title)
        .child(el().h(if narrow { 24. } else { 29. }))
        .child(prompt(state, p, narrow));

    let goofs = &state.snapshot.goofs;
    let featured = goofs
        .iter()
        .filter(|g| g.origin == "curated")
        .min_by_key(|g| {
            (
                !cards::instance(state, g).is_some_and(|i| i.status == "running"),
                g.id != "tomato-throw",
            )
        });
    if let Some(goof) = featured {
        let live = cards::instance(state, goof).is_some_and(|i| i.status == "running");
        let title = if live {
            tr("Goofs for you")
        } else {
            tr("Or try one in private")
        };
        form = form.child(
            col()
                .key("feed-goofs-section")
                .w_full()
                .min_w(0.)
                .pt(if narrow {
                    32.
                } else if short {
                    33.
                } else {
                    45.
                })
                .child(heading(p, title))
                .child(surface::rule(p))
                .child(
                    cards::goof_row(state, p, goof, "feed", 0, layout.width)
                        .w_full()
                        .py(12.),
                ),
        );
    }
    let yours = goofs.iter().filter(|g| g.origin == "workspace");
    let count = yours.clone().count();
    if count > 0 {
        let header = row()
            .w_full()
            .min_w(0.)
            .items_center()
            .gap(9.)
            .flex_wrap()
            .child(heading(p, tr("Your goofs")))
            .children((count > 1).then(|| {
                surface::small(message("{your_count} goofs", &[&count]), p.text_faint).pb(12.)
            }));
        let mut section = col()
            .key("your-goofs-section")
            .w_full()
            .min_w(0.)
            .pt(30.)
            .child(header);
        for (index, goof) in yours.enumerate() {
            section = section.child(surface::rule(p)).child(
                cards::goof_row(state, p, goof, "your", index, layout.width)
                    .w_full()
                    .py(12.),
            );
        }
        form = form.child(section);
    }
    surface::page(layout).child(
        col()
            .key("dashboard-scroll")
            .w_full()
            .min_w(0.)
            .h_full()
            .min_h(0.)
            .items_center()
            .scroll(rune::ScrollSpec::default())
            .child(form),
    )
}

fn heading(p: &Pal, title: &str) -> El {
    txt(title, 13.5, 490., 20.25, -0.162, p.text_muted)
        .pb(12.)
        .role("heading")
        .level(2)
}
