import { useQueryClient } from "@tanstack/react-query";
import { Component, createRef, type ReactNode } from "react";
import { useLocation, useMatch } from "react-router";

import { bounded } from "../api/deadline";
import { readAnew } from "../api/readAnew";
import { useActor } from "../auth/actorContext";
import { refetchLoadedCaptureContexts } from "../capture/captureContext";
import { ErrorDiscard } from "../capture/ErrorDiscard";
import { useStorageFaults, type StorageFaults } from "../capture/storageFaults";
import { refreshDriverHome } from "../driver/driver.data";
import { Button } from "../ui/Button";
import { focusRegion } from "../ui/focusRegion";
import { notShown } from "./notShown";
import "./shell.css";

interface BoundaryProps {
  resetKey: string;
  route: "capture" | "home" | "office";
  storage: StorageFaults;
  refresh: () => Promise<void>;
  reload: () => void;
  children: ReactNode;
}

interface BoundaryState {
  failed: boolean;
  resetKey: string;
  retries: number;
  busy: boolean;
}

function readingsLine(storage: StorageFaults): string | null {
  if (storage.unsavedWrite) {
    return "This phone was not saving reliably, so the last readings you entered may be missing. Check each position after you try again.";
  }
  return storage.cannotStart ? null : "Readings already entered are kept on this phone.";
}

class Boundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = {
    failed: false,
    resetKey: this.props.resetKey,
    retries: 0,
    busy: false,
  };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.resetKey === state.resetKey
      ? null
      : { failed: false, resetKey: props.resetKey, retries: 0, busy: false };
  }

  private attempt = 0;

  private readonly frame = createRef<HTMLDivElement>();

  private refocus: HTMLElement | null = null;

  componentDidUpdate(): void {
    const main = this.refocus;
    this.refocus = null;
    if (main === null || this.state.failed) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected) return;
    focusRegion(main);
  }

  private recover(retries: number): void {
    this.refocus = this.frame.current?.closest("main") ?? null;
    this.attempt += 1;
    this.setState({ failed: false, busy: false, retries });
  }

  private readonly discarded = (): void => this.recover(0);

  private readonly retry = (): void => {
    const { route, refresh, reload } = this.props;
    const inOffice = route === "office";
    if (!inOffice && this.state.retries === 0) {
      this.recover(1);
      return;
    }
    this.attempt += 1;
    const attempt = this.attempt;
    const at = this.state.resetKey;
    const ifStillHere = (then: () => void) => () => {
      if (attempt === this.attempt && this.state.resetKey === at) then();
    };
    this.setState({ busy: true });
    if (inOffice) {
      void bounded(readAnew(window.location.href), "the app").then(
        ifStillHere(reload),
        ifStillHere(() => this.recover(0)),
      );
      return;
    }
    void bounded(refresh(), "refresh")
      .catch(() => undefined)
      .then(ifStillHere(() => this.recover(this.state.retries + 1)));
  };

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { route, storage } = this.props;
    const escalated = route !== "office" && this.state.retries > 0;
    const readings = route === "capture" ? readingsLine(storage) : null;
    return (
      <div ref={this.frame} className="route-error">
        <div className="route-error__words" role="alert">
          <p className="route-error__lead">{notShown(escalated)}</p>
          {escalated && <p>Try again fetches a fresh copy first. Find signal if you can.</p>}
          {readings !== null && <p>{readings}</p>}
        </div>
        <Button
          variant={escalated ? "primary" : "secondary"}
          size={route !== "office" ? "glove" : "md"}
          block={escalated}
          loading={this.state.busy}
          onClick={this.retry}
        >
          {this.state.busy ? "Trying again…" : "Try again"}
        </Button>
        {escalated && route === "capture" && <ErrorDiscard onDiscarded={this.discarded} />}
      </div>
    );
  }
}

export function RouteErrorBoundary({
  children,
  reload = () => window.location.reload(),
}: {
  children: ReactNode;
  reload?: () => void;
}) {
  const { key } = useLocation();
  const onCapture = useMatch("/capture/:vehicleId") !== null;
  const onDriverHome = useMatch("/my") !== null;
  const route = onCapture ? "capture" : onDriverHome ? "home" : "office";
  const storage = useStorageFaults();
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  const refresh = () =>
    route === "capture"
      ? refetchLoadedCaptureContexts(client, timeZone)
      : refreshDriverHome(client);
  return (
    <Boundary resetKey={key} route={route} storage={storage} refresh={refresh} reload={reload}>
      {children}
    </Boundary>
  );
}
