import type { TaskPhase } from '@nesty/protocol';

export function timeAgo(at: number | null | undefined, now: number): string {
  if (!at) return 'never';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 2) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const PHASE_LABEL: Record<TaskPhase, string> = {
  idle: 'waiting for work',
  offered: 'considering offer',
  bidding: 'bid sent',
  downloading: 'downloading input',
  executing: 'running',
  uploading: 'uploading result',
  submitted: 'awaiting settlement',
  settled: 'settled',
  aborted: 'aborted',
};

export const OUTCOME_LABEL: Record<string, string> = {
  accepted: 'accepted',
  rejected: 'not selected',
  cancelled: 'cancelled',
  failed: 'failed',
};

export function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 10)}…` : id;
}
