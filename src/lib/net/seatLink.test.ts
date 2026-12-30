import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, PUSH_REQUEST_ID, type SeatCodeMessage } from "./protocol";
import {
  formatSeatCode,
  parseSeatCode,
  seatCodeFromHash,
  seatLink,
  usedSeatCode,
} from "./seatLink";

describe("seat links", () => {
  it("keeps the secret in the fragment, where no request carries it", () => {
    const link = new URL(seatLink("https://play.example", "ABC234", "WXYZ2345"));
    expect(`${link.pathname}${link.search}`).toBe("/room/ABC234");
    expect(seatCodeFromHash(link.hash)).toBe("WXYZ2345");
  });

  it("accepts a code the way people type it and rejects anything else", () => {
    expect(parseSeatCode(" wxyz-2345 ")).toBe("WXYZ2345");
    expect(parseSeatCode(formatSeatCode("WXYZ2345"))).toBe("WXYZ2345");
    for (const wrong of ["", "WXYZ234", "WXYZ23456", "WXYZ234O", "WXYZ2341"])
      expect(parseSeatCode(wrong)).toBeUndefined();
    expect(seatCodeFromHash("#after-turn-title")).toBeUndefined();
  });

  it("takes a code as used only when the server sends it unasked", () => {
    const issued: SeatCodeMessage = {
      version: PROTOCOL_VERSION,
      requestId: "a-late-answer",
      kind: "SeatCode",
      seatCode: "WXYZ2345",
      validForSeconds: 600,
      devices: 1,
    };
    expect(usedSeatCode(issued)).toBeUndefined();
    expect(usedSeatCode({ ...issued, requestId: PUSH_REQUEST_ID })).toBe("WXYZ2345");
  });
});
