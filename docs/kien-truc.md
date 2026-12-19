# Kiến trúc Nesty

> Tài liệu nội bộ của `nesty-app`. Hợp đồng giao thức gốc là `docs/07-giao-dien-ket-noi-nest.md` của Flock.

## 1. Bối cảnh

Theo doc 07 §1, Nest là **bên cung**: daemon chạy trên máy cá nhân của người đóng góp (sau NAT/router), expose năng lực local như tách nền, chép âm thanh, OCR. Ràng buộc thiết kế quan trọng nhất là **mọi kết nối đều outbound** tới Flock Gateway (`flocky-hub`):

```
[Nesty CLI / Nesty desktop]  ── WSS outbound (duy trì) ──►  flocky-hub  ◄── REST/WS ── client Flock
           │                                                   │
           └── HTTPS GET input / PUT output (presigned URL) ◄──┘
```

Nesty không mở cổng lắng nghe, không giữ credential của gateway, không cần IP công khai.

## 2. Sơ đồ package

```
apps/cli ───────────┐
                    ├──► @nesty/nest-client ──► @nesty/protocol
apps/desktop ───────┘        (daemon logic)       (envelope, codec, state machine)
 (Electron main +
  React renderer)
```

| Package | Biết gì | Không biết gì |
|---|---|---|
| `@nesty/protocol` | Envelope `{type, v, msg_id, ts, payload}`, payload của 6 message Nest→hub và 9 message hub→Nest, luật chuyển trạng thái task | Socket, file, timer, provider |
| `@nesty/nest-client` | `NestClient`, vòng lặp kết nối, heartbeat, backoff, tải/nộp tệp, slot, dọn dẹp, `CapabilityProvider` | CLI flag, Electron, React |
| `@nesty/cli` | `parseArgs`, biến môi trường, dò phần cứng (`node:os`), in log | UI, cấu hình lưu đĩa |
| `@nesty/desktop` | Electron main (IPC, config, `safeStorage`), preload `contextBridge`, renderer React | Giao thức mạng trực tiếp — mọi thứ đi qua `NestClient` trong main process |

`@nesty/protocol` cố ý không phụ thuộc nền tảng: nó dùng `globalThis.WebSocket`/`crypto`/`TextEncoder` (có ở Node ≥ 22 và trình duyệt) nên có thể dùng lại trong Flock App sau này nếu cần.

## 3. `NestClient` — daemon logic

### 3.1 Trạng thái kết nối

`ConnectionState = idle | connecting | handshaking | online | reconnecting | stopped`

```
idle ──start()──► connecting ──onopen──► handshaking ──welcome──► online
                      ▲                       │                     │
                      │                  error/timeout          đóng socket /
                      │                       ▼               mất pong ≥ offlineAfterMs
                      └──── reconnect (backoff + jitter) ◄── reconnecting
online ──stop()──► stopped      (gửi bye, huỷ task, xoá thư mục tạm)
```

- `start()` không chặn; theo dõi qua `client.on('state', …)` hoặc `snapshot()`.
- `onopen` → gửi `hello` (token, `protocol_version: "1.0"`, capability manifest, hardware manifest) và đặt hẹn `welcomeTimeoutMs` (mặc định 10 s). Hết hẹn hoặc nhận `error` khi đang handshake → đóng socket, vào vòng reconnect.
- `welcome` → lưu `session_id`, reset bộ đếm backoff, bắt đầu `ping` mỗi 20 s, áp dụng `capability_sync` nếu gateway trả kèm.
- Mỗi `pong` cập nhật `lastPongAt`. Nếu `now - lastPongAt ≥ offlineAfterMs` (mặc định 60 s) tại nhịp ping kế tiếp → đóng socket với mã `4001`, reconnect.
- `stop()` gửi `bye` nếu đã handshake, đóng socket, huỷ mọi task đang chạy (abort + xoá thư mục), chuyển `stopped`.
- `error` từ hub: ghi log, phát event `hub_error`. Nếu đang handshake thì đóng để thử lại; nếu đang `online` thì giữ kết nối (doc không quy định đóng trong trường hợp này).

### 3.2 Backoff

`backoffDelay(attempt, {baseMs=1000, maxMs=60000, jitter=0.2}, random)` — `base * 2^attempt`, chặn trên `maxMs`, nhân hệ số jitter trong `[1 - jitter, 1 + jitter]`, làm tròn ms. `attempt` bị reset về 0 khi nhận `welcome`.

### 3.3 Slot & offer

- `maxConcurrentTasks` mặc định = `hardware.max_concurrent_tasks` (tối thiểu 1).
- Khi nhận `task_offer`, Nesty **im lặng bỏ qua** (không gửi message từ chối, vì doc 07 §5 không có message decline) nếu: task_id đã có trong active, không còn slot, không expose `capability_id`, hoặc offer vượt `accepts` (sai `contract_version`, input quá `input_max_mb`, đuôi tệp ngoài `formats`).
- Offer hợp lệ → tạo `TaskRecord`, gửi `bid` với `slot` là số nhỏ nhất còn trống trong `1..maxConcurrentTasks`, `model_variant` lấy từ `provider.estimate()` (`null` nếu không có).
- Bid đã gửi mà không nhận được `task_assign`/`task_cancel`/`task_settled` trong `pendingBidTtlMs` (mặc định 60 s) → huỷ cục bộ và nhả slot. Đây là **van an toàn phía client**; doc không quy định TTL này.

