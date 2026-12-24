import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  __resetServerWhisperForTests,
  BoundedQueue,
  isWhisperReadyWav,
  serverWhisperConfig,
  serverWhisperQueue,
  ServerWhisperBusyError,
  ServerWhisperUnavailableError,
  transcribeFileOnServer,
  whisperArgs,
  type ServerWhisperConfig,
} from "./server-whisper.js";

function wavHeader(rate: number, channels: number, bits: number): Buffer {
  const b = Buffer.alloc(44);
  b.write("RIFF", 0, "ascii");
  b.write("WAVE", 8, "ascii");
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt16LE(bits, 34);
  return b;
}

const deferred = () => {
  let resolve!: () => void;
  const p = new Promise<void>((r) => (resolve = r));
  return { p, resolve };
};

afterEach(() => __resetServerWhisperForTests());

describe("BoundedQueue (server speech-to-text can't starve the gateway)", () => {
  it("runs one job at a time, in order", async () => {
    const q = new BoundedQueue(1, 5);
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const gates = [deferred(), deferred(), deferred()];
    const jobs = gates.map((g, i) =>
      q.run(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`start${i}`);
        await g.p;
        active--;
        order.push(`end${i}`);
      }),
    );
    expect(q.depth).toEqual({ running: 1, queued: 2 });
    gates.forEach((g) => g.resolve());
    await Promise.all(jobs);
    expect(maxActive).toBe(1);
    expect(order).toEqual(["start0", "end0", "start1", "end1", "start2", "end2"]);
    expect(q.processed).toBe(3);
  });

  it("refuses work beyond the queue limit instead of piling up", async () => {
    const q = new BoundedQueue(1, 1);
    const g = deferred();
    const a = q.run(() => g.p);
    const b = q.run(async () => "b");
    await expect(q.run(async () => "c")).rejects.toBeInstanceOf(ServerWhisperBusyError);
    expect(q.rejected).toBe(1);
    g.resolve();
    await a;
    expect(await b).toBe("b");
  });

  it("a failing job frees the slot", async () => {
    const q = new BoundedQueue(1, 2);
    await expect(q.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await q.run(async () => 1)).toBe(1);
    expect(q.depth.running).toBe(0);
  });
});

describe("server whisper", () => {
  const cfg: ServerWhisperConfig = {
    binary: "/w/whisper-cli",
    model: "/w/ggml-tiny-q5_1.bin",
    ffmpeg: "/usr/bin/ffmpeg",
    threads: 2,
    nice: null,
  };

  it("not installed → unavailable, never a crash", async () => {
    expect(serverWhisperConfig({ PATH: "" })).toBeNull();
    await expect(transcribeFileOnServer("/nope.ogg", { cfg: null })).rejects.toBeInstanceOf(
      ServerWhisperUnavailableError,
    );
  });

  it("detects a binary + model from env", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-"));
    const bin = path.join(dir, "whisper-cli");
    const model = path.join(dir, "m.bin");
    fs.writeFileSync(bin, "");
    fs.writeFileSync(model, "");
    expect(
      serverWhisperConfig({
        PATH: "",
        WHISPER_CPP_BIN: bin,
        WHISPER_CPP_MODEL: model,
        WHISPER_CPP_THREADS: "3",
      }),
    ).toMatchObject({ binary: bin, model, threads: 3 });
  });

  it("only 16 kHz mono 16-bit WAV skips ffmpeg", () => {
    expect(isWhisperReadyWav(wavHeader(16000, 1, 16))).toBe(true);
    expect(isWhisperReadyWav(wavHeader(48000, 1, 16))).toBe(false);
    expect(isWhisperReadyWav(wavHeader(16000, 2, 16))).toBe(false);
    expect(isWhisperReadyWav(Buffer.from("OggS...."))).toBe(false);
  });

  it("args: tiny model, 2 threads, text out, language auto", () => {
    expect(whisperArgs(cfg, "/t/in.wav", "/t/out")).toEqual([
      "-m",
      cfg.model,
      "-f",
      "/t/in.wav",
      "-t",
      "2",
      "-nt",
      "-np",
      "-mc",
      "0",
      "-et",
      "2.4",
      "-lpt",
      "-1.0",
      "-tpi",
      "0.2",
      "-nth",
      "0.6",
      "-sns",
      "-otxt",
      "-of",
      "/t/out",
      "-l",
      "auto",
    ]);
  });

  it("OGG voice note: ffmpeg → 16 kHz WAV → whisper.cpp → text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-"));
    const note = path.join(dir, "voice.ogg");
    fs.writeFileSync(note, Buffer.from("OggS fake opus"));
    const calls: string[][] = [];
    const exec = async (file: string, args: string[]) => {
      calls.push([file, ...args]);
      if (file === cfg.ffmpeg) fs.writeFileSync(args[args.length - 1]!, Buffer.alloc(44 + 32000));
      else
        fs.writeFileSync(
          `${args[args.indexOf("-of") + 1]}.txt`,
          " Hello from Telegram. [BLANK_AUDIO]\n",
        );
      return { stdout: "", stderr: "" };
    };
    expect(await transcribeFileOnServer(note, { cfg, exec })).toBe("Hello from Telegram.");
    expect(calls[0]![0]).toBe(cfg.ffmpeg);
    expect(calls[0]).toContain("16000");
    expect(calls[1]![0]).toBe(cfg.binary);
    expect(serverWhisperQueue().processed).toBe(1);
  });

  it("concurrent voice notes run one at a time", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-"));
    const wav = path.join(dir, "a.wav");
    fs.writeFileSync(wav, Buffer.concat([wavHeader(16000, 1, 16), Buffer.alloc(3200)]));
    let active = 0;
    let max = 0;
    const exec = async (_f: string, args: string[]) => {
      active++;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 10));
      fs.writeFileSync(`${args[args.indexOf("-of") + 1]}.txt`, "ok");
      active--;
      return { stdout: "", stderr: "" };
    };
    const out = await Promise.all([1, 2, 3].map(() => transcribeFileOnServer(wav, { cfg, exec })));
    expect(out).toEqual(["ok", "ok", "ok"]);
    expect(max).toBe(1);
  });
});
