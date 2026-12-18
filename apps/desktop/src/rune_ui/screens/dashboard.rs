//! The dashboard: the workspace landing page.

use rune::{El, Icon, TextStyle, col, el, row, text, text_input};

use crate::rune_ui::theme::{MD, Pal, ROW_RADIUS};
use crate::rune_ui::widgets::{Clickable, IconName, icon_color};
use crate::rune_ui::{Layout, Ui};

const HERO_TITLE: TextStyle = TextStyle::new(22.0, 650.0).lh(28.0).tracking(-0.5);

static TURTLE: Icon = Icon::svg("turtle", include_str!("../../../../../assets/turtle.svg"));

/// The dashboard of the workspace.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let empty = state.dashboard_prompt.text.trim().is_empty();
    let pending = state.is_pending("session-create");
    let submit_ink = if empty || pending {
        pal.text_faint
    } else {
        pal.text_contrast
    };
    let submit_bg = if empty || pending {
        pal.layer3
    } else {
        pal.accent
    };
    let submit = col()
        .key("dashboard-build")
        .w(30.0)
        .h(30.0)
        .items_center()
        .py(7.0)
        .radius(15.0)
        .fill(submit_bg)
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, "Build it")
        .child(icon_color(IconName::ArrowUp, 16.0, submit_ink))
        .on_press(|s: &mut Ui| s.build_goof());
    let card = col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .padding(10.0)
        .radius(10.0)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .child(
            text_input(&state.dashboard_prompt, MD)
                .key("dashboard.prompt")
                .w_full()
                .min_w(0.0)
                .min_h(74.0)
                .max_h(74.0)
                .px(4.0)
                .py(2.0)
                .radius(ROW_RADIUS)
                .fill(pal.layer1)
                .border(1.0, pal.layer1)
                .placeholder(
                    "What viewers type, what appears on stream, what it sounds like",
                    pal.text_faint,
                )
                .role("textbox")
                .label("Describe the goof you want")
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(|s: &mut Ui| &mut s.dashboard_prompt),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .items_center()
                .child(el().grow(1.0))
                .child(submit),
        );
    let hero = row()
        .w_full()
        .max_w(760.0)
        .min_w(0.0)
        .gap(20.0)
        .items_center()
        .child(rune::icon(&TURTLE, 104.0).shrink().a11y_hidden())
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(8.0)
                .child(
                    text("Hello! Ask me to create something for you")
                        .font(HERO_TITLE)
                        .color(pal.text)
                        .w_full()
                        .min_w(0.0)
                        .wrap()
                        .role("heading")
                        .level(1),
                )
                .child(card),
        );
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(el().h(24.0))
        .child(hero)
}
