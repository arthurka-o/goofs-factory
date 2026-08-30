"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The app shell: a functional top bar, then a two-column body — nav on the left, the active
 * section on the right. Section bodies are passed in as pre-rendered nodes (some are Server
 * Components) and this only decides which one is shown.
 *
 * Deliberately not routed. The sections are one screen a streamer moves around in, and the
 * dashboard has nothing worth a deep link yet; when it does, these become real routes under a
 * shared layout and this component becomes that layout.
 */

export type SectionId = "make" | "goofs" | "usage" | "library" | "settings";

interface NavItem {
  id: SectionId;
  label: string;
  badge?: number;
}

const NAV: NavItem[] = [
  { id: "goofs", label: "Your goofs" },
  { id: "usage", label: "Usage" },
  { id: "library", label: "Library" },
];

export function DashboardShell({
  account,
  tokensLeft,
  goofCount,
  devPages,
  sections,
}: {
  account: { name: string; login: string | null; avatar: string | null };
  tokensLeft: number;
  goofCount: number;
  devPages: boolean;
  sections: Record<SectionId, ReactNode>;
}) {
  const [active, setActive] = useState<SectionId>("make");
  const nav = NAV.map((item) =>
    item.id === "goofs" ? { ...item, badge: goofCount } : item
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-brand">Goofs Factory</div>

        <div className="topbar-right">
          <span className="token-pill" title="Placeholder — billing is not wired up yet">
            <span className="token-coin" aria-hidden>
              ◈
            </span>
            {tokensLeft.toLocaleString()}
            <span className="muted">tokens</span>
          </span>

          <AccountMenu
            account={account}
            devPages={devPages}
            onSettings={() => setActive("settings")}
          />
        </div>
      </header>

      <div className="shell-body">
        <nav className="sidebar" aria-label="Sections">
          <button
            type="button"
            className={active === "make" ? "make-cta on" : "make-cta"}
            aria-current={active === "make" ? "page" : undefined}
            onClick={() => setActive("make")}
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
              onClick={() => setActive(item.id)}
            >
              <span>{item.label}</span>
              {typeof item.badge === "number" && item.badge > 0 ? (
                <span className="navitem-badge">{item.badge}</span>
              ) : null}
            </button>
          ))}
        </nav>

        <main className="content">{sections[active]}</main>
      </div>
    </div>
  );
}

function AccountMenu({
  account,
  devPages,
  onSettings,
}: {
  account: { name: string; login: string | null; avatar: string | null };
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
