# Lộ trình Nesty

> Đối chiếu với Phase 3 trong `flock/docs/08-lo-truong.md` (Nest daemon/SDK, CLI trước, 1–2 capability đầu `bg_remove`, `transcribe`) và các câu hỏi mở ở doc 07 §11.

## M0 — Nền tảng giao thức ✅ (v0.1.0)

- `@nesty/protocol`: envelope + 15 loại message, codec validate runtime, state machine vòng đời task, test cho từng loại message và toàn bộ bảng chuyển trạng thái.
- `@nesty/nest-client`: `NestClient` với handshake, heartbeat, reconnect backoff + jitter, `task_sync`, `capability_sync`, bid/assign/execute/upload/result_ready/settled, cancel, deadline, kiểm `sha256` input, retry PUT 3 lần, dọn thư mục tạm, slot & `recentTasks`.
- `CapabilityProvider` + `mock.echo`.
- CLI `nesty run` (headless, an toàn khi Ctrl-C).
- Desktop Electron: form kết nối, sân tổ, năng lực expose, việc gần đây, nhật ký; token qua `safeStorage`; chế độ mô phỏng bằng trình duyệt cho `npm run dev:desktop`.
- Test: 61 test vitest (codec, state machine, backoff, kết nối & vòng đời task với hub giả lập WS + HTTP thật).

## M1 — Sẵn sàng chạy thật với hub (CLI)

1. **Đối chiếu hub khi Phase 2 xong** — chốt các giả định ở [giao-thuc-nest.md §3](giao-thuc-nest.md): `task_sync`, `capability_sync` catalog, `output.url`, message báo lỗi Nest → hub (`INPUT_CORRUPT`, deadline), `task_settled.outcome`. Hiện thực codec phía hub phải khớp doc 07; nếu hub chốt khác, sửa trong `@nesty/protocol`.
2. **Provider thật đầu tiên** (chọn 2 theo doc 08):
   - `bg_remove` (`contract_version "1.0"`): đóng gói rembg/onnxruntime hoặc gọi binary `rembg`; nhận `png/jpg/webp` ≤ 25 MB, trả PNG.
   - `transcribe`: whisper.cpp; nhận `mp3/wav/m4a` ≤ 200 MB, trả JSON/text.
   - Mỗi provider tự kiểm `params` theo `params_schema` của hub (nếu có) và tự đặt `self_check` có ý nghĩa (vd kích thước output khớp input với `bg_remove`).
3. **Cài đặt & cập nhật**: script đăng ký Nest với hub (`POST /nest/register`) hoặc hướng dẫn lấy token từ dashboard; `nesty doctor` kiểm tra token, kết nối, tool, quyền thư mục.
4. **Đóng gói CLI**: binary đơn tệp hoặc package npm có bin; hướng dẫn systemd (Linux) / launchd (macOS) / Task Scheduler (Windows).
5. **HTTP polling fallback** (doc 07 §9) cho mạng chặn WSS: `POST /nest/connect`, `GET /nest/tasks/available`, `POST /nest/tasks/{id}/bid`, `POST /nest/tasks/{id}/result`, `POST /nest/heartbeat`.

## M2 — Desktop hoàn chỉnh

1. **Token an toàn hơn**: hiện `safeStorage` khi có, fallback Base64 khi không; M2 yêu cầu không fallback im lặng — cảnh báo người dùng hoặc từ chối lưu token khi OS không có keychain.
2. **Systray + chạy nền**: đóng cửa sổ vẫn chạy daemon, menu tray trạng thái/bật-tắt nhận việc/thoát.
3. **Cài đặt nâng cao**: sửa `max_concurrent_tasks`, khung giờ `availability`, chọn model, xem `nest/stats` (tỉ lệ thắng bid, tỉ lệ accept, uptime).
4. **Đóng gói phát hành**: electron-builder cho macOS (notarize) / Windows (NSIS) / Linux (AppImage, deb); ký số.
5. **Provider thật trong desktop**: nạp provider đã đóng gói ở M1, hiển thị tiến độ từng task (download %, execute, upload %).
6. **Kiểm thử UI**: thêm Playwright/Storybook cho các trạng thái idle / connecting / online / reconnecting / stopped.

## M3 — Tin cậy, sandbox & vận hành

1. **Sandbox tool** (doc 07 §8): chạy provider trong tiến trình con hoặc container (bubblewrap/nsjail/Docker tuỳ nền tảng), không network ngoài, giới hạn CPU/RAM/thời gian; trả lời câu hỏi mở doc 07 §11 về container runtime.
2. **Audit & xoá chắc chắn**: ghi audit log cục bộ (metadata), xoá an toàn input/output, kiểm tra không còn bản sao sau `finalize`; chống ghi log nội dung.
3. **Đo tải cho `ping.load`**: CPU/GPU %, RAM, ưu tiên job local của chủ máy (preemption — câu hỏi mở doc 07 §11).
4. **Challenge liveness khi reconnect** nếu hub bổ sung (doc 07 §8).
5. **Nhiều Nest trên một máy**: profile riêng, thư mục workdir riêng, supervisor tự khởi động lại.
6. **`error` hai chiều**: gửi báo lỗi chuẩn hoá (`INPUT_CORRUPT`, `EXEC_TIMEOUT`, `SELF_CHECK_FAILED`, `UPLOAD_FAILED`) khi doc/hub chốt message.

## Câu hỏi mở cần hub / Flock trả lời

- Schema chính xác của `task_sync`, `capability_sync` catalog, `welcome.capability_sync` (hiện Nesty tự định nghĩa — [giao-thuc-nest.md §3](giao-thuc-nest.md)).
- `result_ready.output.url`: URL tải xuống hay URL upload? Hub có trả `download_url` riêng trong `task_assign` không?
- Message Nest → hub để báo lỗi/timeout/`INPUT_CORRUPT` (doc 07 §6–§7 nói "báo gateway" nhưng bảng §5 không có).
- `task_settled.outcome`: tập giá trị chính thức (`accepted | lost` hay `accepted | rejected | cancelled | failed`?).
- Close code WebSocket chuẩn (nếu có) và thời hạn hiệu lực của presigned URL upload input (~15 phút theo doc 07 §7) để Nesty đặt hạn tải.
- Có bắt buộc `protocol_version` dạng `"1.0"` không, và gateway có gửi lại version trong `welcome` không?
- Mức ưu tiên HTTP polling fallback; yêu cầu sandbox tối thiểu để được vào mạng.
