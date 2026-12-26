import type { ReactNode } from "react";
import { matchPath, useLocation } from "react-router";

import { useActor, useActorSettled, useCan } from "../auth/actorContext";
import { roleLabel } from "../domain/roles";
import { SignInLine } from "../auth/SignInLine";
import { SignOutButton } from "../auth/SignOutButton";
import { useReadAgainAfterSend } from "../capture/afterSend";
import { OutboxIndicator } from "../capture/OutboxIndicator";
import { useBranding } from "../theme/themeContext";
import { AppShell } from "../ui/AppShell";
import { BrandMark } from "../ui/BrandMark";
import { DriverShell } from "../ui/DriverShell";
import { DevBar } from "./DevBar";
import { navGroupsFor, navItemsFor } from "./navigation";
import "./shell.css";

const PLATFORM = "Fleet tyre platform";

export function Chrome({ children }: { children: ReactNode }) {
  useReadAgainAfterSend();
  const settled = useActorSettled();
  const manager = useCan("ViewFleet");
  const actor = useActor();
  const { branding } = useBranding();
  const { pathname } = useLocation();

  const actorLine = actor ? `${actor.displayName} · ${roleLabel(actor.role)}` : undefined;
  const mark = { name: branding.displayName, logoUrl: branding.logoUrl, onBrand: true };
  const outbox = <OutboxIndicator />;

  if (settled && manager) {
    return (
      <AppShell
        nav={navGroupsFor(actor?.capabilities ?? [])}
        brand={<BrandMark {...mark} subtitle={PLATFORM} />}
        actor={actorLine}
        signOut={<SignOutButton />}
        outbox={outbox}
        signIn={<SignInLine />}
        devBar={<DevBar />}
      >
        {children}
      </AppShell>
    );
  }
  const driverNav = navItemsFor(actor?.capabilities ?? []).filter(
    (item) => matchPath(item.to, pathname) === null,
  );
  return (
    <DriverShell
      brand={<BrandMark {...mark} showName={false} size="sm" aria-hidden="true" />}
      barTitle={branding.displayName}
      barSubtitle={PLATFORM}
      actor={actorLine}
      signOut={<SignOutButton size="glove" />}
      nav={driverNav}
      outbox={outbox}
      signIn={<SignInLine />}
      devBar={<DevBar />}
    >
      {children}
    </DriverShell>
  );
}
