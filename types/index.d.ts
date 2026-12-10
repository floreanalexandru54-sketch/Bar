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

/** Where the Master prompt button stands. */
export type MasterBarMaster = {
  phase: 'idle' | 'working' | 'done' | 'error'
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
