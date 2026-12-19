# Giao thức Nest — Nesty hiện thực theo doc 07

> Nguồn chuẩn: `flock/docs/07-giao-dien-ket-noi-nest.md` (v0.2, 2026-12-13). Tài liệu này ghi lại đúng những gì `@nesty/protocol` mã hoá/kiểm tra và những chỗ doc còn mở mà Nesty phải tự chọn giả định.

## 1. Envelope (doc 07 §5)

```json
{ "type": "…", "v": 1, "msg_id": "m_…", "ts": "2026-12-13T10:00:00.000Z", "payload": { } }
```

| Trường | Kiểu | Quy tắc trong `parseEnvelope` |
|---|---|---|
| `type` | string | bắt buộc, phải thuộc tập message của đúng hướng (trừ khi chỉ parse envelope) |
| `v` | number | bắt buộc, phải bằng `1` (`ENVELOPE_VERSION`); khác → `UNSUPPORTED_VERSION` |
| `msg_id` | string | bắt buộc, không rỗng; sinh mới dạng `m_<uuid>` |
| `ts` | string | bắt buộc, ISO-8601 parse được |
| `payload` | object | bắt buộc, không phải mảng/`null`; được validate theo từng `type` |

`protocol_version` gửi trong `hello` là `"1.0"` (`NEST_PROTOCOL_VERSION`).

Mã lỗi `ProtocolError.code`: `MALFORMED_JSON`, `INVALID_ENVELOPE`, `UNSUPPORTED_VERSION`, `UNKNOWN_MESSAGE`, `INVALID_PAYLOAD`.

## 2. Message

### 2.1 Nest → hub (6 loại — doc 07 §5)

| type | payload Nesty gửi | Ghi chú |
|---|---|---|
| `hello` | `{ token, protocol_version: "1.0", capability_manifest: {capabilities: [{capability_id, contract_version, tools:[{name,version,models?}], accepts:{input_max_mb, formats}}]}, hardware_manifest: {nest_name, os, cpu:{model,cores}, gpu:{present,model?,vram_gb?}, ram_gb, network?:{bandwidth_mbps?}, max_concurrent_tasks, availability?:{always,windows?}} }` | doc 07 §2, §3, §4 |
| `ping` | `{ free_slots, load?: {cpu_pct, gpu_pct\|null} }` | mỗi 20 s; Nesty hiện chỉ gửi `free_slots` |
| `bid` | `{ task_id, est_wait_ms, est_exec_ms, model_variant: string\|null, slot }` | `slot` đánh số từ 1 |
| `result_ready` | `{ task_id, output: {url, bytes, sha256}, metrics: Record<string,unknown>, self_check: {passed, details?} }` | `output.url` là URL upload hub cấp (xem §3.1) |
| `capability_update` | `{ capability_manifest }` | gửi khi provider bật/tắt hoặc sau `capability_sync` làm manifest đổi |
| `bye` | `{}` | chỉ gửi khi đã handshake; đóng với mã 1000 |

### 2.2 Hub → Nest (9 loại — doc 07 §5)

| type | payload Nesty chấp nhận |
|---|---|
| `welcome` | `{ session_id, contract_version?, capability_sync?: {catalog: [{capability_id, contract_version, params_schema?, input_max_mb?, formats?}]} }` |
| `pong` | `{ server_time_ms? }` |
| `task_offer` | `{ task_id, capability_id, contract_version, title, params, inputs: [{name, url, bytes, sha256}], bid_deadline_ms, est_output_mb? }` |
| `task_assign` | `{ task_id, upload_urls: { result }, exec_deadline_ms }` |
| `task_cancel` | `{ task_id, reason }` |
| `task_settled` | `{ task_id, outcome: "accepted"\|"rejected"\|"cancelled"\|"failed", reputation_delta? }` |
| `task_sync` | `{ tasks: [{ task_id, status: "active"\|"cancelled"\|"reassigned" }] }` |
| `capability_sync` | `{ catalog: CapabilityCatalogEntry[] }` (cùng kiểu với `welcome.capability_sync`) |
| `error` | `{ code, message }` |

Codec kiểm tra kiểu từng trường khi decode; message sai bị bỏ qua và ghi log `message_rejected`, kết nối vẫn giữ nguyên.

## 3. Điểm doc 07 chưa chốt & giả định của Nesty

Đây là các chỗ doc mô tả bằng lời nhưng không có schema JSON, hoặc mâu thuẫn nhẹ giữa các mục. Nesty chọn giả định dưới đây, gói trong `@nesty/protocol` để khi hub chốt chỉ cần sửa một nơi.

### 3.1 `result_ready.output.url` (§2.2 trên)

