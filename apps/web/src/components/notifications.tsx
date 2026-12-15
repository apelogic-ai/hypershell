"use client";

import Link from "@/components/link.tsx";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import styles from "./notifications.module.css";

export type NotificationTone = "success" | "info" | "warning" | "error";

export type NotificationAction =
  | { label: string; onClick(): void }
  | { label: string; href: string; external?: boolean };

export interface NotificationInput {
  id?: string;
  tone: NotificationTone;
  title: string;
  detail?: string;
  action?: NotificationAction;
  duration?: number | null;
}

interface Notification extends NotificationInput {
  id: string;
  duration: number | null;
  remember: boolean;
}

interface NotificationsApi {
  notify(input: NotificationInput): string;
  dismiss(id: string): void;
  clearAll(): void;
}

export const NOTIFICATIONS_READ_KEY = "hypershell-notifications-read";
const READ_LIMIT = 200;
const READ_DAYS = 14;
const VISIBLE = 3;

function durationFor(input: NotificationInput): number | null {
  if (input.duration !== undefined) return input.duration;
  if (input.tone === "error") return null;
  const base = input.tone === "warning" ? 10_000 : 6_000;
  return input.action ? Math.max(base, 10_000) : base;
}

function readIds(): Record<string, number> {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(NOTIFICATIONS_READ_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const now = Date.now();
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .filter((entry): entry is [string, number] =>
        typeof entry[1] === "number" && now - entry[1] < READ_DAYS * 86_400_000));
  } catch {
    return {};
  }
}

function rememberRead(ids: readonly string[]): void {
  if (ids.length === 0) return;
  try {
    const now = Date.now();
    const kept = Object.entries({ ...readIds(), ...Object.fromEntries(ids.map((id) => [id, now])) })
      .filter(([, at]) => typeof at === "number" && now - at < READ_DAYS * 86_400_000)
      .sort(([, left], [, right]) => right - left)
      .slice(0, READ_LIMIT);
    globalThis.localStorage?.setItem(NOTIFICATIONS_READ_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // The toast still closes when browser storage is unavailable.
  }
}

const NotificationsContext = createContext<NotificationsApi | undefined>(undefined);

export function useNotifications(): NotificationsApi {
  const api = useContext(NotificationsContext);
  if (!api) throw new Error("Notifications are unavailable.");
  return api;
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<readonly Notification[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    const update = () => setHidden(globalThis.document?.visibilityState === "hidden");
    globalThis.document?.addEventListener("visibilitychange", update);
    return () => globalThis.document?.removeEventListener("visibilitychange", update);
  }, []);

  const dismiss = useCallback((id: string) => {
    const item = itemsRef.current.find((candidate) => candidate.id === id);
    if (item?.remember) rememberRead([id]);
    setItems((current) => current.filter((candidate) => candidate.id !== id));
  }, []);

  const notify = useCallback((input: NotificationInput) => {
    const id = input.id ?? `notification-${Math.random().toString(36).slice(2)}`;
    if (input.id && Object.hasOwn(readIds(), input.id)) return id;
    const item: Notification = { ...input, id, duration: durationFor(input), remember: input.id !== undefined };
    setItems((current) => current.some((candidate) => candidate.id === id) ? current : [...current, item]);
    return id;
  }, []);

  const clearAll = useCallback(() => {
    rememberRead(itemsRef.current.filter((item) => item.remember).map((item) => item.id));
    setItems([]);
    setExpanded(false);
  }, []);

  const api = useMemo(() => ({ notify, dismiss, clearAll }), [notify, dismiss, clearAll]);
  const shown = expanded ? items : items.slice(-VISIBLE);
  const more = items.length - shown.length;
  const paused = hovered || focused || hidden;

  return (
    <NotificationsContext.Provider value={api}>
      {children}
      <section
        aria-label="Notifications"
        className={styles.region}
        data-notifications=""
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
        }}
        onFocus={() => setFocused(true)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        role="region"
      >
        {items.length > 1 ? (
          <div className={styles.controls}>
            {more > 0 ? (
              <button className={styles.pill} onClick={() => setExpanded(true)} type="button">+{more} more</button>
            ) : null}
            <button className={styles.pill} onClick={clearAll} type="button">Clear all</button>
          </div>
        ) : null}
        <div className={styles.stack}>
          {shown.map((item) => (
            <Toast item={item} key={item.id} onClose={() => dismiss(item.id)} paused={paused} />
          ))}
        </div>
      </section>
    </NotificationsContext.Provider>
  );
}

