/**
 * A research corpus is stored plain or as `<path>.zst`, and every reader opens
 * it here, by its plain name. The bytes handed back are the original's either
 * way, so the manifest's digest, the row counts and the confirm seal all apply
 * unchanged. A plain file wins when both exist.
 *
 * Node has no synchronous streaming zstd, and the synchronous readers cannot
 * hold a 17 GB corpus. So a worker decompresses and hands over one block at a
 * time through shared memory while the reader waits on it.
 */
import { closeSync, createReadStream, existsSync, openSync, readSync } from "node:fs";
import { pipeline, type Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { createZstdDecompress } from "node:zlib";

const SUFFIX = ".zst";
const BLOCK_BYTES = 1 << 20;
/** Longest wait for one block. A worker that never starts must refuse, not hang. */
const BLOCK_TIMEOUT_MS = 120_000;

/** The file that holds this corpus: `path`, or `path.zst` when only that exists. */
export function storedCorpusPath(path: string): string {
  return !existsSync(path) && existsSync(path + SUFFIX) ? path + SUFFIX : path;
}

function damaged(stored: string, reason: string): Error {
  return new Error(`${stored}: could not be decompressed (${reason}) — a damaged archive is refused, not read short`);
}

/** The corpus's bytes as a stream. */
export function corpusStream(path: string): Readable {
  const stored = storedCorpusPath(path);
  if (stored === path) return createReadStream(path);
  const decompress = createZstdDecompress({
    chunkSize: BLOCK_BYTES,
  });
  const destroy = decompress._destroy.bind(decompress);
  decompress._destroy = (error, done) => destroy(error && damaged(stored, error.message), done);
  pipeline(createReadStream(stored), decompress, () => {});
  return decompress;
}

export type CorpusBytes = {
  /** The next bytes, valid until the next call; null at the end. */
  next(): Buffer | null;
  close(): void;
};

// Block states, shared with the worker below: 0 is the worker's turn.
const READY = 1;
const END = 2;
const FAILED = 3;

const WORKER = `
const { createReadStream } = require("node:fs");
const { pipeline } = require("node:stream");
const { workerData } = require("node:worker_threads");
const { createZstdDecompress } = require("node:zlib");
const control = new Int32Array(workerData.control);
const block = Buffer.from(workerData.block);
const hand = (state, length) => {
  control[1] = length;
  Atomics.store(control, 0, state);
  Atomics.notify(control, 0);
};
(async () => {
  const bytes = createZstdDecompress({ chunkSize: block.length });
  pipeline(createReadStream(workerData.stored), bytes, () => {});
  for await (const chunk of bytes) {
    for (let at = 0; at < chunk.length; at += block.length) {
      hand(${READY}, chunk.copy(block, 0, at));
      Atomics.wait(control, 0, ${READY});
    }
  }
  hand(${END}, 0);
})().catch((error) => hand(${FAILED}, block.write(String(error.message))));
`;

/** The corpus's bytes, read synchronously. */
export function openCorpusBytes(path: string): CorpusBytes {
  const stored = storedCorpusPath(path);
  if (stored === path) {
    const fd = openSync(path, "r");
    const chunk = Buffer.alloc(65_536);
    let open = true;
    return {
      close() {
        if (open) closeSync(fd);
        open = false;
      },
      next() {
        const bytes = readSync(fd, chunk, 0, chunk.length, null);
        return bytes === 0 ? null : chunk.subarray(0, bytes);
      },
    };
  }

  const control = new Int32Array(new SharedArrayBuffer(8));
  const block = Buffer.from(new SharedArrayBuffer(BLOCK_BYTES));
  // No execArgv: the worker is plain JavaScript and must not start the caller's loader.
  const worker = new Worker(WORKER, {
    eval: true,
    execArgv: [],
    workerData: { block: block.buffer, control: control.buffer, stored },
  });
  worker.unref();
  let held = false;
  return {
    close() {
      void worker.terminate();
    },
    next() {
      if (held) {
        Atomics.store(control, 0, 0);
        Atomics.notify(control, 0);
        held = false;
      }
      if (Atomics.wait(control, 0, 0, BLOCK_TIMEOUT_MS) === "timed-out") {
        throw damaged(stored, `no data for ${BLOCK_TIMEOUT_MS / 1000}s`);
      }
      const state = Atomics.load(control, 0);
      const bytes = block.subarray(0, control[1]);
      if (state === FAILED) throw damaged(stored, bytes.toString());
      if (state === END) return null;
      held = true;
      return bytes;
    },
  };
}
