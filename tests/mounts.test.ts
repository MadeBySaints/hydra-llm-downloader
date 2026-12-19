import { afterEach, describe, expect, test } from "bun:test";
import {
  describeFolder,
  getHostOS,
  getMounts,
  isInDocker,
  joinHostPath,
  normalizeContainerPath,
  parseMounts,
  toHostPath,
} from "../src/core/mounts.ts";

const originalEnv = {
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
};

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("parseMounts", () => {
  test("returns an empty list for empty input", () => {
    expect(parseMounts("")).toEqual([]);
    expect(parseMounts(undefined)).toEqual([]);
    expect(parseMounts(null)).toEqual([]);
    expect(parseMounts("  ; ;; ")).toEqual([]);
  });

  test("parses Linux and Windows host paths", () => {
    const mounts = parseMounts("/data=/home/me/hydra-data;/models=C:\\Users\\me\\models");
    expect(mounts).toEqual([
      { containerPath: "/data", hostPath: "/home/me/hydra-data" },
      { containerPath: "/models", hostPath: "C:\\Users\\me\\models" },
    ]);
  });

  test("supports newline separators and cleans trailing slashes", () => {
    const mounts = parseMounts("/data/=/home/me/data/\n/models/ = /mnt/models ");
    expect(mounts).toEqual([
      { containerPath: "/data", hostPath: "/home/me/data" },
      { containerPath: "/models", hostPath: "/mnt/models" },
    ]);
  });

  test("keeps drive roots intact", () => {
    expect(parseMounts("/data=C:\\")).toEqual([{ containerPath: "/data", hostPath: "C:\\" }]);
  });

  test("ignores invalid entries and duplicate container paths", () => {
    const mounts = parseMounts(
      [
        "/data",
        "data=/x",
        "/data=",
        "/=/root",
        "/data/../etc=/x",
        "/ok=/first",
        "/ok=/second",
        "/bad= ",
      ].join(";"),
    );
    expect(mounts).toEqual([{ containerPath: "/ok", hostPath: "/first" }]);
  });
});

describe("normalizeContainerPath", () => {
  test("normalizes slashes", () => {
    expect(normalizeContainerPath(" /data//models/ ")).toBe("/data/models");
    expect(normalizeContainerPath("/data/")).toBe("/data");
    expect(normalizeContainerPath("/")).toBe("/");
    expect(normalizeContainerPath("relative")).toBe("");
  });
});

describe("toHostPath and joinHostPath", () => {
  const mounts = parseMounts(
    "/data=/home/me/hydra-data;/models=C:\\Users\\me\\models;/data/llama=/fast/llama",
  );

  test("maps container paths to host paths", () => {
    expect(toHostPath("/data", mounts)).toBe("/home/me/hydra-data");
    expect(toHostPath("/data/huggingface", mounts)).toBe("/home/me/hydra-data/huggingface");
    expect(toHostPath("/data/huggingface/Qwen", mounts)).toBe("/home/me/hydra-data/huggingface/Qwen");
    expect(toHostPath("/models/qwen/q4.gguf", mounts)).toBe("C:\\Users\\me\\models\\qwen\\q4.gguf");
  });

  test("uses the longest matching mount", () => {
    expect(toHostPath("/data/llama/q4.gguf", mounts)).toBe("/fast/llama/q4.gguf");
    expect(toHostPath("/data/llamacpp", mounts)).toBe("/home/me/hydra-data/llamacpp");
  });

  test("does not match partial folder names or unknown paths", () => {
    expect(toHostPath("/database/x", mounts)).toBeNull();
    expect(toHostPath("/other", mounts)).toBeNull();
    expect(toHostPath("", mounts)).toBeNull();
  });

  test("joinHostPath handles roots and separators", () => {
    expect(joinHostPath("/home/me/data", "")).toBe("/home/me/data");
    expect(joinHostPath("/home/me/data", "hf/qwen")).toBe("/home/me/data/hf/qwen");
    expect(joinHostPath("C:\\", "hf")).toBe("C:\\hf");
    expect(joinHostPath("C:/", "hf")).toBe("C:\\hf");
    expect(joinHostPath("C:\\Users\\me\\data", "hf/qwen")).toBe("C:\\Users\\me\\data\\hf\\qwen");
    expect(joinHostPath("C:/Users/me/hydra-data", "huggingface")).toBe("C:\\Users\\me\\hydra-data\\huggingface");
    expect(joinHostPath("/", "data/hf")).toBe("/data/hf");
    expect(toHostPath("/data/huggingface", parseMounts("/data=C:/Users/me/hydra-data"))).toBe("C:\\Users\\me\\hydra-data\\huggingface");
  });
});

describe("describeFolder", () => {
  const mounts = parseMounts("/data=/home/me/hydra-data");

  test("outside Docker every local folder is kept", () => {
    expect(describeFolder("/data/huggingface", { inDocker: false })).toEqual({
      path: "/data/huggingface",
      hostPath: "/data/huggingface",
      persistent: true,
      mount: null,
    });
    expect(describeFolder("C:\\Users\\me\\models\\hf", { inDocker: false })).toEqual({
      path: "C:/Users/me/models/hf",
      hostPath: "C:/Users/me/models/hf",
      persistent: true,
      mount: null,
    });
  });

  test("in Docker only folders inside a mount are kept", () => {
    expect(describeFolder("/data/ollama", { inDocker: true, mounts })).toEqual({
      path: "/data/ollama",
      hostPath: "/home/me/hydra-data/ollama",
      persistent: true,
      mount: "/data",
    });
    expect(describeFolder("/data", { inDocker: true, mounts })).toEqual({
      path: "/data",
      hostPath: "/home/me/hydra-data",
      persistent: true,
      mount: "/data",
    });
    expect(describeFolder("/tmp/models", { inDocker: true, mounts })).toEqual({
      path: "/tmp/models",
      hostPath: null,
      persistent: false,
      mount: null,
    });
    expect(describeFolder("/database", { inDocker: true, mounts }).persistent).toBe(false);
  });
});

describe("environment detection", () => {
  test("getMounts reads HYDRA_MOUNTS", () => {
    process.env.HYDRA_MOUNTS = "/data=/host/data";
    expect(getMounts()).toEqual([{ containerPath: "/data", hostPath: "/host/data" }]);
    delete process.env.HYDRA_MOUNTS;
    expect(getMounts()).toEqual([]);
  });

  test("isInDocker honors the HYDRA_IN_DOCKER flag", () => {
    process.env.HYDRA_IN_DOCKER = "1";
    expect(isInDocker()).toBe(true);
    process.env.HYDRA_IN_DOCKER = "true";
    expect(isInDocker()).toBe(true);
    process.env.HYDRA_IN_DOCKER = "0";
    expect(isInDocker()).toBe(false);
    delete process.env.HYDRA_IN_DOCKER;
    // On a normal developer machine this is false; inside Docker it may be true.
    expect(typeof isInDocker()).toBe("boolean");
  });

  test("getHostOS prefers HYDRA_HOST_OS and stays empty in Docker without it", () => {
    process.env.HYDRA_IN_DOCKER = "1";
    delete process.env.HYDRA_HOST_OS;
    expect(getHostOS()).toBe("");

    process.env.HYDRA_HOST_OS = "Windows 11";
    expect(getHostOS()).toBe("Windows 11");

    process.env.HYDRA_IN_DOCKER = "0";
    delete process.env.HYDRA_HOST_OS;
    expect(getHostOS().length).toBeGreaterThan(0);
  });
});
