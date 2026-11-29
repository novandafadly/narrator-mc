import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * Where the GPU pod registers its current Video Avatar URL, so the operator page connects
 * automatically even after the pod moves to another machine (new proxy URL).
 * Kept in memory and mirrored to a small file so an app restart does not forget it;
 * the pod also re-registers periodically.
 */
export type Registration = { url: string; updatedAt: number };

const FILE = process.env.DITTO_REGISTRY_FILE || path.join(os.tmpdir(), "nara-ditto-url.json");
let current: Registration | null = null;

export function isValidServerUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 300) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** Constant-time token check; registration is disabled when no token is configured. */
export function tokenMatches(expected: string | undefined, header: string | undefined): boolean {
  if (!expected) return false;
  const given = (header || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function getRegistration(): Registration | null {
  if (current) return current;
  try {
    const data = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (isValidServerUrl(data?.url)) {
      current = { url: data.url, updatedAt: Number(data.updatedAt) || 0 };
    }
  } catch {
    // nothing registered yet
  }
  return current;
}

export function setRegistration(url: string): Registration {
  current = { url: url.trim().replace(/\/+$/, ""), updatedAt: Date.now() };
  try {
    fs.writeFileSync(FILE, JSON.stringify(current));
  } catch {
    // memory copy is enough; the pod re-registers periodically
  }
  return current;
}
