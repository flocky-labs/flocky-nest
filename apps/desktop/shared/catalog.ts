import type { ProviderInfo } from './types.js';

/** Danh mục capability Nesty hiển thị trên bảng điều khiển. */
export const PROVIDER_CATALOG: ProviderInfo[] = [
  {
    id: 'mock.echo',
    label: 'Mock echo',
    description:
      'Sample provider: accepts any file and returns a JSON task summary. For trying the flow — not a real capability.',
    implemented: true,
  },
  {
    id: 'bg_remove',
    label: 'Background removal',
    description:
      'Removes image backgrounds with u2netp running locally (NESTY-AC3/D4). Placeholder model — the production model is pending a decision, tracked as a separate follow-up.',
    implemented: true,
  },
  {
    id: 'transcribe',
    label: 'Transcription',
    description: 'Planned for M2 — needs local Whisper packaging.',
    implemented: false,
  },
  {
    id: 'ocr',
    label: 'Text OCR',
    description: 'Planned for M2 — needs local Tesseract packaging.',
    implemented: false,
  },
];
