"use client";
import { createContext, useCallback, useContext, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** Panel içeriği büyütülmüş (tam ekran) mi? Panel dışında (ör. eski tam sayfa) true döner. */
const ExpandedCtx = createContext(true);
export const useExpanded = () => useContext(ExpandedCtx);

/** Ana sayfadaki bir paneli açan adres: `/?ac=<id>`. Menü ve eski rotalar bunu kullanır. */
export const panelHref = (id: string) => `/?ac=${id}`;

type Props = {
  id: string;
  title: React.ReactNode;
  /** Başlığın yanındaki ek (ör. okunmamış rozeti). */
  aside?: React.ReactNode;
  /** Kapalıyken gösterilen özet. Verilmezse `children` iki durumda da gösterilir (useExpanded ile uyarlanır). */
  preview?: React.ReactNode;
  /** Büyütülünce gösterilen tam içerik. */
  full?: React.ReactNode;
  children?: React.ReactNode;
  /** Kapalıyken gövdenin herhangi bir yerine tıklamak büyütür (ör. şema). */
  clickToOpen?: boolean;
  className?: string;
};

/**
 * Ana sayfa paneli: tıklayınca tam ekrana büyür. Açık durum adreste (`?ac=id`) tutulur;
 * böylece tarayıcı geri tuşu paneli kapatır ve menüden doğrudan açılabilir.
 */
export function ExpandPanel({ id, title, aside, preview, full, children, clickToOpen = false, className = "" }: Props) {
  const sp = useSearchParams();
  const path = usePathname();
  const open = path === "/" && sp.get("ac") === id;
  const pushed = useRef(false);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const openBtn = useRef<HTMLButtonElement>(null);
  const titleId = `xp-${id}`;

  const doOpen = useCallback(() => {
    pushed.current = true;
    window.history.pushState(null, "", `/?ac=${id}`);
  }, [id]);

  const doClose = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", "/");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeBtn.current?.focus();
    const opener = openBtn.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") doClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
      opener?.focus({ preventScroll: true });
    };
  }, [open, doClose]);

  // Geri tuşuyla kapanınca bir sonraki kapatma history.back() yapmasın.
  useEffect(() => {
    if (!open) pushed.current = false;
  }, [open]);

  const body = open ? (full ?? children) : (preview ?? children);

  return (
    <>
      {open && <div className="xpanel-backdrop" onClick={doClose} aria-hidden="true" />}
      <section
        className={`cut-panel xpanel ${open ? "xpanel--open" : ""} ${className}`}
        aria-labelledby={titleId}
        role={open ? "dialog" : undefined}
        aria-modal={open ? true : undefined}
      >
        <header className="xpanel__head">
          <h2 className="panel-h xpanel__title" id={titleId}>
            {title}
            {aside}
          </h2>
          {open ? (
            <button ref={closeBtn} type="button" className="btn-line xpanel__btn" onClick={doClose}>
              Kapat
            </button>
          ) : (
            <button
              ref={openBtn}
              type="button"
              className="btn-line xpanel__btn"
              onClick={doOpen}
              aria-label={`${typeof title === "string" ? title : "Paneli"} büyüt`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Büyüt
            </button>
          )}
        </header>
        <ExpandedCtx.Provider value={open}>
          {clickToOpen && !open ? (
            <div className="xpanel__body xpanel__body--click" onClick={doOpen}>
              {body}
            </div>
          ) : (
            <div className="xpanel__body">{body}</div>
          )}
        </ExpandedCtx.Provider>
      </section>
    </>
  );
}
