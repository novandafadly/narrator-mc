import faqData from "@/nara/faq.json";

export type FaqEntry = { id: string; questions: string[]; answer: string };

export const FAQ_ENTRIES: FaqEntry[] = faqData as FaqEntry[];

// Words that carry no meaning for matching (question words, fillers, pronouns, "Nara").
const STOPWORDS = new Set([
  "nara", "apa", "apakah", "itu", "ini", "yang", "dan", "atau", "di", "ke", "dari", "untuk",
  "dengan", "pada", "dalam", "akan", "sudah", "belum", "kamu", "anda", "saya", "kami", "kita",
  "aku", "dia", "bapak", "ibu", "dong", "sih", "ya", "yah", "nih", "deh", "kah", "lah", "tolong",
  "coba", "mau", "ingin", "boleh", "bisa", "tidak", "bagaimana", "kenapa", "mengapa", "nanti",
  "menurut", "kalau", "jika", "adalah", "ada", "juga", "saja", "aja", "lagi", "sekali", "banget",
  "kok", "gitu", "begitu", "tuh", "sama", "pak", "bu", "mbak", "mas", "kak", "the", "is",
]);

// Spoken and slang forms mapped to one word, so "gimana kerjaan kami digantiin AI" still matches.
const SYNONYMS: Record<string, string> = {
  gak: "tidak", nggak: "tidak", ngga: "tidak", enggak: "tidak", ga: "tidak", tak: "tidak",
  gimana: "bagaimana", apaan: "apa", lu: "kamu", kau: "kamu", engkau: "kamu",
  gantiin: "ganti", gantikan: "ganti", menggantikan: "ganti", diganti: "ganti", digantikan: "ganti",
  digantiin: "ganti", mengganti: "ganti", pengganti: "ganti",
  kerjaan: "pekerjaan", kerja: "pekerjaan", bekerja: "pekerjaan",
  bikin: "buat", membuat: "buat", dibuat: "buat", buatkan: "buat", bikinin: "buat", berpantun: "pantun",
  pake: "pakai", memakai: "pakai", menggunakan: "pakai", dipakai: "pakai", penggunaan: "pakai",
  akuntan: "akuntansi", finance: "keuangan", umurnya: "umur", usia: "umur",
  makasih: "terimakasih", trims: "terimakasih", thanks: "terimakasih",
  hai: "halo", hallo: "halo", hello: "halo", hi: "halo",
  belajar: "belajar", mempelajari: "belajar", pemula: "pemula",
  chat: "chatgpt", gpt: "chatgpt",
};

// Greetings are dropped when the question has other words ("Halo Nara, kamu siapa?").
const GREETINGS = new Set(["halo", "selamat", "pagi", "siang", "sore", "malam"]);

export function tokenize(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\ba\.i\.?/g, "ai")
    .replace(/terima\s+kasih/g, "terimakasih")
    .replace(/chat\s*gpt/g, "chatgpt")
    .replace(/[^a-z0-9\s]/g, " ");
  const out: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    if (!raw) continue;
    let word = SYNONYMS[raw] ?? raw;
    // Light suffix stripping for -nya / -lah / -kah ("pekerjaannya" -> "pekerjaan").
    if (!(raw in SYNONYMS) && word.length > 5) word = word.replace(/(nya|lah|kah)$/, "");
    word = SYNONYMS[word] ?? word;
    if (!STOPWORDS.has(word)) out.push(word);
  }
  const unique = Array.from(new Set(out));
  const content = unique.filter((w) => !GREETINGS.has(w));
  return content.length > 0 ? content : unique;
}

export type FaqMatch = { entry: FaqEntry; score: number; question: string };

/**
 * Finds the FAQ entry whose example question best matches `text`, or null when nothing is
 * close enough. Conservative on purpose: a wrong canned answer is worse than a slower live one.
 * Score is the Dice overlap of meaningful words; at least two words must match, except for a
 * one-word question that equals a one-word example ("kamu siapa" -> "siapa").
 */
export function matchFaq(
  text: string,
  entries: FaqEntry[] = FAQ_ENTRIES,
  threshold = 0.6,
): FaqMatch | null {
  const q = tokenize(text);
  if (q.length === 0) return null;
  let best: FaqMatch | null = null;
  for (const entry of entries) {
    for (const question of entry.questions) {
      const v = tokenize(question);
      if (v.length === 0) continue;
      const common = v.filter((w) => q.includes(w)).length;
      const singleExact = v.length === 1 && q.length === 1 && common === 1;
      if (common < 2 && !singleExact) continue;
      const score = (2 * common) / (q.length + v.length);
      if (score >= threshold && (!best || score > best.score)) {
        best = { entry, score, question };
      }
    }
  }
  return best;
}
