/** One usage-limit window as the bar shows it. */
export type MasterBarLimit = { percent: number; resetsAt?: string }

/** Claude Code's own figures, as last read, with the moment they were read. */
export type MasterBarSnapshot = {
  readAt: number
  context: { percent?: number; tokens?: number; window: number }
  fiveHour?: MasterBarLimit
  sevenDay?: MasterBarLimit
  cache?: { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h' }
}

/** Where the Master prompt and Council buttons stand (one runs at a time). */
export type MasterBarMaster = {
  phase: 'idle' | 'working' | 'done' | 'error'
  /** Which button the phase belongs to; absent in values stored before Council. */
  mode?: 'master' | 'council'
  /** The council's stage while it works: rewrites, peer review, chairman. */
  stage?: 1 | 2 | 3
  /** The council's combined ranking, best first, e.g. "sonnet 1.3 › opus 1.7". */
  ranking?: string
  /** The draft as it was before the rewrite, for Undo. */
  original?: string
  /** The rewrite that was put in the box, to tell whether it is still there. */
  rewritten?: string
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'master-bar': {
      snapshot: MasterBarSnapshot | null
      master: MasterBarMaster
    }
  }
}
