# tests/ — QC regression suite (#50)

Suite regression QC cho nesty-app, nằm riêng khỏi code sản phẩm (`apps/`, `packages/`
không đụng). Chạy qua vitest cùng config root (`vitest.config.ts` đã thêm include
`tests/**/*.test.ts`).

## Nội dung

- `e2e/regression.hub.test.ts` — regression qua hub production (#50 AC4):
  - cancel task → refund đúng 1 lần, balance khôi phục
  - double-cancel → 409 CONFLICT, không refund lần 2
  - kênh job WSS: token sai → close 4401
  - kênh job WSS: API key `fk_` → close 4403
  - sanity balance cuối suite

## Chạy

Suite **mặc định SKIP** (không đụng network khi `npm test` thường). Để chạy thật:

```sh
QC50_E2E=1 QC50_USER_JSON=/path/to/user.json npx vitest run tests/e2e
```

- `user.json`: `{"owner_key": "fk_…", "prov_key": "fk_…", …}` — **1 user test duy nhất**,
  tạo trước bằng tay hoặc script chuẩn bị riêng (IAM rate limit register 3/giờ/IP —
  suite KHÔNG BAO GIỜ register).
- Override endpoint: `QC50_CONSOLE` (mặc định `https://flocky.nolanle.dev`),
  `QC50_HUB_WSS` (mặc định `wss://api-flocky.nolanle.dev/nest/ws`).

## Quy ước phòng

- Branch QC: `qa/…` từ main — KHÔNG commit thẳng main; Max review → merge.
- Phạm vi ghi của QC: chỉ `tests/` + file cấu hình test.
- Script smoke deploy-gate (`scripts/smoke-e2e.mjs`) nằm ở infrastructure repo —
  giữ nguyên vị trí, không nhân bản vào đây.
