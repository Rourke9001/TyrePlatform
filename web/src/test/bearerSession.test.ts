import { expect, it } from "vitest";

import { authConfigured, bearerMode } from "../api/token";
import { bearerSession } from "./bearerSession";

it("plants a bearer session", () => {
  bearerSession();
  expect(bearerMode()).toBe(true);
  expect(authConfigured()).toBe(true);
});

it("leaves none of it for the next test", () => {
  expect(window.localStorage).toHaveLength(0);
  expect(authConfigured()).toBe(false);
});
