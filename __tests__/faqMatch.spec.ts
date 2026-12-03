import { describe, expect, test } from "@jest/globals";
import { FAQ_ENTRIES, matchFaq, tokenize } from "../src/features/faq/faqMatch";

const id = (text: string) => matchFaq(text)?.entry.id ?? null;

describe("matchFaq", () => {
  test("every example question matches its own entry", () => {
    for (const entry of FAQ_ENTRIES) {
      for (const q of entry.questions) {
        expect([q, id(q)]).toEqual([q, entry.id]);
      }
    }
  });

  test("matches natural spoken variations", () => {
    expect(id("Nara, menurut kamu apakah AI nanti akan menggantikan pekerjaan kami di akuntansi?")).toBe("gantikan");
    expect(id("Kerjaan kami bakal digantiin AI gak sih?")).toBe("gantikan");
    expect(id("Halo Nara, kamu itu siapa sih?")).toBe("siapa");
    expect(id("Nara, kamu manusia ya?")).toBe("manusia");
    expect(id("Nara bisa bikinin pantun nggak?")).toBe("pantun");
    expect(id("Apa itu A.I.?")).toBe("apa_itu_ai");
    expect(id("Terima kasih ya Nara")).toBe("terima_kasih");
    expect(id("Prompt engineering itu apa sih?")).toBe("prompt");
  });

  test("leaves unrelated or event-specific questions to the live answer", () => {
    expect(id("Berapa ibukota Australia?")).toBeNull();
    expect(id("Apa itu blockchain?")).toBeNull();
    expect(id("Siapa pembicara sesi berikutnya?")).toBeNull();
    expect(id("Kenapa AI penting untuk perusahaan pupuk?")).toBeNull();
    expect(id("Berapa laba Pupuk Indonesia tahun ini?")).toBeNull();
    expect(id("")).toBeNull();
  });

  test("tokenize maps slang and drops filler words", () => {
    expect(tokenize("Gimana kerjaannya, digantiin AI ga?")).toEqual(["pekerjaan", "ganti", "ai"]);
  });

  test("FAQ answers start with an emotion tag and stay short", () => {
    for (const entry of FAQ_ENTRIES) {
      expect(entry.answer).toMatch(/^\[(neutral|happy|relaxed|surprised|shy)\] /);
      expect(entry.answer.length).toBeLessThan(330);
    }
  });
});
