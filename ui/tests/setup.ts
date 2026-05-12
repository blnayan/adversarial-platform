import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  // Tests that mock fetch via vi.spyOn restore it themselves through
  // vi.restoreAllMocks(). We deliberately do NOT delete globalThis.fetch
  // here — that would prevent later vi.spyOn calls from finding the
  // property to spy on.
});
