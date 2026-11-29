import { describe, expect, test, beforeEach } from "@jest/globals";
import {
  READY_SEGMENTS,
  clampIndex,
  getNextSegmentIndex,
  markSegmentPlayed,
  nextIndexAfter,
  setNextSegmentIndex,
  subscribeSegmentCursor,
} from "../src/features/segments/segmentCursor";

describe("segmentCursor", () => {
  beforeEach(() => window.localStorage.clear());

  test("next index wraps after the last segment", () => {
    expect(nextIndexAfter(0, 4)).toBe(1);
    expect(nextIndexAfter(3, 4)).toBe(0);
    expect(nextIndexAfter(0, 0)).toBe(0);
  });

  test("clamps bad stored values", () => {
    expect(clampIndex(NaN, 4)).toBe(0);
    expect(clampIndex(-2, 4)).toBe(0);
    expect(clampIndex(9, 4)).toBe(3);
  });

  test("starts at the first segment and advances after each play", () => {
    expect(READY_SEGMENTS.length).toBeGreaterThan(1);
    expect(getNextSegmentIndex()).toBe(0);
    markSegmentPlayed(0);
    expect(getNextSegmentIndex()).toBe(1);
    markSegmentPlayed(READY_SEGMENTS.length - 1);
    expect(getNextSegmentIndex()).toBe(0);
  });

  test("notifies subscribers", () => {
    const seen: number[] = [];
    const unsubscribe = subscribeSegmentCursor((i) => seen.push(i));
    setNextSegmentIndex(2);
    unsubscribe();
    setNextSegmentIndex(1);
    expect(seen).toEqual([2]);
  });
});
