import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { ActorContext } from "./actorContext";
import { RequireCapability } from "./RequireCapability";
import { LOADING_ACTOR, signedInAs } from "../test/fixtures";

describe("RequireCapability", () => {
  it("renders its children when the actor holds the capability", () => {
    render(
      <ActorContext.Provider value={signedInAs({ capabilities: ["ManageAssets"] })}>
        <RequireCapability capability="ManageAssets">
          <p>asset tools</p>
        </RequireCapability>
      </ActorContext.Provider>,
    );
    expect(screen.getByText("asset tools")).toBeDefined();
  });

  it("renders nothing when the actor does not", () => {
    render(
      <ActorContext.Provider value={signedInAs({ capabilities: ["CaptureInspection"] })}>
        <RequireCapability capability="ManageAssets">
          <p>asset tools</p>
        </RequireCapability>
      </ActorContext.Provider>,
    );
    expect(screen.queryByText("asset tools")).toBeNull();
  });

  it("renders nothing while the actor is still unknown", () => {
    render(
      <ActorContext.Provider value={LOADING_ACTOR}>
        <RequireCapability capability="ManageAssets">
          <p>asset tools</p>
        </RequireCapability>
      </ActorContext.Provider>,
    );
    expect(screen.queryByText("asset tools")).toBeNull();
  });
});
