import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, defaultSystemOverrides } from "../src/core/config.ts";
import { applyOverrides, diskSpaceFor, listDisks, parseDfOutput, probeSystem } from "../src/system/probe.ts";
import { resolveUiRoot } from "../src/static.ts";

const tempRoots: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir.replace(/\\/g, "/");
}

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

describe("parseDfOutput", () => {
  test("parses real volumes and skips pseudo file systems and duplicates", () => {
    const text = [
      "Filesystem     1024-blocks      Used Available Capacity Mounted on",
      "/dev/sda1        100000000  40000000  60000000      40% /",
      "tmpfs              1000000         0   1000000       0% /run",
      "overlay           50000000  10000000  40000000      20% /var/lib/docker/overlay2/x",
      "/dev/sdb1         200000000 150000000  50000000      75% /home",
      "/dev/sda1        100000000  40000000  60000000      40% /",
      "proc                     0         0         0       0% /proc",
      "/dev/loop0            1000         0      1000       0% /snap/core",
      "/dev/sdc1          50000000  10000000  40000000      20% /mnt/My Disk",
      "garbage line",
    ].join("\n");
    const volumes = parseDfOutput(text);
    expect(volumes.map((volume) => volume.path)).toEqual(["/", "/home", "/mnt/My Disk"]);
    const root = volumes[0]!;
    expect(root.label).toBe("/");
    expect(root.totalGB).toBeCloseTo(95.4, 1);
    expect(root.freeGB).toBeCloseTo(57.2, 1);
    expect(root.usedGB).toBeCloseTo(38.1, 1);
    expect(root.usedGB + root.freeGB).toBeCloseTo(root.totalGB, 0);
    const home = volumes[1]!;
    expect(home.totalGB).toBeCloseTo(190.7, 1);
    expect(home.freeGB).toBeCloseTo(47.7, 1);
    expect(volumes[2]!.path).toBe("/mnt/My Disk");
  });

  test("handles empty and junk input", () => {
    expect(parseDfOutput(null)).toEqual([]);
    expect(parseDfOutput("")).toEqual([]);
    expect(parseDfOutput("Filesystem 1024-blocks Used Available Capacity Mounted on")).toEqual([]);
    expect(parseDfOutput("/dev/sda1 notanumber 1 2 3% /")).toEqual([]);
    expect(parseDfOutput("tmpfs 100 0 100 0% /")).toEqual([]);
  });
});

describe("disk measurement", () => {
  test("diskSpaceFor measures the disk of a folder and an existing ancestor", () => {
    const dir = makeTemp("hydra-disks-");
    const usage = diskSpaceFor(dir);
    expect(usage.totalGB).toBeGreaterThan(0);
    expect(usage.freeGB).toBeGreaterThanOrEqual(0);
    expect(usage.freeGB).toBeLessThanOrEqual(usage.totalGB);
    expect(usage.path).toBe(dir);

    const nested = diskSpaceFor(`${dir}/does/not/exist/yet`);
    expect(nested.totalGB).toBeGreaterThan(0);
    expect(nested.path).toBe(`${dir}/does/not/exist/yet`);
  });

  test("listDisks includes the data folder volume", () => {
    const dir = makeTemp("hydra-disks-list-");
    const volumes = listDisks(dir);
    expect(volumes.length).toBeGreaterThanOrEqual(1);
    for (const volume of volumes) {
      expect(typeof volume.path).toBe("string");
      expect(volume.path.length).toBeGreaterThan(0);
      expect(volume.totalGB).toBeGreaterThanOrEqual(volume.freeGB);
      expect(volume.usedGB).toBeGreaterThanOrEqual(0);
    }
    const target = dir.replace(/\\/g, "/");
    const holder = volumes.find((volume) => volume.path === "/" || target.startsWith(`${volume.path.replace(/\/$/, "")}/`) || target === volume.path);
    expect(holder).toBeTruthy();
  });

  test("probeSystem reports disks and manual overrides keep them", async () => {
    const dir = makeTemp("hydra-probe-");
    const previous = process.env.HYDRA_DATA_DIR;
    process.env.HYDRA_DATA_DIR = dir;
    try {
      const config = defaultConfig(dir);
      const system = await probeSystem(config);
      expect(Array.isArray(system.disks)).toBe(true);
      expect(system.disks.length).toBeGreaterThanOrEqual(1);
      expect(system.disk.path).toBe(dir);
      expect(system.disk.totalGB).toBeGreaterThan(0);

      const overridden = applyOverrides(
        system,
        { ...defaultSystemOverrides(), enabled: true, gpuName: "Test GPU", vramGB: 12, backend: "cuda" },
      );
      expect(overridden.disks).toEqual(system.disks);
      expect(overridden.disks).not.toBe(system.disks);
      expect(overridden.overridesApplied).toContain("gpu");
      expect(overridden.disks[0]!.freeGB).toBe(system.disks[0]!.freeGB);
    } finally {
      if (previous === undefined) delete process.env.HYDRA_DATA_DIR;
      else process.env.HYDRA_DATA_DIR = previous;
    }
  });
});

describe("resolveUiRoot", () => {
  test("uses HYDRA_UI_DIR first when it has index.html", () => {
    const root = makeTemp("hydra-ui-env-");
    const ui = `${root}/custom-ui`;
    mkdirSync(ui, { recursive: true });
    writeFileSync(`${ui}/index.html`, "<html></html>");
    const resolved = resolveUiRoot({ env: { HYDRA_UI_DIR: ui }, moduleDir: `${root}/nowhere`, execPath: `${root}/app.exe` });
    expect(resolved.replace(/\\/g, "/")).toBe(ui);
  });

  test("finds ui beside the module or the package root", () => {
    const root = makeTemp("hydra-ui-module-");
    mkdirSync(`${root}/pkg/ui`, { recursive: true });
    writeFileSync(`${root}/pkg/ui/index.html`, "<html></html>");
    const besideModule = resolveUiRoot({ env: {}, moduleDir: `${root}/pkg`, execPath: `${root}/bin/app.exe` });
    expect(besideModule.replace(/\\/g, "/")).toBe(`${root}/pkg/ui`);

    const root2 = makeTemp("hydra-ui-parent-");
    mkdirSync(`${root2}/ui`, { recursive: true });
    mkdirSync(`${root2}/pkg`, { recursive: true });
    writeFileSync(`${root2}/ui/index.html`, "<html></html>");
    const besidePackage = resolveUiRoot({ env: {}, moduleDir: `${root2}/pkg`, execPath: `${root2}/bin/app.exe` });
    expect(besidePackage.replace(/\\/g, "/")).toBe(`${root2}/ui`);
  });

  test("finds ui beside the executable for packaged builds", () => {
    const root = makeTemp("hydra-ui-exe-");
    mkdirSync(`${root}/dist/ui`, { recursive: true });
    mkdirSync(`${root}/dist/module`, { recursive: true });
    writeFileSync(`${root}/dist/ui/index.html`, "<html></html>");
    const resolved = resolveUiRoot({ env: {}, moduleDir: `${root}/dist/module`, execPath: `${root}/dist/HydraLLMStudio.exe` });
    expect(resolved.replace(/\\/g, "/")).toBe(`${root}/dist/ui`);
  });

  test("falls back to the source UI folder", () => {
    const root = makeTemp("hydra-ui-fallback-");
    const resolved = resolveUiRoot({ env: { HYDRA_UI_DIR: `${root}/missing` }, moduleDir: `${root}/none`, execPath: `${root}/app.exe` });
    expect(existsSync(join(resolved, "index.html"))).toBe(true);
  });
});
