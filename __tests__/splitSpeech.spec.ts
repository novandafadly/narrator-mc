import { describe, expect, test } from "@jest/globals";
import { splitForVideoAvatar } from "../src/features/videoAvatar/splitSpeech";

describe("splitForVideoAvatar", () => {
  test("keeps short sentences intact", () => {
    expect(splitForVideoAvatar("Halo, Bapak dan Ibu!")).toEqual(["Halo, Bapak dan Ibu!"]);
  });

  test("returns nothing for empty text", () => {
    expect(splitForVideoAvatar("   ")).toEqual([]);
  });

  test("splits a long sentence at commas with every chunk within the limit", () => {
    const text =
      "Selamat pagi Bapak dan Ibu yang saya hormati, hari ini kita akan belajar bersama tentang kecerdasan buatan, " +
      "bagaimana AI membantu pekerjaan di Direktorat Keuangan, dan apa saja peluang yang bisa kita manfaatkan bersama.";
    const chunks = splitForVideoAvatar(text, 80);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c) => expect(c.length).toBeLessThanOrEqual(100));
    expect(chunks.join(" ")).toBe(text);
    expect(chunks[0].endsWith(",")).toBe(true);
  });

  test("does not split decimal commas inside numbers", () => {
    const text =
      "Nilainya sekitar 1,5 juta rupiah per bulan dan itu sudah termasuk biaya server serta lisensi perangkat lunaknya";
    const chunks = splitForVideoAvatar(text, 80);
    expect(chunks.some((c) => c.includes("1,5 juta"))).toBe(true);
  });

  test("falls back to word boundaries when there is no punctuation", () => {
    const text = Array.from({ length: 40 }, (_, i) => `kata${i}`).join(" ");
    const chunks = splitForVideoAvatar(text, 60);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c) => expect(c.length).toBeLessThanOrEqual(75));
    expect(chunks.join(" ")).toBe(text);
  });

  test("merges a tiny trailing clause into the previous chunk", () => {
    const text =
      "Terima kasih atas pertanyaannya yang sangat menarik dan relevan dengan acara kita hari ini, ya.";
    const chunks = splitForVideoAvatar(text, 80);
    expect(chunks[chunks.length - 1].length).toBeGreaterThanOrEqual(15);
    expect(chunks.join(" ")).toBe(text);
  });
});
