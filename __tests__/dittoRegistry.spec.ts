/**
 * @jest-environment node
 */
import { describe, expect, test } from "@jest/globals";
import os from "os";
import path from "path";

process.env.DITTO_REGISTRY_FILE = path.join(os.tmpdir(), `nara-ditto-test-${process.pid}.json`);

import {
  getRegistration,
  isValidServerUrl,
  setRegistration,
  tokenMatches,
} from "../src/features/videoAvatar/dittoRegistry";

describe("dittoRegistry", () => {
  test("accepts only plain https URLs", () => {
    expect(isValidServerUrl("https://abc-8000.proxy.runpod.net")).toBe(true);
    expect(isValidServerUrl("http://abc-8000.proxy.runpod.net")).toBe(false);
    expect(isValidServerUrl("https://user:pw@evil.example")).toBe(false);
    expect(isValidServerUrl("javascript:alert(1)")).toBe(false);
    expect(isValidServerUrl(42)).toBe(false);
  });

  test("token check is disabled without a configured token", () => {
    expect(tokenMatches(undefined, "Bearer x")).toBe(false);
    expect(tokenMatches("", "Bearer ")).toBe(false);
    expect(tokenMatches("s3cret", "Bearer s3cret")).toBe(true);
    expect(tokenMatches("s3cret", "s3cret")).toBe(true);
    expect(tokenMatches("s3cret", "Bearer nope")).toBe(false);
  });

  test("stores the latest registration without trailing slash", () => {
    setRegistration("https://pod-8000.proxy.runpod.net/");
    expect(getRegistration()?.url).toBe("https://pod-8000.proxy.runpod.net");
  });
});
