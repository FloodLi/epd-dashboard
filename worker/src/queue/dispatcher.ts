// 多屏串行推送队列状态机（跑在 Gateway DO 内，见 Doc/PLAN-Worker.md §8）。
// 只负责状态与持久化；渲染 / WebSocket 发送由 DO 调度。
// 零 Cloudflare 运行时依赖（storage 仅需 get/put），可在 Node 单测中直接使用。

import type { TemplateName } from '../render/templates/index.ts';

export const JOB_STATES = [
  'PENDING',
  'SENT',
  'WRITING_B',
  'WRITING_R',
  'REFRESHING',
  'DONE',
  'FAILED',
] as const;
export type JobState = (typeof JOB_STATES)[number];
export type ActiveJobState = 'SENT' | 'WRITING_B' | 'WRITING_R' | 'REFRESHING';

export interface QueueJob {
  id: string;
  alias: string;
  advName: string;
  modelId: number;
  width: number;
  height: number;
  color: number;
  template: TemplateName;
  city: string;
  lon: number | null;
  lat: number | null;
  state: JobState;
  retries: number;
  createdAt: number;
  startedAt: number | null;
  stateAt: number;
}

export interface QueueError {
  alias: string;
  message: string;
  at: number;
}

export interface QueueState {
  current: QueueJob | null;
  pending: QueueJob[];
  lastError: QueueError | null;
}

export interface QueueStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export const JOB_TIMEOUTS: Record<ActiveJobState, number> = {
  SENT: 15_000,
  WRITING_B: 45_000,
  WRITING_R: 45_000,
  REFRESHING: 30_000,
};

export const TOTAL_JOB_TIMEOUT_MS = 150_000;
export const MAX_RETRIES = 2;
export const OFFLINE_POLL_MS = 30_000;

export interface DispatcherOptions {
  timeouts?: Partial<Record<ActiveJobState, number>>;
  totalTimeoutMs?: number;
  maxRetries?: number;
}

export type AckOutcome =
  | { kind: 'progress'; job: QueueJob; state: ActiveJobState }
  | { kind: 'success'; job: QueueJob }
  | { kind: 'retry'; job: QueueJob; message: string }
  | { kind: 'failed'; job: QueueJob; message: string }
  | { kind: 'ignored' };

export type TimeoutOutcome =
  | { kind: 'idle' }
  | { kind: 'offline'; job: QueueJob }
  | { kind: 'active'; job: QueueJob }
  | { kind: 'retry'; job: QueueJob; message: string }
  | { kind: 'failed'; job: QueueJob; message: string };

export interface AckLike {
  id: string;
  dev?: string;
  stage: 'connected' | 'written' | 'refreshed';
  plane?: 'B' | 'R';
  ok?: boolean;
  err?: string;
}

const ACTIVE_RANK: Record<ActiveJobState, number> = {
  SENT: 0,
  WRITING_B: 1,
  WRITING_R: 2,
  REFRESHING: 3,
};

function isActiveState(state: JobState): state is ActiveJobState {
  return state === 'SENT' || state === 'WRITING_B' || state === 'WRITING_R' || state === 'REFRESHING';
}

function cloneJob(job: QueueJob): QueueJob {
  return { ...job };
}

function cloneState(state: QueueState): QueueState {
  return {
    current: state.current ? cloneJob(state.current) : null,
    pending: state.pending.map(cloneJob),
    lastError: state.lastError ? { ...state.lastError } : null,
  };
}

function normalizeLoaded(raw: unknown): QueueState {
  if (typeof raw !== 'object' || raw === null) {
    return { current: null, pending: [], lastError: null };
  }
  const r = raw as Partial<QueueState>;
  const pending = Array.isArray(r.pending)
    ? r.pending.filter((j): j is QueueJob => !!j && typeof j === 'object' && typeof (j as QueueJob).id === 'string')
    : [];
  const current = r.current && typeof r.current === 'object' && typeof r.current.id === 'string'
    ? r.current
    : null;
  const lastError = r.lastError && typeof r.lastError === 'object' ? r.lastError : null;
  return { current, pending, lastError };
}

