import type { TaskPhase } from '@nesty/protocol';

export function timeAgo(at: number | null | undefined, now: number): string {
  if (!at) return 'chưa có';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 2) return 'vừa xong';
  if (seconds < 60) return `${seconds} giây trước`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  return `${Math.floor(hours / 24)} ngày trước`;
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const PHASE_LABEL: Record<TaskPhase, string> = {
  idle: 'chờ việc',
  offered: 'đang cân nhắc offer',
  bidding: 'đã gửi bid',
  downloading: 'đang tải tệp vào',
  executing: 'đang chạy',
  uploading: 'đang nộp kết quả',
  submitted: 'chờ hub chốt',
  settled: 'đã chốt',
  aborted: 'đã dừng',
};

export const OUTCOME_LABEL: Record<string, string> = {
  accepted: 'được nhận',
  rejected: 'không được chọn',
  cancelled: 'bị huỷ',
  failed: 'lỗi',
};

export function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 10)}…` : id;
}
