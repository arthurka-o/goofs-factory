"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  sub?: string;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/**
 * The only client component in the nav, and only because "which page am I on" is a fact
 * about the browser's URL. Everything else on these pages is static server-rendered content.
 */
export function DevNav({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();

  return (
    <nav className="dev-nav" aria-label="Plumbing">
      <Link href="/dev" className="dev-brand">
        <span className="dev-brand-mark" />
        <span>
          <strong>Plumbing</strong>
          <span className="dev-brand-sub">dev only · not a streamer surface</span>
        </span>
      </Link>

      {groups.map((group) => (
        <div className="dev-nav-group" key={group.title}>
          <h3>{group.title}</h3>
          <ul>
            {group.items.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className={pathname === item.href ? "dev-nav-on" : undefined}
                >
                  <span>{item.label}</span>
                  {item.sub ? <span className="dev-nav-sub">{item.sub}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <Link href="/" className="dev-nav-back">
        ← Back to the app
      </Link>
    </nav>
  );
}
