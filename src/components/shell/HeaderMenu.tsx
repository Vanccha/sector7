"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MessageBadge } from "./CountBadge";
import { panelHref } from "./ExpandPanel";

type Props = { showAreas: boolean; isMainAdmin: boolean };

/** Masaüstü başlık menüsü: eski üst sekmelerin yerini alır. Ana sayfa panellerini doğrudan büyütülmüş açar. */
export function HeaderMenu({ showAreas, isMainAdmin }: Props) {
  const path = usePathname();
  const sp = useSearchParams();
  const ac = path === "/" ? sp.get("ac") : null;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(`${path}?${sp}`);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  // Gezinince kapan.
  const key = `${path}?${sp}`;
  if (seen !== key) {
    setSeen(key);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>(".hmenu__pop a")?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const link = (href: string, label: React.ReactNode, current: boolean) => (
    <Link
      prefetch={false}
      href={href}
      className="menu-sheet__link"
      aria-current={current ? "page" : undefined}
      onClick={() => setOpen(false)}
    >
      <span>{label}</span>
    </Link>
  );

  return (
    <div className="hmenu" ref={root}>
      <button
        ref={btn}
        type="button"
        className="btn-line hmenu__btn"
        aria-expanded={open}
        aria-controls="hmenu-pop"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
        </svg>
        Menü
        <MessageBadge />
      </button>
      {open && (
        <nav id="hmenu-pop" className="hmenu__pop" aria-label="Ana gezinme">
          {link("/", "Ana sayfa", path === "/" && !ac)}
          {link(panelHref("sema"), "Şema", ac === "sema")}
          {link(panelHref("ticketlar"), "Ticket'larım", ac === "ticketlar")}
          {link(
            panelHref("mesajlar"),
            <>
              Mesajlar
              <MessageBadge />
            </>,
            ac === "mesajlar",
          )}
          {showAreas && link("/alan", "Alanlarım", path.startsWith("/alan"))}
          {isMainAdmin && (
            <>
              <span className="hmenu__sep" aria-hidden="true" />
              {link("/yonetim", "Yönetim", path.startsWith("/yonetim"))}
            </>
          )}
          <span className="hmenu__sep" aria-hidden="true" />
          {link("/profil", "Profil", path.startsWith("/profil"))}
          {link("/bildirimler/tercihler", "Bildirim tercihleri", path.startsWith("/bildirimler/tercihler"))}
        </nav>
      )}
    </div>
  );
}
