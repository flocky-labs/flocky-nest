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
      'Removes image backgrounds with ISNet running locally via ONNX (doc 11 §11, pipelines). Model files are sha256-pinned in a manifest and verified before load.',
    implemented: true,
  },
  {
    id: 'upscale_2x',
    label: 'Image upscale 2×',
    description:
      'Upscales images 2× with Real-ESRGAN running locally via ONNX (doc 11 §11, pipelines). Tiled inference keeps memory flat on large inputs.',
    implemented: true,
  },
  {
    id: 'upscale_4x',
    label: 'Image upscale 4×',
    description:
      'Upscales images 4× with Real-ESRGAN running locally via ONNX (doc 11 §11, pipelines). Tiled inference keeps memory flat on large inputs.',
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
