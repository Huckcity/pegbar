import { describe, expect, it } from "vitest";
import { REOPEN_LIMIT_BYTES, REOPEN_WARN_BYTES, openedShortNotice, roomNotice } from "./room";

describe("the room a film has left", () => {
  it("says nothing while a film is well inside what reopens whole", () => {
    expect(roomNotice(0)).toBeNull();
    expect(roomNotice(REOPEN_WARN_BYTES - 1)).toBeNull();
    expect(roomNotice(Number.NaN)).toBeNull();
  });

  it("speaks up at three quarters of the limit, with the size held", () => {
    expect(REOPEN_WARN_BYTES).toBe(REOPEN_LIMIT_BYTES * 0.75);
    const notice = roomNotice(REOPEN_WARN_BYTES);
    expect(notice).toContain("1.5 GB of drawings");
    expect(notice).toContain("Save now");
  });

  it("still speaks up past the limit", () => {
    expect(roomNotice(REOPEN_LIMIT_BYTES * 1.2)).toContain("2.4 GB");
  });
});

describe("a film that opened short", () => {
  it("says nothing when the film opened whole", () => {
    expect(openedShortNotice([])).toBeNull();
  });

  it("names the one part left out and tells the person to keep the file", () => {
    const notice = openedShortNotice(["drawing A12 was left out"]);
    expect(notice).toContain("one part left out (drawing A12 was left out)");
    expect(notice).toContain("keep it");
  });

  it("counts the parts when there are several and quotes the first", () => {
    const notice = openedShortNotice(["sound 3 is listed but missing", "drawing B was left out"]);
    expect(notice).toContain("2 parts left out (sound 3 is listed but missing, and more)");
  });
});