function truncateMessage(message: string): string {
  return String(message ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown error';
}

export class QueueDispatcher {
  private storage: QueueStorage;
  private state: QueueState = { current: null, pending: [], lastError: null };
  private timeouts: Record<ActiveJobState, number>;
  private totalTimeoutMs: number;
  private maxRetries: number;

  constructor(storage: QueueStorage, options: DispatcherOptions = {}) {
    this.storage = storage;
    this.timeouts = { ...JOB_TIMEOUTS, ...(options.timeouts ?? {}) };
    this.totalTimeoutMs = options.totalTimeoutMs ?? TOTAL_JOB_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
  }

  get current(): QueueJob | null {
    return this.state.current;
  }

  get pendingCount(): number {
    return this.state.pending.length;
  }

  get lastError(): QueueError | null {
    return this.state.lastError;
  }

  getState(): QueueState {
    return cloneState(this.state);
  }

  /** DO 启动时恢复持久化状态；未完成的 current 回到 SENT 等待重发。 */
  async init(now: number): Promise<{ recovered: boolean }> {
    let stored: unknown;
    try {
      stored = await this.storage.get<unknown>('queue');
    } catch {
      stored = undefined;
    }
    this.state = normalizeLoaded(stored);
    const cur = this.state.current;
    if (cur && isActiveState(cur.state)) {
      cur.state = 'SENT';
      cur.stateAt = now;
      await this.save();
      return { recovered: true };
    }
    if (cur && !isActiveState(cur.state)) {
      this.state.current = null;
      await this.save();
    }
    return { recovered: false };
  }

  async save(): Promise<void> {
    await this.storage.put('queue', cloneState(this.state));
  }

  /** 入队；同一别名的 pending 只留最新一条。 */
  async enqueue(job: QueueJob, now: number): Promise<{ replaced: boolean }> {
    const existingIndex = this.state.pending.findIndex((j) => j.alias === job.alias);
    const replaced = existingIndex >= 0;
    if (replaced) this.state.pending.splice(existingIndex, 1);
    this.state.pending.push({
      ...job,
      state: 'PENDING',
      retries: 0,
      createdAt: now,
      startedAt: null,
      stateAt: now,
    });
    await this.save();
    return { replaced };
  }

  /** 从 pending 取下一个进入 SENT；已有 current 时返回 null。 */
  async takeNext(now: number): Promise<QueueJob | null> {
    if (this.state.current && isActiveState(this.state.current.state)) return null;
    if (this.state.current) this.state.current = null;
    const next = this.state.pending.shift();
    if (!next) return null;
    next.state = 'SENT';
    next.stateAt = now;
    next.startedAt = now;
    next.retries = 0;
    this.state.current = next;
    await this.save();
    return cloneJob(next);
  }

  /** 断线重连 / DO 恢复后：把 current 重新置为 SENT 并允许立即重发（jobId 不变）。 */
  async prepareResend(now: number): Promise<QueueJob | null> {
    const cur = this.state.current;
    if (!cur || !isActiveState(cur.state)) return null;
    cur.state = 'SENT';
    cur.stateAt = now;
    cur.startedAt = now;
    await this.save();
    return cloneJob(cur);
  }

  async recordError(alias: string, message: string, now: number): Promise<void> {
    this.state.lastError = { alias, message: truncateMessage(message), at: now };
    await this.save();
  }

  private async failAttempt(job: QueueJob, message: string, now: number): Promise<AckOutcome> {
    const msg = truncateMessage(message);
    if (job.retries < this.maxRetries) {
      job.retries += 1;
      job.state = 'SENT';
      job.stateAt = now;
      this.state.current = job;
      await this.save();
      return { kind: 'retry', job: cloneJob(job), message: msg };
    }
    return this.failFinal(job, msg, now);
  }

  private async failFinal(job: QueueJob, message: string, now: number): Promise<AckOutcome> {
    const msg = truncateMessage(message);
    this.state.lastError = { alias: job.alias, message: msg, at: now };
    job.state = 'FAILED';
    this.state.current = null;
    await this.save();
    return { kind: 'failed', job: cloneJob(job), message: msg };
  }

  /** 渲染失败等外部错误：走同一重试 / 失败路径。 */
  async failCurrent(message: string, now: number, options: { final?: boolean } = {}): Promise<AckOutcome> {
    const cur = this.state.current;
    if (!cur) return { kind: 'ignored' };
    if (options.final) return this.failFinal(cur, message, now);
    return this.failAttempt(cur, message, now);
  }

  async recordAck(msg: AckLike, now: number): Promise<AckOutcome> {
    const cur = this.state.current;
    if (!cur || !isActiveState(cur.state)) return { kind: 'ignored' };
    if (msg.id !== cur.id) return { kind: 'ignored' };
    if (msg.dev && msg.dev !== cur.advName) return { kind: 'ignored' };

    if (msg.ok === false) {
      return this.failAttempt(cur, msg.err || '网关回报失败', now);
    }

    if (msg.stage === 'refreshed') {
      cur.state = 'DONE';
      this.state.current = null;
      await this.save();
      return { kind: 'success', job: cloneJob(cur) };
    }

    if (msg.stage === 'connected') {
      if (ACTIVE_RANK[cur.state] < ACTIVE_RANK.WRITING_B) {
        cur.state = 'WRITING_B';
        cur.stateAt = now;
        await this.save();
        return { kind: 'progress', job: cloneJob(cur), state: 'WRITING_B' };
      }
      return { kind: 'ignored' };
    }

    if (msg.stage === 'written') {
      if (msg.plane === 'B') {
        if (ACTIVE_RANK[cur.state] < ACTIVE_RANK.WRITING_R) {
          cur.state = 'WRITING_R';
          cur.stateAt = now;
          await this.save();
          return { kind: 'progress', job: cloneJob(cur), state: 'WRITING_R' };
        }
        return { kind: 'ignored' };
      }
      if (msg.plane === 'R') {
        if (ACTIVE_RANK[cur.state] < ACTIVE_RANK.REFRESHING) {
          cur.state = 'REFRESHING';
          cur.stateAt = now;
          await this.save();
          return { kind: 'progress', job: cloneJob(cur), state: 'REFRESHING' };
        }
        return { kind: 'ignored' };
      }
    }

    return { kind: 'ignored' };
  }

  /**
   * 检查超时：
   * - 网关离线时暂停单阶段超时（保留 current，重连后重发）；
   * - 在线时先看总时长 150 s（直接 FAILED，不重试），再看各阶段超时（重试 ≤2 次）。
   */
  async checkTimeout(now: number, online: boolean): Promise<TimeoutOutcome> {
    const cur = this.state.current;
    if (!cur) return { kind: 'idle' };
    if (!online) return { kind: 'offline', job: cloneJob(cur) };

    const startedAt = cur.startedAt ?? cur.createdAt;
    if (now - startedAt > this.totalTimeoutMs) {
      const out = await this.failFinal(cur, `任务总超时 ${this.totalTimeoutMs}ms`, now);
      if (out.kind === 'failed') return out;
      return { kind: 'failed', job: out.job, message: out.message };
    }

    if (!isActiveState(cur.state)) return { kind: 'idle' };
    const limit = this.timeouts[cur.state];
    if (now - cur.stateAt > limit) {
      const out = await this.failAttempt(cur, `${cur.state} 阶段超时 ${limit}ms`, now);
      if (out.kind === 'retry') return out;
      if (out.kind === 'failed') return out;
      return { kind: 'active', job: cloneJob(cur) };
    }
    return { kind: 'active', job: cloneJob(cur) };
  }

  /** 下一次队列关键时间点（不含心跳）；无排队/无当前任务时返回 null。 */
  nextDeadline(now: number, online: boolean, offlinePollMs: number = OFFLINE_POLL_MS): number | null {
    const cur = this.state.current;
    if (cur && isActiveState(cur.state)) {
      if (!online) return now + offlinePollMs;
      const startedAt = cur.startedAt ?? cur.createdAt;
      const totalDeadline = startedAt + this.totalTimeoutMs;
      const stageDeadline = cur.stateAt + this.timeouts[cur.state];
      const deadline = Math.min(totalDeadline, stageDeadline);
      return deadline <= now ? now + 1 : deadline;
    }
    if (this.state.pending.length > 0) return now + offlinePollMs;
    return null;
  }
}