Doc ví dụ `output.url = "https://files.flock.example/t_01H/r_ab12/out.png"` (URL tải xuống) nhưng `task_assign` chỉ cấp `upload_urls.result` (presigned PUT) và không nói cách lấy URL tải xuống. **Giả định:** Nesty gửi `output.url = upload_urls.result` — cùng URL đã PUT thành công; nếu gateway cần URL riêng cho client tải, gateway tự ánh xạ từ URL upload. Khi hub có trường riêng (vd `download_url` trong `task_assign`), sửa tại `NestClient.#runTask`.

### 3.2 `task_sync` (§4)

Doc: "gateway báo hủy hoặc giao lại để đồng bộ trạng thái", không có schema. **Giả định:**

```ts
{ tasks: [{ task_id: string; status: "active" | "cancelled" | "reassigned" }] }
```

Nesty giữ task có `status === "active"`; mọi task local đang chạy không có trong danh sách hoặc status khác `active` → abort + xoá thư mục. Hiện Nesty **không tự gửi lại** gì sau `task_sync` (hub quyết định giao lại).

### 3.3 `capability_sync` và catalog (§3, §4)

Doc: "Nâng contract → gateway gửi `capability_sync`, Nest xác nhận lại (hoặc tự rời khỏi capability đó)"; `welcome` có thể kèm `capability_sync` khi manifest lỗi hạn. **Giả định:**

```ts
{ catalog: [{ capability_id, contract_version, params_schema?, input_max_mb?, formats? }] }
```

Nesty giữ provider nào có `capability_id` xuất hiện trong catalog với `contract_version` **bằng đúng** contract provider khai báo; còn lại bị rời. Sau đó Nesty gửi `capability_update` với manifest còn lại (cách "xác nhận lại" duy nhất có trong bảng message doc 07 §5). Nếu catalog rỗng, Nesty rời hết.

### 3.4 Lỗi phía Nest (`INPUT_CORRUPT`, quá hạn, lỗi tool) — thiếu message Nest → hub

Doc 07 §6 ghi "quá hạn **báo gateway**, về ABORTED" và §7 ghi "sai checksum → từ chối input, **báo `error: INPUT_CORRUPT`**". Nhưng bảng message §5 chỉ có `error` theo hướng **gw → nest**; không có message nào Nest → gw để báo lỗi. **Giả định:** Nesty chưa gửi message báo lỗi nào; nó abort cục bộ, xoá dữ liệu, ghi log (`task_aborted` với thông điệp `INPUT_CORRUPT: …`, `exec_deadline_exceeded`, `download_failed: …`, `upload_failed: …`, `self_check_failed: …`). Gateway sẽ biết qua việc không nhận `result_ready` trước `exec_deadline`. Khi doc bổ sung `task_failed` / `error` hai chiều, thêm vào `messages.ts` + `#finalize`.

### 3.5 Trạng thái `SUBMITTED` giữa `result_ready` và `task_settled`

Sơ đồ §6 vẽ `UPLOADING ──result_ready──► SETTLED` trong khi bảng nói Nest chờ kết cục sau khi nộp. **Giả định:** thêm phase trung gian `submitted` (đã gửi `result_ready`, chờ `task_settled`); slot vẫn bị giữ trong lúc chờ; `task_settled` đến → `settled`. Phase `submitted` là nội bộ phía Nesty, không có message riêng.

### 3.6 `bid_deadline_ms` và bid trễ

Doc: offer phải được bid trong `bid_deadline_ms` (mặc định 3 s). **Giả định:** Nesty không hẹn giờ theo `bid_deadline_ms`; `offer` → `bid` diễn ra đồng bộ ngay khi nhận (chỉ gồm kiểm tra bộ nhớ + `estimate()` đồng bộ), nếu vì lý do nào đó không gửi được thì bỏ. Nesty chỉ hẹn `pendingBidTtlMs` (60 s) sau khi đã gửi bid để tránh giữ slot mãi khi hub im lặng.

### 3.7 `task_settled` khi đang `BIDDING` hoặc chưa nộp

State machine cho phép `settled` từ `bidding` (hub chốt task cho Nest khác) và từ `submitted`. Nếu `task_settled` đến ở phase khác (vd đang `executing`), Nesty ghi log `settled_ignored` và không làm gì. Khi `settled` từ `bidding`, Nesty ghi `outcome` và dọn slot ngay.

### 3.8 `ping` — chỉ số tải

Doc nói ping kèm "CPU/GPU %, số slot còn trống". **Giả định:** `free_slots` là bắt buộc, `load?: {cpu_pct, gpu_pct|null}` tuỳ chọn. Nesty bản này chưa đo tải nên chỉ gửi `free_slots`.

