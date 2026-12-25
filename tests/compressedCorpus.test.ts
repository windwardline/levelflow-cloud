import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { constants, zstdCompressSync } from "node:zlib";
import { openCorpusBytes, storedCorpusPath } from "../scripts/corpusBytes.ts";
import { sha256File } from "../scripts/ledgeredRead.ts";
import { buildSweepManifest } from "../scripts/sweepManifest.ts";
import {
  assertManifestedCorpusStreaming,
  assertManifestedCorpusSync,
  readLinesSync,
  readRejectionLedger,
} from "../scripts/sweepStats.ts";
import { linesOf } from "../scripts/two-arm-reconcile.ts";
import { scratchDir } from "./support/scratchDir.ts";

/**
 * A corpus stored as `<path>.zst` reads as the corpus it was made from, through
 * every door, and a damaged archive refuses instead of reading short.
 */
const dir = scratchDir("levelflow-compressed-");

// Past one 1 MiB hand-over, with a multi-byte character for a chunk edge to split.
const LINES = Array.from({ length: 60_000 }, (_, i) => JSON.stringify({ i, note: `é${(i * 7919) % 9973}`, split: "fit" }));
const TEXT = `${LINES.join("\n")}\n`;
const compress = (text: string) => zstdCompressSync(text, {
  params: { [constants.ZSTD_c_checksumFlag]: 1, [constants.ZSTD_c_windowLog]: 27 },
});
const ARCHIVE = compress(TEXT);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function stored(name: string, bytes: Buffer): string {
  const path = join(dir, name);
  writeFileSync(`${path}.zst`, bytes);
  return path;
}

function syncLines(path: string): string[] {
  const lines: string[] = [];
  readLinesSync(path, (line) => lines.push(line));
  return lines;
}

describe("a compressed corpus reads as the original", () => {
  it("through both line readers and the digest", async () => {
    const path = stored("whole.jsonl", ARCHIVE);
    assert.ok(TEXT.length > 1 << 20, "the fixture must cross a hand-over");
    assert.deepEqual(syncLines(path), LINES);
    assert.deepEqual([...linesOf(path)], LINES);
    assert.equal(await sha256File(path), sha(TEXT));
  });

  it("through the rejection ledger", () => {
    const rows = [{ reason: "low_edge", symbol: "ESUSD", time: 1 }];
    const emit = join(dir, "ledger.jsonl");
    stored("ledger.jsonl.rejections.jsonl", compress(`${JSON.stringify(rows[0])}\n`));
    assert.deepEqual(readRejectionLedger(emit, { rejectionLedgerRows: 1 }).rows, rows);
  });

  it("prefers the plain file when both are present", () => {
    const path = stored("both.jsonl", ARCHIVE);
    writeFileSync(path, "plain\n");
    assert.equal(storedCorpusPath(path), path);
    assert.deepEqual(syncLines(path), ["plain"]);
  });

  it("names the path it was asked for when neither is present", async () => {
    const path = join(dir, "absent.jsonl");
    assert.throws(() => syncLines(path), /ENOENT.*absent\.jsonl'/);
    await assert.rejects(sha256File(path), /ENOENT.*absent\.jsonl'/);
  });

  it("closes early without reading the rest", () => {
    const lines = linesOf(stored("early.jsonl", ARCHIVE));
    assert.equal(lines.next().value, LINES[0]);
    lines.return();
    const bytes = openCorpusBytes(join(dir, "early.jsonl"));
    bytes.close();
    bytes.close();
  });
});

describe("a damaged archive refuses", () => {
  const flipped = Buffer.from(ARCHIVE);
  flipped[flipped.length >> 1] ^= 0xff;
  const damaged: Array<[string, Buffer]> = [
    ["truncated", ARCHIVE.subarray(0, ARCHIVE.length >> 1)],
    ["missing-checksum", ARCHIVE.subarray(0, ARCHIVE.length - 4)],
    ["flipped", flipped],
    ["empty", Buffer.alloc(0)],
  ];
  for (const [name, bytes] of damaged) {
    it(`${name}, in every reader`, async () => {
      const path = stored(`${name}.jsonl`, bytes);
      assert.throws(() => syncLines(path), /\.jsonl\.zst: could not be decompressed/);
      assert.throws(() => [...linesOf(path)], /\.jsonl\.zst: could not be decompressed/);
      await assert.rejects(sha256File(path), /\.jsonl\.zst: could not be decompressed/);
    });
  }
});

describe("the manifested doors read a compressed corpus", () => {
  // Any corpus the doors accept will do; the committed manifests are such a set.
  const committed = JSON.parse(readFileSync("docs/research/r3/capture-all-classfolds-2026-09-24.jsonl.manifest.json", "utf8"));

  it("the same rows and the same withheld count, sync and streaming", async () => {
    const rows = [...LINES.slice(0, 50), JSON.stringify({ i: -1, split: "confirm" })];
    const text = `${rows.join("\n")}\n`;
    const { emit: _emit, manifestHash: _hash, ...terms } = committed;
    const manifest = buildSweepManifest({ ...terms, emit: { bytes: Buffer.byteLength(text), rows: rows.length, sha256: sha(text) } });
    const plain = join(dir, "door-plain.jsonl");
    writeFileSync(plain, text);
    const zst = stored("door-zst.jsonl", compress(text));
    const cut = stored("door-cut.jsonl", compress(text).subarray(0, -4));
    for (const path of [plain, zst, cut]) writeFileSync(`${path}.manifest.json`, JSON.stringify(manifest));

    const read = async (path: string) => {
      const sync: number[] = [];
      const streamed: number[] = [];
      const a = assertManifestedCorpusSync(path, (row) => sync.push((row as unknown as { i: number }).i));
      const b = await assertManifestedCorpusStreaming(path, (row) => streamed.push((row as unknown as { i: number }).i));
      return { sealed: [a.sealedRows, b.sealedRows], streamed, sync };
    };
    const expected = await read(plain);
    assert.equal(expected.sync.length, 50);
    assert.deepEqual(expected.sealed, [1, 1]);
    assert.deepEqual(await read(zst), expected);

    assert.throws(() => assertManifestedCorpusSync(cut, () => {}), /could not be decompressed/);
    await assert.rejects(assertManifestedCorpusStreaming(cut, () => {}), /could not be decompressed/);
  });
});
