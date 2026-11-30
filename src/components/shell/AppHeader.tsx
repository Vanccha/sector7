import Link from "next/link";
import { Suspense } from "react";
import type { Actor } from "@/lib/contracts/actor";
import { rolesOf, ROLE_LABELS } from "@/lib/contracts/actor";
import type { SprintView } from "@/lib/current-sprint";
import { BellLink } from "./BellLink";
import { InstallButton } from "@/components/pwa/InstallButton";
import { BottomNav } from "./BottomNav";
import { Brand } from "./Brand";
import { HeaderMenu } from "./HeaderMenu";
import { SignOutButton } from "./SignOutButton";
import { SprintStatus } from "./SprintStatus";

/** Uygulama başlığı + mobil alt sekme çubuğu. Masaüstünde "Menü" açılır listesi, ≤ 720px'te alt çubuk. */
export function AppHeader({ actor, sprint }: { actor: Actor; sprint: SprintView | null }) {
  const roles = rolesOf(actor)
    .map((r) => ROLE_LABELS[r])
    .join("\u2002·\u2002");
  const showAreas = actor.isMainAdmin || actor.managedAreaIds.length > 0;
  return (
    <>
      <header className="app-header">
        <div className="app-header__top">
          <Brand />
          <div className="app-header__user">
            <Suspense>
              <HeaderMenu showAreas={showAreas} isMainAdmin={actor.isMainAdmin} />
            </Suspense>
            <InstallButton variant="header" />
            <BellLink />
            <Link
              prefetch={false}
              href="/profil"
              className="app-header__who"
              style={{ color: "inherit", textDecoration: "none", minHeight: 44, justifyContent: "center" }}
              aria-label={`Profil: ${actor.name}`}
            >
              <span style={{ fontWeight: 600 }}>{actor.name}</span>
              <small>{roles}</small>
            </Link>
            <SignOutButton />
          </div>
        </div>
        <SprintStatus sprint={sprint} />
      </header>
      <Suspense>
        <BottomNav name={actor.name} roles={roles} showAreas={showAreas} isMainAdmin={actor.isMainAdmin} />
      </Suspense>
    </>
  );
}
