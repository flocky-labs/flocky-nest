/**
 * Fixture ONNX models cho dev/E2E (doc 11 §11: KHÔNG fetch HF runtime;
 * production models pin qua models/manifest.json khi release CI chạy).
 * - `mask-ones.onnx` (repo, copy từ bg-remove fixtures): ReduceMean → mask
 *   [1,1,320,320] — chạy inference thật, đủ verify bg_remove (png+alpha+dims).
 * - Upscale fixture: model `Upsample` scales [1,1,4,4] với input dynamic
 *   [1,3,H,W] — encode ONNX protobuf tại đây (không binary committed).
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelEntry, ModelManifest } from './manifest.js';

/* ------------------------- ONNX protobuf (subset) ------------------------- */

// Wire types
const VARINT = 0;
const LEN = 2;

function varint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function tag(field: number, wire: number): number[] {
  return varint((field << 3) | wire);
}

function bytesField(field: number, data: number[] | Uint8Array): number[] {
  return [...tag(field, LEN), ...varint(data.length), ...data];
}

function varintField(field: number, value: number): number[] {
  return [...tag(field, VARINT), ...varint(value)];
}

function str(s: string): number[] {
  return Array.from(Buffer.from(s, 'utf8'));
}

/** Repeated float32 packed — proto3 encoding. */
function packedFloats(field: number, values: number[]): number[] {
  const body: number[] = [];
  for (const v of values) {
    const buf = Buffer.alloc(4);
    buf.writeFloatLE(v);
    body.push(...buf);
  }
  return bytesField(field, body);
}

/** ValueInfoProto với tensor type [1,3,...dims] (elem_type FLOAT). */
function valueInfoFull(name: string, dims: (number | string)[]): number[] {
  const shapeBody: number[] = [];
  for (const d of dims) {
    const dimBody = typeof d === 'number' ? varintField(1, d) : bytesField(2, str(d));
    shapeBody.push(...bytesField(1, dimBody));
  }
  const tensor = [...varintField(1, 1), ...bytesField(2, shapeBody)];
  const typeProto = bytesField(1, tensor); // TypeProto.tensor_type = 1 (oneof value)
  return [...bytesField(1, str(name)), ...bytesField(2, typeProto)];
}

/**
 * Model Upsample ×4: node op_type=Upsample, scales attr [1,1,4,4], input
 * [1,3,'H','W'] dynamic, output [1,3,'H4','W4'] (dynamic — runtime tự suy).
 * opset 7 (Upsample scales là attribute — opset 9+ chuyển sang input tensor).
 * Trả bytes .onnx.
 */
export function buildUpscale4xOnnxBytes(): Buffer {
  const scalesAttr = [
    ...bytesField(1, str('scales')), // name
    ...varintField(20, 6), // type FLOATS
    ...packedFloats(7, [1, 1, 4, 4]), // floats
  ];
  const node = [
    ...bytesField(1, str('x')), // input
    ...bytesField(2, str('y')), // output
    ...bytesField(3, str('upsample_fix')), // name
    ...bytesField(4, str('Upsample')), // op_type
    ...bytesField(5, scalesAttr), // attribute
  ];
  const input = valueInfoFull('x', [1, 3, 'H', 'W']);
  const output = valueInfoFull('y', [1, 3, 'H4', 'W4']);
  const graph = [
    ...bytesField(1, node), // node
    ...bytesField(2, str('nesty-upscale-fixture')), // name
    ...bytesField(11, input), // input
    ...bytesField(12, output), // output
  ];
  const opset = [...bytesField(1, str('')), ...varintField(2, 7)];
  const model = [
    ...varintField(1, 8), // ir_version
    ...bytesField(2, str('nesty-fixture')), // producer_name
    ...bytesField(7, graph), // graph
    ...bytesField(8, opset), // opset_import
  ];
  return Buffer.from(model);
}

/* ---------------------------- Fixture manifest ---------------------------- */

export const FIXTURE_BG_REMOVE_ID = 'isnet-general-use';
export const FIXTURE_UPSCALE_ID = 'real-esrgan-x4plus';

export const fixtureDir = (): string =>
  fileURLToPath(new URL('../test/fixtures', import.meta.url));

const MASK_ONES_FILE = 'mask-ones.onnx';

/**
 * Ghi `upscale-fixture.onnx` vào dir (nếu chưa có) rồi build manifest với
 * sha256/bytes THẬT của các file — verify path của resolver vẫn chạy đủ.
 */
export async function buildFixtureManifest(dir: string): Promise<ModelManifest> {
  await mkdir(dir, { recursive: true });
  const upscalePath = path.join(dir, 'upscale-fixture.onnx');
  if (!existsSync(upscalePath)) {
    await writeFile(upscalePath, buildUpscale4xOnnxBytes());
  }
  // mask-ones.onnx sống trong repo test/fixtures — copy sang dir dùng (resolver
  // local dir phải chứa đủ entry.file).
  const maskSrc = path.join(fixtureDir(), MASK_ONES_FILE);
  const maskPath = path.join(dir, MASK_ONES_FILE);
  if (!existsSync(maskSrc)) {
    throw new Error(`fixture missing: ${maskSrc} (repo test/fixtures)`);
  }
  if (!existsSync(maskPath)) {
    await copyFile(maskSrc, maskPath);
  }
  const entries: ModelEntry[] = [];
  entries.push(await entryOf(path.join(dir, MASK_ONES_FILE), FIXTURE_BG_REMOVE_ID, 'bg_remove', { input_size: 320 }));
  entries.push(await entryOf(upscalePath, FIXTURE_UPSCALE_ID, 'upscale', {}));
  return { manifest_version: 1, models: entries };
}

async function entryOf(
  filePath: string,
  id: string,
  pipeline: ModelEntry['pipeline'],
  config: ModelEntry['config'],
): Promise<ModelEntry> {
  const bytes = await readFile(filePath);
  const info = await stat(filePath);
  return {
    id,
    pipeline,
    version: 'fixture-0.1.0',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: info.size,
    file: path.basename(filePath),
    upstream_source: 'nesty-app://fixture',
    status: 'pinned',
    ...(config ? { config } : {}),
  };
}