### 3.4 Thực thi một task

```
task_assign → DOWNLOADING → (exec_deadline timer bắt đầu từ lúc assign)
   tải từng input bằng fetch(GET presigned URL)
   kiểm sha256 + bytes; sai → lỗi INPUT_CORRUPT, abort
   ghi <workDir>/<task_id đã làm sạch>/inputs/<i>-<tên an toàn>
 → EXECUTING: provider.execute({ params, inputs, workDir, signal, deadlineAt })
   provider trả { output.data: Uint8Array, metrics?, selfCheck? }
 → UPLOADING: PUT output.data lên upload_urls.result
   retry tối đa uploadAttempts (3) với backoff tuyến tính 250ms · 2^(n-1);
   không retry 4xx trừ 408/429; tôn trọng AbortSignal
 → gửi result_ready { output: { url: upload_urls.result, bytes, sha256 }, metrics, self_check }
 → SUBMITTED → chờ task_settled
```

- `exec_deadline_ms` phủ toàn bộ từ `task_assign` tới khi nộp xong: hết hạn → `controller.abort()`, provider nhận `AbortSignal`, thư mục task bị xoá, không gửi `result_ready`.
- `metrics` gửi đi gồm metrics của provider cộng `exec_ms` (thời gian `execute()` + upload) và `model_used`. `self_check` mặc định `{passed: true, details: "<bytes> bytes, sha256 <digest>"}` nếu provider không cung cấp; `passed: false` → abort, không nộp.
- `task_cancel` bất kỳ lúc nào → abort, xoá thư mục, trả slot, ghi vào `recentTasks`.
- `task_settled` chỉ được nhận khi task đang `SUBMITTED` (theo bảng state doc 07 §6) → lưu `outcome`, xoá thư mục, trả slot.
- `task_sync`: mọi task local đang active mà không có trong danh sách hoặc `status != "active"` → abort + dọn dẹp.

### 3.5 Dọn dẹp & riêng tư (doc 07 §7)

Mỗi task có thư mục riêng `<workDir>/<task_id>/`. Thư mục này bị `rm -rf` khi task `settled`, `aborted`, bị huỷ, quá hạn, hoặc khi `stop()`. Nesty không ghi nội dung tệp vào log; log chỉ có metadata (task_id, capability, tên tệp, bytes, sha256).

### 3.6 Event & snapshot

```ts
client.on('state', (state) => …);
client.on('task', (snapshot) => …);        // mỗi lần phase đổi
client.on('log', (entry) => …);
client.on('capabilities', (list) => …);    // khi manifest đổi
client.on('hub_error', ({code, message}) => …);
client.snapshot();                         // trạng thái đầy đủ cho UI
```

`snapshot()` trả `{ hubUrl, name, state, sessionId, maxConcurrentTasks, activeSlots, capabilities, activeTasks, recentTasks, lastPongAt }` — đây là hợp đồng dữ liệu giữa Electron main và renderer.

## 4. Desktop app

- **Main process** (`apps/desktop/electron/main.ts`): sở hữu `NestClient` duy nhất, đọc/ghi cấu hình tại `app.getPath('userData')/nesty-config.json`, mã hoá token bằng `safeStorage` khi khả dụng (`safe:`), nếu không thì che Base64 (`b64:`) — có ghi chú rõ trong mã. Đăng ký 4 IPC handler: `nesty:get-state`, `nesty:connect`, `nesty:disconnect`, `nesty:set-provider`. Mỗi thay đổi trạng thái/log/task đẩy `DesktopState` sang renderer qua `nesty:state`.
- **Preload** (`electron/preload.ts`): chỉ expose một object `window.nesty` nhỏ qua `contextBridge`; renderer không có quyền Node, `contextIsolation: true`, `sandbox: true`.
- **Renderer** (`apps/desktop/src`): React 19 + Tailwind 4. Trạng thái rỗng/chưa kết nối → form cấu hình; đã kết nối → "Sân tổ" (slot), bảng năng lực, việc gần đây; cột phải luôn là nhật ký phiên. Khi mở bằng trình duyệt (`npm run dev:desktop`), `bridge.ts` thay bằng bridge mô phỏng để xem giao diện.
- **Build**: Vite build renderer vào `dist/renderer`, esbuild đóng gói main + preload thành CJS vào `dist-electron/` (external `electron`).
- **Bảo mật Electron**: `nodeIntegration: false`, `sandbox: true`, không `remote`, không load URL ngoài trừ `NESTY_DEV_URL` khi dev.

## 5. Chữ ký tin cậy & giới hạn hiện tại

- Chưa có TLS pinning / certificate pinning — dựa vào WSS của hệ điều hành (đúng yêu cầu "TLS bắt buộc" doc 07 §8; challenge liveness khi reconnect chưa có trong doc).
- Tool thật chưa được chạy trong sandbox OS (container/bubblewrap): `CapabilityProvider` là điểm cô lập dự kiến; provider `mock.echo` chạy trong tiến trình Node. Xem M3 trong [lo-truong.md](lo-truong.md).
- Chưa có HTTP polling fallback (doc 07 §9) — chỉ kênh WSS.
- Chưa có `nest/stats`, `nest/register`, `nest/config` (REST fallback + quản trị).