### 3.9 `outcome` của `task_settled`

Doc chỉ nêu "accepted / lost". **Giả định:** `accepted | rejected | cancelled | failed` — theo mô tả "kết cục: kết quả nào được accept, điểm uy tín thay đổi". Codec từ chối giá trị khác.

### 3.10 `hello.protocol_version` & `welcome.contract_version`

Doc không nói `welcome` có bắt buộc `contract_version` không. **Giả định:** `session_id` bắt buộc; `contract_version` tuỳ chọn, chỉ để log.

### 3.11 Mã đóng WebSocket

Doc không quy định close code. Nesty dùng: `1000` khi `stop()` chủ động; `4000` welcome timeout; `4001` heartbeat timeout; `4002` hub gửi `error` lúc handshake. Mã khác do hub gửi đều dẫn tới reconnect.

### 3.12 `bye` lúc chưa handshake

Nếu socket chưa nhận `welcome`, Nesty không gửi `bye` (doc: "shutdown có chủ đích" sau khi đã ONLINE), chỉ đóng socket.

### 3.13 `capability_update` sau `welcome`

Nếu `welcome.capability_sync` làm rời capability, Nesty gửi `capability_update` ngay sau `welcome`. Hub cần chấp nhận message này ở thời điểm đó.

## 4. State machine task phía Nesty

```
IDLE ──offer──► OFFERED ──bid──► BIDDING ──assign──► DOWNLOADING ──download_complete──► EXECUTING
                    │                │                    │                                  │
                  cancel/          cancel/             cancel/abort                   execute_complete
                  settled          abort                   ▼                                  ▼
                    │                │                 ABORTED ◄──(lỗi bất kỳ)────────── UPLOADING
                    ▼                ▼                    │                                  │ upload_complete
                 ABORTED          ABORTED                 │                                  ▼
                                                          │                              SUBMITTED ──settled──► SETTLED
           mọi phase kết thúc (settled/aborted) ──release──► IDLE
```

- `offered → idle` khi `decline` (hiện chưa dùng vì không có message decline).
- `aborted` và `settled` là trạng thái cuối; `release` đưa về `idle` sau khi đã dọn thư mục.
- Chuyển trạng thái sai ném `IllegalTaskTransitionError`.
- Hằng `TASK_TRANSITIONS` ở `packages/protocol/src/task-state.ts` là nguồn duy nhất; test `task-state.test.ts` phủ toàn bộ bảng.

## 5. Giá trị mặc định của `NestClient`

| Tuỳ chọn | Mặc định | Nguồn |
|---|---|---|
| `pingIntervalMs` | 20 000 | doc 07 §4 |
| `offlineAfterMs` | 60 000 | doc 07 §4 |
| `welcomeTimeoutMs` | 10 000 | Nesty tự chọn |
| `pendingBidTtlMs` | 60 000 | Nesty tự chọn (van an toàn) |
| `uploadAttempts` | 3 | doc 07 §6 |
| `retryBaseDelayMs` | 250 | Nesty tự chọn |
| `backoff` | `{baseMs: 1000, maxMs: 60000, jitter: 0.2}` | doc 07 §4 |
| `maxConcurrentTasks` | `hardware.max_concurrent_tasks` (≥ 1) | doc 07 §2 |
| `recentTasks` | giữ 50 task gần nhất | Nesty tự chọn |

## 6. Bảng đối chiếu nhanh doc 07 → mã nguồn

| Doc 07 | Mã nguồn |
|---|---|
| §2 Hardware manifest | `packages/protocol/src/messages.ts` (`HardwareManifest`), `apps/cli/src/hardware.ts`, `apps/desktop/electron/main.ts` |
| §3 Capability manifest | `CapabilityDeclaration`, `manifestOf`, `declarationOf`; `NestClient.updateProviders`, `#reconcileCapabilities` |
| §4 Vòng đời kết nối | `NestClient.#connect`, `#startPingTimer`, `#scheduleReconnect`; `backoff.ts` |
| §5 Message | `messages.ts`, `codec.ts`, `nest-client.test.ts` |
| §6 Máy trạng thái | `task-state.ts`; `NestClient.#onOffer`, `#onAssign`, `#runTask`, `#onCancel`, `#onSettled` |
| §7 File & dữ liệu | `NestClient.#downloadInputs`, `#uploadWithRetry`, `#finalize` |
| §8 Bảo mật | TLS WSS mặc định của OS; sandbox tool là việc của provider (M3); token desktop qua `safeStorage` |
| §9 REST fallback | **chưa hiện thực** |
