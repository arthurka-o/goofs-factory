import { memo, type ReactNode } from "react";
import type { Tone } from "@goofs/goof-sdk/tokens";
import type {
  AvatarProps,
  BadgeProps,
  CardProps,
  ChatListProps,
  ImageProps,
  ListProps,
  TableProps,
} from "@goofs/goof-sdk/props";
import { colorVar } from "../tokens.js";
import { radiusVar, shadowVar, spaceVar, styleVars, toneVar } from "../utils.js";
import { useAsset } from "../hooks.js";

/** Raised surface with an optional accent bar. */
export function Card({
  padding = "lg",
  radius = "md",
  background = "surface",
  border = "border",
  shadow = "sm",
  accentBar = false,
  children,
}: CardProps): ReactNode {
  return (
    <div
      className="gf-card"
      style={styleVars({
        "--gf-card-padding": spaceVar(padding),
        "--gf-card-radius": radiusVar(radius),
        "--gf-card-bg": colorVar(background),
        "--gf-card-border": border === false ? "transparent" : colorVar(border),
        "--gf-card-shadow": shadowVar(shadow),
        "--gf-card-accent": accentBar === false ? "transparent" : colorVar(accentBar),
      })}
    >
      {children}
    </div>
  );
}

/** Small tag. */
export function Badge({ tone = "neutral", size = "sm", children }: BadgeProps): ReactNode {
  return (
    <span className="gf-badge" data-size={size} style={styleVars({ "--gf-badge-tone": toneVar(tone) })}>
      {children}
    </span>
  );
}

/** Manifest asset image. Bytes arrive over the bridge as a blob URL. */
export function Image({ asset, alt = "", fit = "contain", width, height, radius = "none", children }: ImageProps): ReactNode {
  const { status, url } = useAsset(asset);
  const ready = status === "ready" && url;
  return (
    <div
      className="gf-image"
      data-fit={fit}
      data-status={status}
      style={styleVars({
        "--gf-image-radius": radiusVar(radius),
        "--gf-image-width": typeof width === "number" ? width + "px" : width,
        "--gf-image-height": typeof height === "number" ? height + "px" : height,
      })}
    >
      {ready ? (
        <img className="gf-image-img" src={url} alt={alt} />
      ) : (
        <div className="gf-image-placeholder" aria-label={alt || undefined} />
      )}
      {children}
    </div>
  );
}

/** Circular identity. */
export function Avatar({
  asset,
  name,
  size = 96,
  speaking = false,
  ringColor = "accent",
  fallbackColor = "surface",
  children,
}: AvatarProps): ReactNode {
  const { status, url } = useAsset(asset ?? "");
  const initial = (name ?? "").trim().slice(0, 1).toUpperCase();
  return (
    <div
      className="gf-avatar"
      data-speaking={speaking ? "1" : "0"}
      style={styleVars({
        "--gf-avatar-size": size + "px",
        "--gf-avatar-ring": colorVar(ringColor),
        "--gf-avatar-fallback": colorVar(fallbackColor),
      })}
    >
      {status === "ready" && url ? (
        <img className="gf-avatar-img" src={url} alt={name ?? ""} />
      ) : (
        <span className="gf-avatar-initial">{initial}</span>
      )}
      {children}
    </div>
  );
}

interface ChatRowProps {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly badge?: string;
  readonly at?: number;
  readonly tone?: Tone;
  readonly dense: boolean;
}

const ChatRow = memo(function ChatRow({ id, author, body, badge, at, tone, dense }: ChatRowProps): ReactNode {
  return (
    <li className="gf-chat-row" data-dense={dense ? "1" : "0"} style={styleVars({ "--gf-chat-tone": tone ? toneVar(tone) : undefined })}>
      {badge ? <span className="gf-chat-badge">{badge}</span> : null}
      <span className="gf-chat-author">{author}</span>
      <span className="gf-chat-body">{body}</span>
      {at === undefined ? null : <span className="gf-chat-at">{new Date(at).toISOString().slice(11, 16)}</span>}
      <span className="gf-chat-id" hidden>
        {id}
      </span>
    </li>
  );
});

/** Chat tail. Only the changed rows re-render. */
export function ChatList({ messages, max = 8, dense = false, empty, children }: ChatListProps): ReactNode {
  const rows = messages.slice(Math.max(0, messages.length - max));
  if (rows.length === 0) {
    return <div className="gf-chat-empty">{empty ?? null}</div>;
  }
  return (
    <ul className="gf-chat-list">
      {rows.map((message) => (
        <ChatRow
          key={message.id}
          id={message.id}
          author={message.author}
          body={message.body}
          badge={message.badge}
          at={message.at}
          tone={message.tone}
          dense={dense}
        />
      ))}
      {children}
    </ul>
  );
}

/** Vertical list of rows. */
export function List({ items, dense = false, empty, maxItems = 100, children }: ListProps): ReactNode {
  const rows = items.slice(0, Math.max(0, maxItems));
  if (rows.length === 0) {
    return <div className="gf-list-empty">{empty ?? null}</div>;
  }
  return (
    <ul className="gf-list" data-dense={dense ? "1" : "0"}>
      {rows.map((item) => (
        <li className="gf-list-row" key={item.key} style={styleVars({ "--gf-list-tone": item.tone ? toneVar(item.tone) : undefined })}>
          {item.leading ? <span className="gf-list-leading">{item.leading}</span> : null}
          <span className="gf-list-text">
            <span className="gf-list-title">{item.title}</span>
            {item.subtitle ? <span className="gf-list-subtitle">{item.subtitle}</span> : null}
          </span>
          {item.trailing ? <span className="gf-list-trailing">{item.trailing}</span> : null}
        </li>
      ))}
      {children}
    </ul>
  );
}

/** Tabular rows. Columns above 16 and rows above 200 are cut off. */
export function Table({ columns, rows, empty, maxRows = 50, children }: TableProps): ReactNode {
  const visibleColumns = columns.slice(0, 16);
  const visibleRows = rows.slice(0, Math.max(0, Math.min(maxRows, 200)));
  if (visibleRows.length === 0) {
    return <div className="gf-table-empty">{empty ?? null}</div>;
  }
  return (
    <div className="gf-table-wrap">
      <table className="gf-table">
        <thead>
          <tr>
            {visibleColumns.map((column) => (
              <th key={column.key} data-align={column.align ?? "left"} style={styleVars({ "--gf-table-column-width": typeof column.width === "number" ? column.width + "px" : column.width })}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row) => (
            <tr key={row.key}>
              {visibleColumns.map((column) => (
                <td key={column.key} data-align={column.align ?? "left"}>
                  {row.cells[column.key] ?? null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {children}
    </div>
  );
}
