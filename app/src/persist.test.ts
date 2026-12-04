import { describe, expect, it } from "vitest";
import { SessionWriter, type AutoState } from "./persist";

describe("the autosave queue", () => {
  it("writes in the order it was asked, and says saved when the queue drains", async () => {
    const gate = Promise.withResolvers<void>();
    const written: (Uint8Array | null | undefined)[] = [];
    const states: AutoState[] = [];
    const writer = new SessionWriter(
      async (project) => {
        await gate.promise;
        written.push(project);
      },
      (state) => states.push(state),
    );

    const first = writer.enqueue(new Uint8Array([1]), []);
    const second = writer.enqueue(undefined, [{ op: "draw" }]);
    expect(writer.state).toBe("writing");

    gate.resolve();
    await Promise.all([first, second]);

    expect(written).toEqual([new Uint8Array([1]), undefined]);
    expect(states[0]).toBe("writing");
    expect(states.at(-1)).toBe("saved");
    expect(writer.savedAt).not.toBeNull();
  });

  it("carries on after a failed write and reports the failure", async () => {
    let attempts = 0;
    const writer = new SessionWriter(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("the disk is full");
    });

    await expect(writer.enqueue(undefined, [])).rejects.toThrow("the disk is full");
    expect(writer.state).toBe("error");

    await writer.enqueue(undefined, []);
    expect(attempts).toBe(2);
    expect(writer.state).toBe("saved");
  });

  it("does not mark itself saved while a later write is still queued", async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let index = 0;
    const states: AutoState[] = [];
    const writer = new SessionWriter(
      async () => {
        const gate = gates[index]!;
        index += 1;
        await gate.promise;
      },
      (state) => states.push(state),
    );

    const first = writer.enqueue(undefined, []);
    const second = writer.enqueue(undefined, []);
    gates[0]!.resolve();
    await first;
    expect(writer.state).toBe("writing");
    gates[1]!.resolve();
    await second;
    expect(writer.state).toBe("saved");
  });
});
