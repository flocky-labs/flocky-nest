import { describe, expect, it } from 'vitest';
import {
  IllegalTaskTransitionError,
  TaskStateMachine,
  nextPhase,
  type TaskPhase,
  type TaskTrigger,
} from '../src/index.js';

describe('TaskStateMachine (doc 07 §6)', () => {
  it('happy path: offer → bid → assign → download → execute → upload → result_ready → settled → idle', () => {
    const sm = new TaskStateMachine();
    expect(sm.phase).toBe('idle');
    const steps: Array<[TaskTrigger, TaskPhase]> = [
      ['offer', 'offered'],
      ['bid', 'bidding'],
      ['assign', 'downloading'],
      ['download_complete', 'executing'],
      ['execute_complete', 'uploading'],
      ['upload_complete', 'submitted'],
      ['settled', 'settled'],
      ['release', 'idle'],
    ];
    for (const [trigger, expected] of steps) {
      expect(sm.send(trigger)).toBe(expected);
    }
  });

  it('decline offer → về idle', () => {
    const sm = new TaskStateMachine();
    sm.send('offer');
    expect(sm.send('decline')).toBe('idle');
  });

  it('thua bid (task_settled khi đang BIDDING) → settled → idle', () => {
    const sm = new TaskStateMachine();
    sm.send('offer');
    sm.send('bid');
    expect(sm.send('settled')).toBe('settled');
    expect(sm.isTerminal).toBe(true);
    expect(sm.send('release')).toBe('idle');
  });

  it.each(['offered', 'bidding', 'downloading', 'executing', 'uploading', 'submitted'] as const)(
    'task_cancel khi đang %s → aborted',
    (phase) => {
      const sm = new TaskStateMachine();
      const path: Record<string, TaskTrigger[]> = {
        offered: ['offer'],
        bidding: ['offer', 'bid'],
        downloading: ['offer', 'bid', 'assign'],
        executing: ['offer', 'bid', 'assign', 'download_complete'],
        uploading: ['offer', 'bid', 'assign', 'download_complete', 'execute_complete'],
        submitted: [
          'offer',
          'bid',
          'assign',
          'download_complete',
          'execute_complete',
          'upload_complete',
        ],
      };
      for (const t of path[phase] ?? []) sm.send(t);
      expect(sm.phase).toBe(phase);
      expect(sm.send('cancel')).toBe('aborted');
    },
  );

  it.each(['downloading', 'executing', 'uploading'] as const)(
    'lỗi/timeout khi đang %s → abort',
    (phase) => {
      const upTo: Record<string, TaskTrigger[]> = {
        downloading: ['offer', 'bid', 'assign'],
        executing: ['offer', 'bid', 'assign', 'download_complete'],
        uploading: ['offer', 'bid', 'assign', 'download_complete', 'execute_complete'],
      };
      const sm = new TaskStateMachine();
      for (const t of upTo[phase] ?? []) sm.send(t);
      expect(sm.send('abort')).toBe('aborted');
    },
  );

  it('ném IllegalTaskTransitionError khi transition sai', () => {
    const sm = new TaskStateMachine();
    expect(() => sm.send('assign')).toThrow(IllegalTaskTransitionError);
    expect(sm.phase).toBe('idle');
  });

  it('chỉ task đang active mới isActive; terminal không nhận trigger khác ngoài release', () => {
    const sm = new TaskStateMachine();
    expect(sm.isActive).toBe(false);
    sm.send('offer');
    expect(sm.isActive).toBe(true);
    expect(() => sm.send('settled')).toThrow(IllegalTaskTransitionError);
  });

  it('nextPhase là hàm thuần, không đổi state', () => {
    expect(nextPhase('idle', 'offer')).toBe('offered');
    expect(nextPhase('idle', 'bid')).toBeUndefined();
  });
});
