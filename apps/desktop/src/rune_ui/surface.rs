mod glyph;
pub use glyph::{Glyph, glyph};

use super::widgets::{Clickable, text};
use super::{Layout, Pal, Ui};
use rune::{Color, El, Pixels, TextStyle, col, el, row};
use std::sync::LazyLock;

pub fn mark(size: f32) -> El {
    static ICON: LazyLock<Pixels> = LazyLock::new(|| {
        let image = rune::image::png_rgba8(super::APP_ICON).expect("bundled app icon");
        let (w, h) = image.dimensions();
        Pixels::from_rgba(w, h, image.into_raw())
    });
    el().size(size, size)
        .pixels_fit(&ICON, rune::SurfaceFit::Fit)
        .a11y_hidden()
}

pub fn txt(
    s: impl rune::IntoTextStr,
    size: f32,
    weight: f32,
    line: f32,
    tracking: f32,
    color: Color,
) -> El {
    text(s)
        .font(TextStyle::new(size, weight).lh(line).tracking(tracking))
        .color(color)
}

pub fn body(s: impl rune::IntoTextStr, color: Color) -> El {
    txt(s, 14., 450., 21., -0.168, color)
}

pub fn small(s: impl rune::IntoTextStr, color: Color) -> El {
    txt(s, 13., 450., 19.5, -0.078, color)
}

pub fn rule(p: &Pal) -> El {
    el().w_full().h(1.).fill(p.border_muted).a11y_hidden()
}

pub fn page(l: Layout) -> El {
    col().w_full().h_full().min_w(0.).min_h(0.).px(l.inset())
}

pub fn header(p: &Pal, l: Layout, title: &str, actions: El) -> El {
    let (h, pt) = if l.width <= 650. {
        (61., if l.width <= 410. { 18. } else { 20. })
    } else {
        (
            if l.height <= 750. { 65. } else { 79. },
            (l.width * 0.019).clamp(21., 26.),
        )
    };
    col()
        .w_full()
        .min_w(0.)
        .child(
            row()
                .w_full()
                .min_w(0.)
                .min_h(h)
                .items_center()
                .py(10.)
                .gap(7.)
                .flex_wrap()
                .child(
                    txt(title, pt, 610., pt * 1.28, -pt * 0.041, p.text)
                        .role("heading")
                        .level(1)
                        .key("heading")
                        .min_w(0.)
                        .wrap(),
                )
                .child(el().grow(1.))
                .child(
                    actions
                        .min_w(0.)
                        .max_w(l.surface_width())
                        .items_center()
                        .flex_wrap(),
                ),
        )
        .child(rule(p))
}

fn control(p: &Pal, label: &str) -> El {
    row()
        .min_w(0.)
        .items_center()
        .justify_center()
        .gap(7.)
        .radius(6.)
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, label)
}

pub fn icon_button(p: &Pal, g: Glyph, label: &str) -> El {
    control(p, label)
        .size(34., 34.)
        .help(label)
        .child(glyph(g, 17., p.icon_base))
}

