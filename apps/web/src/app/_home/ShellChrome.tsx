"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The app chrome shared by every signed-in screen: a functional top bar, then a two-column
 * body — the nav rail on the left, whatever the screen is on the right.
 *
 * It owns no section state of its own. The caller decides which nav item is lit (`active`) and
 * what a click means (`onSelect`): the dashboard flips local state, a deeper screen like the
 * control panel routes back home. That keeps this component identical on both.
 */

export type SectionId = "make" | "goofs" | "usage" | "assets" | "library" | "settings";

export interface Account {
  name: string;
  login: string | null;
  avatar: string | null;
}

interface NavItem {
  id: SectionId;
  label: string;
  badge?: number;
}

const NAV: NavItem[] = [
  { id: "goofs", label: "Your goofs" },
  { id: "usage", label: "Usage" },
  { id: "assets", label: "Assets" },
  { id: "library", label: "Library" },
];

export function ShellChrome({
  account,
  goofCount,
  devPages,
  active,
  onSelect,
  children,
}: {
  account: Account;
  goofCount: number;
  devPages: boolean;
  /** Which nav item is lit. `null` when the screen belongs to none of them. */
  active: SectionId | null;
  /** A nav item (or the "make" CTA, or Settings from the account menu) was chosen. */
  onSelect: (id: SectionId) => void;
  children: ReactNode;
}) {
  const nav = NAV.map((item) =>
    item.id === "goofs" ? { ...item, badge: goofCount } : item
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-brand">Goofs Factory</div>

        <div className="topbar-right">
          {/* No token pill. "Goof tokens" is the future credit / monetization unit and will
              aggregate across vendors (LLM, TTS, later integrations) — it does not map 1:1
              to raw LLM tokens. Until monetization lands there is no honest number to put
              here. Daily spend is visible on the Usage panel for the streamer who wants it. */}
          <AccountMenu
            account={account}
            devPages={devPages}
            onSettings={() => onSelect("settings")}
          />
        </div>
      </header>

      <div className="shell-body">
        <nav className="sidebar" aria-label="Sections">
          <button
            type="button"
            className={active === "make" ? "make-cta on" : "make-cta"}
            aria-current={active === "make" ? "page" : undefined}
            onClick={() => onSelect("make")}
          >
            <span className="make-cta-plus" aria-hidden>
              +
            </span>
            Make a goof
          </button>

          {nav.map((item) => (
            <button
              key={item.id}
              type="button"
              className={active === item.id ? "navitem on" : "navitem"}
              aria-current={active === item.id ? "page" : undefined}
              onClick={() => onSelect(item.id)}
            >
              <span>{item.label}</span>
              {typeof item.badge === "number" && item.badge > 0 ? (
                <span className="navitem-badge">{item.badge}</span>
              ) : null}
            </button>
          ))}
        </nav>

        <main className="content">{children}</main>
      </div>
    </div>
  );
}

function AccountMenu({
  account,
  devPages,
  onSettings,
}: {
  account: Account;
  devPages: boolean;
  onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="accountmenu" ref={ref}>
      <button
        type="button"
        className="accountmenu-trigger"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        {account.avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="account-avatar" src={account.avatar} alt="" width={26} height={26} />
        ) : (
          <span className="account-avatar account-avatar-blank" aria-hidden />
        )}
        <span className="accountmenu-name">{account.name}</span>
        <span className="accountmenu-caret" aria-hidden>
          ▾
        </span>
      </button>

      {open ? (
        <div className="accountmenu-pop" role="menu">
          <div className="accountmenu-head">
            <strong>{account.name}</strong>
            {account.login ? (
              <span className="muted">twitch.tv/{account.login}</span>
            ) : null}
          </div>
          <button
            type="button"
            role="menuitem"
            className="accountmenu-row"
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            Settings <span className="tag-mock">soon</span>
          </button>
          {devPages ? (
            <a role="menuitem" className="accountmenu-row" href="/dev">
              Plumbing
            </a>
          ) : null}
          <form action="/api/auth/logout" method="post" className="accountmenu-row-form">
            <button type="submit" role="menuitem" className="accountmenu-row">
              Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
