# Flocky Nest

**Flocky Nest** là ứng dụng Nest chạy trên máy client: nó mở một kết nối **WSS outbound** tới `flocky-hub` (Flock Gateway), khai báo năng lực chạy local, nhận `task_offer` → gửi `bid` → được `task_assign` → tải tệp vào, kiểm `sha256`, chạy tool, PUT kết quả lên presigned URL → gửi `result_ready` → chờ `task_settled` rồi xoá sạch dữ liệu tạm.

Flocky Nest hiện thực đúng hợp đồng giao thức trong **doc 07 — Giao diện kết nối Nest** (v0.2) của bộ tài liệu Flock, cùng các ràng buộc ở doc 04 (Nest & danh mục năng lực) và doc 08 (Phase 3 — Nest daemon/SDK).

> Trạng thái: **v0.1.0 — nền tảng giao thức + CLI + desktop**. Luồng end-to-end đã chạy được với hub giả lập trong test; provider thật (`bg_remove`, `transcribe`…) và đóng gói phát hành nằm ở các milestone sau — xem [docs/lo-trinh.md](docs/lo-trinh.md).

---

## Thành phần

| Thư mục | Package | Vai trò |
|---|---|---|
| `packages/protocol` | `@nesty/protocol` | Envelope, 15 loại message hai chiều, codec runtime-validate, state machine vòng đời task (doc 07 §5–§6) |
| `packages/nest-client` | `@nesty/nest-client` | `NestClient` — daemon logic: kết nối, handshake, heartbeat, backoff, bid, tải/nộp tệp, quản lý slot, dọn dẹp; interface `CapabilityProvider` + provider mẫu `mock.echo` |
| `apps/cli` | `@nesty/cli` | `nesty run` — daemon headless cho macOS / Linux / Windows |
| `apps/desktop` | `@nesty/desktop` | Cửa sổ điều khiển bằng Electron + React + Tailwind: trạng thái kết nối, sân tổ (slot), năng lực expose, nhật ký phiên |

Stack: TypeScript (ESM, Node ≥ 22.12 — khuyến nghị 24), npm workspaces, `tsc` build, `vitest` test, Vite 8 + React 19 + Tailwind 4 + Electron cho app desktop.

## Bắt đầu nhanh

```bash
git clone https://github.com/flocky-labs/flocky-nest.git
cd flocky-nest
npm install            # thêm --include=dev nếu npm của bạn đang omit=dev
npm run build          # protocol → nest-client → cli
npm test               # 61 test: codec, state machine, backoff, kết nối, vòng đời task
```

### Chạy CLI

```bash
npm run cli -- run \
  --hub ws://127.0.0.1:8080/nest/ws \
  --token fkn_... \
  --name Nest-01 \
  --workdir ~/.nesty/work \
  --provider mock.echo
```

Hoặc dùng biến môi trường (xem `.env.example`): `NESTY_HUB_URL`, `NESTY_TOKEN`, `NESTY_NEST_NAME`, `NESTY_WORK_DIR`, `NESTY_MAX_SLOTS`, `NESTY_PROVIDERS`. CLI không tự đọc `.env`; nạp bằng cờ của Node:

```bash
cp .env.example .env   # điền NESTY_TOKEN, NESTY_HUB_URL…
npm run build && node --env-file=.env apps/cli/dist/index.js run
```

- `--provider` lặp lại được. Bản này chỉ có `mock.echo` — provider mẫu trả về JSON tóm tắt task, **chỉ để thử luồng**, không phải năng lực thật.
- Sau khi build: `node apps/cli/dist/index.js run ...` hoặc cài toàn cục `npm link -w @nesty/cli` rồi gọi `nesty`.
- `SIGINT`/`SIGTERM` → gửi `bye`, huỷ task đang chạy, xoá input tạm rồi thoát.

### Chạy desktop

```bash
npm run dev:desktop                      # mở bản mô phỏng giao diện trong trình duyệt (Vite, không cần Electron)
npm run build:desktop                    # typecheck + build renderer (dist/renderer) + main/preload (dist-electron)
NESTY_DEV_URL=http://localhost:5173 npm run start -w @nesty/desktop   # Electron trỏ vào Vite dev server
npm run start -w @nesty/desktop          # Electron dùng bản build
```

Ghi chú:

- `npm install` tải binary Electron (~100 MB) qua postinstall. Trên máy chỉ muốn build/typecheck, đặt `ELECTRON_SKIP_BINARY_DOWNLOAD=1` khi cài.
- Token trong desktop được mã hoá bằng `safeStorage` (keychain/secret service của OS) khi có; nếu OS không có keychain, Nesty lưu token ở dạng che Base64 và ghi rõ điều đó trong mã nguồn — xem [docs/lo-truong.md](docs/lo-truong.md) M2.
- Khi mở bằng trình duyệt (`npm run dev:desktop`), `src/bridge.ts` cung cấp dữ liệu mẫu để xem giao diện; mọi kết nối thật đi qua Electron main process.

## Nesty làm gì trong một task

