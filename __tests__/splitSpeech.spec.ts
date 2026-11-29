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

describe("splitProgressive", () => {
  const { splitProgressive, nextChunkLimit } = require("../src/features/videoAvatar/splitSpeech");

  test("growth limit is bounded between 50 and 140 chars", () => {
    expect(nextChunkLimit(0)).toBe(140);
    expect(nextChunkLimit(10)).toBe(50);
    expect(nextChunkLimit(40)).toBe(88);
    expect(nextChunkLimit(200)).toBe(140);
  });

  test("a long sentence after a short opener starts with a short chunk and grows", () => {
    const text =
      "Untuk tim keuangan, AI bisa membantu merekonsiliasi transaksi, membaca dokumen invoice, " +
      "memprediksi arus kas, serta menyiapkan ringkasan laporan bulanan dengan lebih cepat dan konsisten.";
    const chunks: string[] = splitProgressive(text, 20); // previous chunk "Halo, Bapak dan Ibu!"
    expect(chunks.join(" ")).toBe(text);
    expect(chunks[0].length).toBeLessThanOrEqual(63); // 50 limit (+25% tail merge)
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].length).toBeLessThanOrEqual(Math.round(nextChunkLimit(chunks[i - 1].length) * 1.25));
    }
  });

  test("first sentence of an answer is not shortened further", () => {
    expect(splitProgressive("Halo, Bapak dan Ibu!", 0)).toEqual(["Halo, Bapak dan Ibu!"]);
  });
});