function Toast({ item, onClose, paused }: { item: Notification; onClose(): void; paused: boolean }) {
  const remaining = useRef(item.duration);

  useEffect(() => {
    if (remaining.current === null || paused) return undefined;
    const started = Date.now();
    const timer = setTimeout(onClose, remaining.current);
    return () => {
      clearTimeout(timer);
      if (remaining.current !== null) {
        remaining.current = Math.max(0, remaining.current - (Date.now() - started));
      }
    };
  }, [onClose, paused]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  };
  const error = item.tone === "error";

  return (
    <div
      aria-atomic="true"
      aria-live={error ? "assertive" : "polite"}
      className={`${styles.toast} ${styles[item.tone]}`}
      data-tone={item.tone}
      onKeyDown={onKeyDown}
      role={error ? "alert" : "status"}
    >
      <ToneIcon tone={item.tone} />
      <div className={styles.body}>
        <strong className={styles.title}>{item.title}</strong>
        {item.detail ? <span className={styles.detail}>{item.detail}</span> : null}
        {item.action ? <ToastAction action={item.action} onClose={onClose} /> : null}
      </div>
      <button aria-label="Close notification" className={styles.close} onClick={onClose} type="button">
        <svg aria-hidden="true" height="12" viewBox="0 0 12 12" width="12">
          <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
        </svg>
      </button>
      {item.duration !== null ? (
        <span
          aria-hidden="true"
          className={styles.progress}
          data-paused={paused ? "" : undefined}
          style={{ "--toast-duration": `${item.duration}ms` } as CSSProperties}
        />
      ) : null}
    </div>
  );
}

function ToastAction({ action, onClose }: { action: NotificationAction; onClose(): void }) {
  if ("href" in action) {
    if (action.external) {
      return (
        <a className={styles.action} href={action.href} onClick={onClose} rel="noreferrer" target="_blank">
          {action.label}
        </a>
      );
    }
    return <Link className={styles.action} href={action.href} onClick={onClose}>{action.label}</Link>;
  }
  return (
    <button className={styles.action} onClick={() => { action.onClick(); onClose(); }} type="button">
      {action.label}
    </button>
  );
}

function ToneIcon({ tone }: { tone: NotificationTone }) {
  const common = {
    "aria-hidden": true,
    className: styles.icon,
    fill: "none",
    height: 16,
    stroke: "currentColor",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    strokeWidth: 1.6,
    viewBox: "0 0 16 16",
    width: 16,
  };
  if (tone === "warning") {
    return <svg {...common}><path d="M8 2.2 14.3 13.2H1.7L8 2.2Z" /><path d="M8 6.6v3" /><path d="M8 11.4v.1" /></svg>;
  }
  if (tone === "success") {
    return <svg {...common}><circle cx="8" cy="8" r="6.2" /><path d="m5.3 8.2 1.9 1.9 3.6-3.8" /></svg>;
  }
  if (tone === "error") {
    return <svg {...common}><circle cx="8" cy="8" r="6.2" /><path d="M8 4.8v3.8" /><path d="M8 10.9v.1" /></svg>;
  }
  return <svg {...common}><circle cx="8" cy="8" r="6.2" /><path d="M8 7.4v3.6" /><path d="M8 5.1v.1" /></svg>;
}