```
hub ──task_offer──► Nesty: đủ slot? có capability? contract khớp? input trong giới hạn?
                    └─► gửi bid {est_wait_ms, est_exec_ms, model_variant, slot} trong bid_deadline_ms
hub ──task_assign──► tải input qua presigned URL → kiểm bytes + sha256 (sai → INPUT_CORRUPT, huỷ)
                    └─► ghi vào <workdir>/<task_id>/inputs/ → chạy provider.execute()
                    └─► PUT output lên upload_urls.result (retry 3 lần khi lỗi mạng/5xx)
                    └─► gửi result_ready {output{url,bytes,sha256}, metrics, self_check}
hub ──task_settled──► ghi nhận outcome → xoá thư mục task (input + output) → nhả slot
```

Đúng theo doc 07:

- **Racing hai giai đoạn**: `bid` chỉ là ước lượng metadata, không tốn compute; chỉ `execute()` sau `task_assign` mới chạy tool.
- **Không cần IP công khai / mở port**: mọi kết nối đều outbound (WSS + HTTPS tới presigned URL).
- **Heartbeat**: `ping` mỗi 20 s kèm `free_slots`; im lặng ≥ 60 s thì đóng và reconnect với backoff 1 s → 2 s → 4 s … trần 60 s, jitter ±20 %.
- **Reconnect**: dùng cùng token; `task_sync` cho biết task nào còn `active` — task không còn active bị huỷ và dọn ngay.
- **Toàn vẹn & riêng tư**: bắt buộc kiểm `sha256` mọi input; input bị xoá sau khi task `settled` hoặc `aborted`, không log nội dung tệp.
- **Capability**: `capability_sync` yêu cầu contract mới → Nesty tự rời capability không còn khớp và gửi `capability_update`; bật/tắt provider lúc đang online cũng gửi `capability_update`.

Chi tiết từng message, state machine và các điểm doc chưa chốt (kèm giả định của Nesty): [docs/giao-thuc-nest.md](docs/giao-thuc-nest.md).

## Cấu trúc repo

```
packages/
  protocol/        @nesty/protocol     envelope, messages, codec, task-state + test
  nest-client/     @nesty/nest-client  NestClient, provider interface, mock.echo, backoff, sha256 + test
apps/
  cli/             @nesty/cli          nesty run (parseArgs, hardware detect, log)
  desktop/         @nesty/desktop      Electron main/preload (IPC an toàn) + React renderer
docs/
  kien-truc.md         kiến trúc & luồng dữ liệu
  giao-thuc-nest.md    hợp đồng giao thức Nesty hiện thực + điểm chưa chốt
  lo-truong.md         milestone M0 → M3
```

## Viết một capability provider thật

```ts
import type { CapabilityProvider } from '@nesty/nest-client';

export const bgRemove: CapabilityProvider = {
  capabilityId: 'bg_remove',
  contractVersion: '1.0',
  tools: [{ name: 'rembg', version: '2.0.57', models: ['isnet'] }],
  accepts: { input_max_mb: 25, formats: ['png', 'jpg', 'webp'] },
  estimate: ({ offer, freeSlots }) => ({
    est_wait_ms: freeSlots > 0 ? 0 : 5_000,
    est_exec_ms: 3_500,
    model_variant: typeof offer.params.model === 'string' ? offer.params.model : 'isnet',
  }),
  async execute(ctx) {
    // 1. Đọc ctx.inputs[i].path (đã verify sha256), ctx.params, tôn trọng ctx.signal / ctx.deadlineAt.
    // 2. Chạy tool trong tiến trình/container cô lập — xem doc 07 §8.
    // 3. Trả { output: { data: Uint8Array, filename, contentType }, metrics, selfCheck }.
    throw new Error('chưa hiện thực');
  },
};
```

`estimate()` phải nhanh và không tiêu tốn compute (doc 07 §5). `execute()` nhận `AbortSignal` — khi quá `exec_deadline_ms` hoặc hub gửi `task_cancel`, Nesty abort và không gửi `result_ready`.

## Tài liệu

- [docs/kien-truc.md](docs/kien-truc.md) — kiến trúc, trách nhiệm từng package, vòng đời một task, bảo mật.
- [docs/giao-thuc-nest.md](docs/giao-thuc-nest.md) — đặc tả Nesty hiện thực theo doc 07 và danh sách điểm doc còn mở.
- [docs/lo-truong.md](docs/lo-truong.md) — milestone, việc còn thiếu, câu hỏi mở.
- Bộ tài liệu gốc Flock: [flocky-labs/flock](https://github.com/flocky-labs/flock) — đặc biệt `docs/07-giao-dien-ket-noi-nest.md`.

## Ghi chú đổi tên (2026-12-22)

- Repo đã đổi tên `flocky-labs/nesty-app` → **`flocky-labs/flocky-nest`** (GitHub tự redirect URL cũ). Sản phẩm gọi là **Flocky Nest** — daemon chạy trên mỗi **nest** (máy worker; mỗi nest giống một node trong mạng, khai báo năng lực và nhận việc qua WSS outbound tới hub).
- Chưa đổi (giữ nguyên tới window rename riêng sau D10, không trộn vào migration IAM đang chạy): package names `@nesty/*`, CLI `nesty run`, chuỗi UI desktop, và các doc planning dùng thuật ngữ "Nesty".

## Giấy phép

Apache-2.0 — xem [LICENSE](LICENSE).
