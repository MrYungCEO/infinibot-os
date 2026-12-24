import { describe, expect, it } from "vitest";
import {
  detectOllamaServerEnv,
  isKvQuantized,
  OLLAMA_KV_ENABLE_COMMAND,
  parseSystemdEnvironment,
} from "./ollama-server-env.js";

describe("Ollama KV-cache detection", () => {
  it("parses systemctl Environment output, quoted or not", () => {
    expect(
      parseSystemdEnvironment(
        'PATH=/usr/bin OLLAMA_FLASH_ATTENTION=1 "OLLAMA_KV_CACHE_TYPE=q8_0"\n',
      ),
    ).toEqual({ PATH: "/usr/bin", OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" });
  });

  it("this host today: unit has only PATH → f16", () => {
    const e = detectOllamaServerEnv({
      env: {},
      platform: "linux",
      readSystemdEnv: () => "PATH=/usr/local/sbin:/usr/local/bin\n",
    });
    expect(e).toMatchObject({ kvCacheType: "f16", source: "default" });
    expect(isKvQuantized(e)).toBe(false);
  });

  it("after the drop-in: q8_0 from systemd", () => {
    const e = detectOllamaServerEnv({
      env: {},
      platform: "linux",
      readSystemdEnv: () => "PATH=/usr/bin OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0",
    });
    expect(e).toEqual({ kvCacheType: "q8_0", flashAttention: true, source: "systemd" });
    expect(isKvQuantized(e)).toBe(true);
  });

  it("no systemd unit: process env (desktop / ollama serve from a shell)", () => {
    const e = detectOllamaServerEnv({
      env: { OLLAMA_KV_CACHE_TYPE: "q8_0" },
      platform: "linux",
      readSystemdEnv: () => null,
    });
    expect(e.source).toBe("process-env");
    expect(e.kvCacheType).toBe("q8_0");
  });

  it("explicit override wins", () => {
    const e = detectOllamaServerEnv({
      env: { INFINIBOT_OLLAMA_KV_CACHE_TYPE: "f16", OLLAMA_KV_CACHE_TYPE: "q8_0" },
      platform: "linux",
      readSystemdEnv: () => "OLLAMA_KV_CACHE_TYPE=q8_0",
    });
    expect(e).toEqual({ kvCacheType: "f16", source: "override" });
  });

  it("the enable command writes the drop-in and restarts ollama", () => {
    expect(OLLAMA_KV_ENABLE_COMMAND).toContain(
      "/etc/systemd/system/ollama.service.d/infinibot.conf",
    );
    expect(OLLAMA_KV_ENABLE_COMMAND).toContain("OLLAMA_KV_CACHE_TYPE=q8_0");
    expect(OLLAMA_KV_ENABLE_COMMAND).toContain("OLLAMA_FLASH_ATTENTION=1");
    expect(OLLAMA_KV_ENABLE_COMMAND).toContain("systemctl restart ollama");
  });
});
