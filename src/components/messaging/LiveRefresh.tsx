"use client";
import { useDebouncedRefresh } from "@/components/plan/useLiveRefresh";

/** Mesaj olaylarında / yeniden bağlanınca sunucu verisini yeniler (debounce, gizli sekmede bekler). */
export function LiveRefresh() {
  useDebouncedRefresh((e) => e.kind === "message" || e.kind === "ready");
  return null;
}
