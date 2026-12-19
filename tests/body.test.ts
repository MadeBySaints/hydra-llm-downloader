import { describe, expect, test } from "bun:test";
import { HttpError, MAX_BODY_BYTES, readJsonBody } from "../src/routes/base.ts";

describe("readJsonBody size cap", () => {
  test("accepts a normal JSON body", async () => {
    const req = new Request("http://local/api/test", {
      method: "POST",
      body: JSON.stringify({ hello: "world" }),
    });
    await expect(readJsonBody(req)).resolves.toEqual({ hello: "world" });
  });

  test("rejects a body larger than 1 MB with 413, even without the server limit", async () => {
    const big = JSON.stringify({ data: "x".repeat(MAX_BODY_BYTES + 10) });
    const req = new Request("http://local/api/test", { method: "POST", body: big });
    try {
      await readJsonBody(req);
      throw new Error("expected readJsonBody to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).status).toBe(413);
    }
  });
});
