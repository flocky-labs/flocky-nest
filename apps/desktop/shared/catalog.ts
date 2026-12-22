import type { ProviderInfo } from './types.js';

/** Danh mục capability Nesty hiển thị trên bảng điều khiển. */
export const PROVIDER_CATALOG: ProviderInfo[] = [
  {
    id: 'mock.echo',
    label: 'Mock echo',
    description:
      'Provider mẫu: nhận mọi tệp, trả về JSON tóm tắt task. Chỉ dùng để thử luồng, không phải năng lực thật.',
    implemented: true,
  },
  {
    id: 'bg_remove',
    label: 'Tách nền',
    description:
      'Tách nền ảnh bằng u2netp chạy local (NESTY-AC3/D4). Model placeholder — model chính thức chờ Nolan chốt, follow-up riêng.',
    implemented: true,
  },
  {
    id: 'transcribe',
    label: 'Chép âm thanh',
    description: 'Dự kiến ở M2 — cần đóng gói Whisper local.',
    implemented: false,
  },
  {
    id: 'ocr',
    label: 'OCR văn bản',
    description: 'Dự kiến ở M2 — cần đóng gói Tesseract local.',
    implemented: false,
  },
];
