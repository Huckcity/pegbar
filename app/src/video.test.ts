import { describe, expect, it } from "vitest";
import { crc32, unpremultiply, zipStored } from "./video";
import { videoSupportReason } from "./video-support";

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8);
}

function u32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0)
  );
}

const encoder = new TextEncoder();

describe("the video import's zip", () => {
  it("writes a readable stored zip with one entry per frame", () => {
    const one = encoder.encode("first png");
    const two = encoder.encode("second png, longer");
    const zip = zipStored([
      { name: "frame_0001.png", data: one },
      { name: "frame_0002.png", data: two },
    ]);
    expect(u32(zip, 0)).toBe(0x04034b50);
    const eocd = zip.length - 22;
    expect(u32(zip, eocd)).toBe(0x06054b50);
    expect(u16(zip, eocd + 8)).toBe(2);
    expect(u16(zip, eocd + 10)).toBe(2);
    const central = u32(zip, eocd + 16);
    const centralSize = u32(zip, eocd + 12);
    expect(central + centralSize).toBe(eocd);

    const names: string[] = [];
    const datas: string[] = [];
    let at = central;
    for (let index = 0; index < 2; index += 1) {
      expect(u32(zip, at)).toBe(0x02014b50);
      const size = u32(zip, at + 20);
      const nameLength = u16(zip, at + 28);
      const extraLength = u16(zip, at + 30);
      const commentLength = u16(zip, at + 32);
      const local = u32(zip, at + 42);
      const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
      expect(size).toBe(index === 0 ? one.length : two.length);
      expect(u32(zip, at + 16)).toBe(crc32(index === 0 ? one : two));
      expect(u32(zip, local)).toBe(0x04034b50);
      const localName = u16(zip, local + 26);
      const localExtra = u16(zip, local + 28);
      expect(u16(zip, local + 8)).toBe(0);
      expect(u32(zip, local + 18)).toBe(size);
      expect(u32(zip, local + 22)).toBe(size);
      const dataAt = local + 30 + localName + localExtra;
      datas.push(new TextDecoder().decode(zip.subarray(dataAt, dataAt + size)));
      names.push(name);
      at += 46 + nameLength + extraLength + commentLength;
    }
    expect(names).toEqual(["frame_0001.png", "frame_0002.png"]);
    expect(datas).toEqual(["first png", "second png, longer"]);
  });

  it("uses the standard CRC-32", () => {
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe("the WebM colour stream", () => {
  it("turns the engine's premultiplied pixels back into straight colour", () => {
    const pixels = Uint8Array.of(
      128, 64, 32, 128, // half transparent: the colour doubles.
      10, 20, 30, 255, // opaque: unchanged.
      200, 100, 50, 0, // clear: the colour is not encoded.
    );
    const straight = unpremultiply(pixels);
    expect([...straight]).toEqual([
      255, 128, 64, 128, 10, 20, 30, 255, 0, 0, 0, 0,
    ]);
  });
});

describe("the video format sentence", () => {
  it("names AAC when the browser has it", () => {
    const text = videoSupportReason(true, "avc1", true, "vp09", true);
    expect(text).toMatch(/MP4: H\.264 with AAC/);
    expect(text).toMatch(/WebM: VP9 with an alpha/);
  });

  it("still offers MP4, with Opus, when only AAC is missing", () => {
    const text = videoSupportReason(true, "avc1", false, "vp09", true);
    expect(text).toMatch(/MP4: H\.264 with Opus sound/);
    expect(text).toMatch(/no AAC encoder/);
  });

  it("says a silent film does not need the audio encoders", () => {
    expect(videoSupportReason(false, "avc1", false, "vp09", false)).toMatch(/no sound yet/);
  });

  it("says why WebM is missing when Opus or VP9 is", () => {
    expect(videoSupportReason(true, "avc1", true, "vp09", false)).toMatch(
      /WebM needs an Opus encoder/,
    );
    expect(videoSupportReason(true, "avc1", true, null, true)).toMatch(/VP9/);
  });

  it("names the missing H.264 or both video encoders", () => {
    expect(videoSupportReason(true, null, true, "vp09", true)).toMatch(/H\.264/);
    const neither = videoSupportReason(true, null, true, null, true);
    expect(neither).toMatch(/H\.264/);
    expect(neither).toMatch(/VP9/);
  });
});
