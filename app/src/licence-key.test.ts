import { describe, expect, it } from "vitest";
import { LICENCE_PUBLIC_KEY, LICENCE_PUBLIC_KEY_BYTES } from "./licence-key";

describe("the licence public key", () => {
  it("is the wire form the publish proof reads: 32 bytes of base64url, no padding", () => {
    expect(LICENCE_PUBLIC_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(LICENCE_PUBLIC_KEY_BYTES).toHaveLength(32);
  });
});
