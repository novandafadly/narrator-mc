import type { NextApiRequest, NextApiResponse } from "next";
import {
  getRegistration,
  isValidServerUrl,
  setRegistration,
  tokenMatches,
} from "@/features/videoAvatar/dittoRegistry";

/**
 * GET  -> { url, updatedAt } of the Video Avatar server the GPU pod registered last.
 * POST -> { url } with "Authorization: Bearer $DITTO_REGISTER_TOKEN" (sent by the pod's
 *         start script). In production Caddy exposes this as /ditto-url: GET behind the
 *         page password, POST without it (the token is checked here).
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    const reg = getRegistration();
    if (!reg) {
      res.status(404).json({ error: "not registered" });
      return;
    }
    res.status(200).json(reg);
    return;
  }
  if (req.method === "POST") {
    if (!tokenMatches(process.env.DITTO_REGISTER_TOKEN, req.headers.authorization)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const url = (req.body && (req.body as any).url) as unknown;
    if (!isValidServerUrl(url)) {
      res.status(400).json({ error: "url must be https" });
      return;
    }
    res.status(200).json(setRegistration(url));
    return;
  }
  res.setHeader("Allow", "GET, POST");
  res.status(405).json({ error: "method not allowed" });
}