pub fn tool(p: &Pal, g: Glyph, label: &str) -> El {
    control(p, label)
        .min_h(32.)
        .px(9.)
        .child(glyph(g, 15., p.text_muted))
        .child(
            txt(label, 13., 540., 16.9, -0.156, p.text_muted)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
}

pub fn link(p: &Pal, label: &str) -> El {
    control(p, label).min_h(28.).child(
        txt(label, 13., 540., 16.9, -0.156, p.text_accent)
            .min_w(0.)
            .shrink()
            .wrap(),
    )
}

pub fn primary(p: &Pal, label: &str, enabled: bool) -> El {
    control(p, label)
        .min_h(38.)
        .px(15.)
        .py(6.)
        .gap(8.)
        .radius(7.)
        .fill(if enabled { p.accent } else { p.layer3 })
        .disabled(!enabled)
        .child(
            txt(
                label,
                13.5,
                550.,
                17.55,
                -0.162,
                if enabled {
                    p.text_contrast
                } else {
                    p.text_faint
                },
            )
            .min_w(0.)
            .shrink()
            .wrap(),
        )
}

pub fn secondary(p: &Pal, label: &str, icon: Option<Glyph>) -> El {
    control(p, label)
        .min_h(32.)
        .px(11.)
        .py(5.)
        .radius(7.)
        .fill(p.layer2)
        .border(1., p.border_base)
        .children(icon.map(|g| glyph(g, 15., p.text)))
        .child(
            txt(label, 13., 550., 16.9, -0.156, p.text)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
}

pub fn tab(
    p: &Pal,
    title: &str,
    height: f32,
    face: TextStyle,
    selected: bool,
    indicator: Color,
) -> El {
    col()
        .h(height)
        .items_center()
        .clickable(p, title)
        .checked(selected)
        .hover(p.hover)
        .press(p.pressed)
        .child(
            row().h(height - 2.).pt(2.).items_center().child(
                text(title)
                    .font(face)
                    .color(if selected { p.text } else { p.text_faint }),
            ),
        )
        .children(selected.then(|| el().h(2.).w_full().radius(1.).fill(indicator)))
}

pub fn subheading(p: &Pal, title: &str) -> El {
    txt(title, 17., 610., 23.8, -0.408, p.text)
        .role("heading")
        .level(2)
        .min_w(0.)
        .wrap()
}

pub fn radio(p: &Pal, selected: bool) -> El {
    el().size(16., 16.)
        .radius(8.)
        .items_center()
        .justify_center()
        .a11y_hidden()
        .border(
            1.,
            if selected {
                p.text_accent
            } else {
                p.icon_muted
            },
        )
        .children(selected.then(|| el().size(8., 8.).radius(4.).fill(p.text_accent)))
}

pub fn switch(p: &Pal, label: &str, enabled: bool) -> El {
    control(p, label)
        .min_h(32.)
        .checked(enabled)
        .role("switch")
        .gap(9.)
        .child(txt(label, 12.5, 470., 18.75, -0.15, p.text_muted))
        .child(
            el().size(29., 17.)
                .radius(9.)
                .fill(if enabled { p.accent } else { p.layer4 })
                .child(
                    el().absolute(if enabled { 15. } else { 3. }, 3.)
                        .size(11., 11.)
                        .radius(6.)
                        .fill(p.text_contrast),
                ),
        )
}
pub fn dialog(
    root: El,
    p: &Pal,
    layout: Layout,
    title: &str,
    close: &str,
    content: El,
    dismiss: fn(&mut Ui),
) -> El {
    let width = (layout.width - 32.).min(540.);
    let header = row()
        .w_full()
        .min_w(0.)
        .gap(10.)
        .items_center()
        .child(
            txt(title, 18., 610., 24.3, -0.576, p.text)
                .min_w(0.)
                .shrink()
                .grow(1.)
                .wrap()
                .role("heading")
                .level(2),
        )
        .child(
            icon_button(p, Glyph::Close, close)
                .key("dialog-close")
                .on_press(dismiss),
        );
    let panel = col()
        .key("modal-dialog")
        .role("dialog")
        .label(title)
        .w(width)
        .max_h((layout.height - 46.).min(760.))
        .min_h(0.)
        .padding(if width < 410. { 14. } else { 22. })
        .gap(16.)
        .radius(13.)
        .fill(p.layer2)
        .border(1., p.border_base)
        .modal(true, dismiss)
        .child(header)
        .child(
            col()
                .key("dialog-dialog-scroll")
                .w_full()
                .min_w(0.)
                .min_h(0.)
                .shrink()
                .scroll(rune::ScrollSpec::default())
                .child(content),
        );
    root.child(
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .items_center()
            .justify_center()
            .fill(p.scrim)
            .child(panel),
    )
}
