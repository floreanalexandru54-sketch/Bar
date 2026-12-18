import { expect, test } from 'claude-code/testing'

import {
  aggregateRankings,
  cacheState,
  extractPrompt,
  parseRanking,
  ringGlyph,
  ringsOf,
  snapshotOf,
  standingsText,
} from './register'

const NOW = 1_800_000_000_000

const BAND = {
  plugin: 'master-bar',
  component: 'AbovePrompt',
  requestId: 'master-bar',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const

type Usage = {
  context: { tokens?: number; window: number; percent?: number }
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
  promptCache?: { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h' }
}

const WARM_USAGE: Usage = {
  context: { tokens: 46_000, window: 200_000, percent: 23 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 61.5, resetsAt: new Date(NOW + 2 * 3_600_000).toISOString() },
    { kind: 'seven_day', percentUsed: 9 },
  ],
  promptCache: { isWarm: true, expiresAt: NOW + 47 * 60_000 - 30_000, ttl: '1h' },
}

type TestOn = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const ANSWER = {
  isAnswered: true,
  text: '<prompt>Fix the crash in validateEmail when the email field is empty, add a test for it, and run the suite.</prompt>',
  usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
} as const

/** Stands in for the engine: the clock, the usage figures, the box and the model. */
function engine(
  on: TestOn,
  usage: Usage,
  draft: { text: string },
  answer: (prompt: string) => unknown = () => ANSWER,
) {
  const calls = { model: [] as string[], fills: [] as string[] }
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: { startedAt: NOW - 60_000, ...usage } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'The login form crashes on submit.', toolUses: [] },
      { role: 'assistant', text: 'It throws in validateEmail when the field is empty.', toolUses: [] },
    ],
  }))
  on('prompt.read', () => ({ value: { text: draft.text, cursor: draft.text.length } }))
  on('prompt.fill', (_, e) => {
    calls.fills.push(e.text)
    draft.text = e.text

    return { isFilled: true }
  })
  on('model.complete', (_, e) => {
    calls.model.push(e.prompt)

    return { value: answer(e.prompt) } as never
  })

  return calls
}

test('the figures are read and mapped as the bar draws them', () => {
  const snap = snapshotOf(WARM_USAGE, NOW)
  expect(snap.context.percent).toBe(23)
  expect(snap.fiveHour?.percent).toBe(61.5)
  expect(snap.sevenDay?.percent).toBe(9)
  expect(cacheState(snap.cache, NOW)).toEqual({ isWarm: true, minutes: 47 })
  expect(cacheState(snap.cache, NOW + 50 * 60_000)).toEqual({ isWarm: false })
  expect(cacheState(undefined, NOW)).toEqual({ isWarm: false })
  expect(cacheState({ isWarm: false, ttl: '1h' }, NOW)).toEqual({ isWarm: false })
  expect([0, 10, 23, 50, 70, 95].map(ringGlyph).join('')).toBe('○○◔◑◕●')
  expect(ringGlyph(undefined)).toBe('◌')
  expect(ringsOf(snap, NOW)[1]?.detail).toBe('5-hour limit: 61.5% used, resets in 2h 0m')
  expect(extractPrompt('Sure!\n<prompt>\nDo it well.\n</prompt>')).toBe('Do it well.')
  expect(extractPrompt('```\nDo it well.\n```')).toBe('Do it well.')
})

test('the bar shows the rings and a warm cache with minutes left', async ($, on) => {
  engine(on, WARM_USAGE, { text: '' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /ctx 23%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /5h 62%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /7d 9%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /cache warm 47m/ })).toBeDefined()
    expect(await ui.find({ key: 'master' })).toBeDefined()
    await ui.unmount()
  }
})

test('a cold cache, and no usage limits off a subscription', async ($, on) => {
  engine(
    on,
    {
      context: { window: 200_000 },
      rateLimits: [],
      promptCache: { isWarm: false, ttl: '1h' },
    },
    { text: '' },
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /cache cold/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /5h —/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ctx —/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the bar makes no model call by itself', async ($, on) => {
  const calls = engine(on, WARM_USAGE, { text: 'fix the login bug' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.unmount()
  }
  expect(calls.model).toEqual([])
})

test('Master prompt rewrites the draft back into the box, and Undo restores it', async ($, on) => {
  const draft = { text: '' }
  const calls = engine(on, WARM_USAGE, draft)
  for (const surface of SURFACES) {
    draft.text = 'fix the login bug'
    calls.model.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master' })

    expect(calls.model.length).toBe(1)
    expect(calls.model[0]).toContain('<draft>\nfix the login bug\n</draft>')
    expect(calls.model[0]).toContain('validateEmail')
    expect(draft.text).toBe(
      'Fix the crash in validateEmail when the email field is empty, add a test for it, and run the suite.',
    )

    await ui.press({ key: 'undo' })
    expect(draft.text).toBe('fix the login bug')
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
    await ui.unmount()
  }
})

test('an empty draft calls no model', async ($, on) => {
  const calls = engine(on, WARM_USAGE, { text: '   ' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })
  expect(calls.model).toEqual([])
  expect(calls.fills).toEqual([])
  await ui.unmount()
})

test('edits made while rewriting are never overwritten', async ($, on) => {
  const draft = { text: 'fix the login bug' }
  const calls = engine(on, WARM_USAGE, draft, () => {
    draft.text = 'fix the login bug, and the signup one'

    return ANSWER
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })
  expect(calls.fills).toEqual([])
  expect(draft.text).toBe('fix the login bug, and the signup one')
  expect(await ui.find({ type: 'Text', text: /draft changed/ })).toBeDefined()
  await ui.unmount()
})

test('a failed model call leaves the draft as typed', async ($, on) => {
  const draft = { text: 'fix the login bug' }
  const calls = engine(on, WARM_USAGE, draft, () => ({
    isAnswered: false,
    reason: 'api-error',
    status: 529,
    error: 'overloaded',
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }))
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })
  expect(calls.fills).toEqual([])
  expect(draft.text).toBe('fix the login bug')
  expect(await ui.find({ type: 'Text', text: /overloaded/ })).toBeDefined()
  await ui.unmount()
})

/* ------------------------------------------------------------------ */
/* Council                                                              */
/* ------------------------------------------------------------------ */

const USAGE0 = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const answered = (text: string) => ({ isAnswered: true, text, usage: USAGE0 })
const failed = { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE0 }

type Call = { model: string; system: string; prompt: string }

/** A council where each member's rewrite names it, every review ranks B › A › C, and the chair answers. */
function council(on: TestOn, draft: { text: string }, chair: (call: Call) => unknown = () => answered('<prompt>CHAIR FINAL</prompt>')) {
  const calls: Call[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({ value: [] }))
  on('prompt.read', () => ({ value: { text: draft.text, cursor: draft.text.length } }))
  on('prompt.fill', (_, e) => {
    draft.text = e.text

    return { isFilled: true }
  })
  on('model.complete', (_, e) => {
    const call = { model: e.model, system: e.system ?? '', prompt: e.prompt }
    calls.push(call)
    if (call.system.startsWith('You chair')) return { value: chair(call) } as never
    if (call.system.startsWith('You sit on a council')) {
      return { value: answered('A is fine. B is best. C invents a file.\n\nFINAL RANKING:\n1. Candidate B\n2. Candidate A\n3. Candidate C') } as never
    }

    return { value: answered(`<prompt>rewrite by ${e.model}</prompt>`) } as never
  })

  return calls
}

test('a review ranking is parsed and the rankings are combined', () => {
  const labels = ['A', 'B', 'C']
  expect(parseRanking('B is good, Candidate A less.\nFINAL RANKING:\n1. Candidate C\n2. Candidate A\n3. Candidate B', labels)).toEqual(['C', 'A', 'B'])
  expect(parseRanking('final ranking:\n1. candidate b\n2. Candidate Z\n3. Candidate B', labels)).toEqual(['B'])
  const standings = aggregateRankings(
    [['B', 'A', 'C'], ['B', 'C', 'A'], ['A', 'B']],
    [
      { label: 'A', model: 'opus' },
      { label: 'B', model: 'sonnet' },
      { label: 'C', model: 'haiku' },
    ],
  )
  expect(standings.map(s => s.label)).toEqual(['B', 'A', 'C'])
  expect(standingsText(standings)).toBe('sonnet 1.3 › opus 2.0 › haiku 2.5')
})

test('Council runs three stages, puts the chairman\'s prompt in the box, and Undo restores the draft', async ($, on) => {
  const draft = { text: '' }
  const calls = council(on, draft)
  for (const surface of SURFACES) {
    draft.text = 'fix the login bug'
    calls.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'council' })

    const rewrites = calls.filter(c => c.system.startsWith('You rewrite'))
    const reviews = calls.filter(c => c.system.startsWith('You sit on a council'))
    const chair = calls.filter(c => c.system.startsWith('You chair'))
    expect(rewrites.map(c => c.model)).toEqual(['opus', 'sonnet', 'haiku'])
    expect(reviews.length).toBe(3)
    // Reviewers see the rewrites anonymized, never which model wrote which.
    expect(reviews[0]?.prompt).toContain('<candidate label="B">\nrewrite by sonnet\n</candidate>')
    expect(reviews[0]?.prompt).not.toContain('Candidate B (sonnet)')
    expect(chair.length).toBe(1)
    expect(chair[0]?.model).toBe('claude-opus-5-5')
    expect(chair[0]?.prompt).toContain('1. Candidate B (average place 1.00)')

    expect(draft.text).toBe('CHAIR FINAL')
    expect(await ui.find({ type: 'Text', text: /council: sonnet 1\.0 › opus 2\.0 › haiku 3\.0/ })).toBeDefined()
    await ui.press({ key: 'undo' })
    expect(draft.text).toBe('fix the login bug')
    await ui.unmount()
  }
})

test('if the chairman fails, the best-ranked rewrite goes in the box', async ($, on) => {
  const draft = { text: 'fix the login bug' }
  council(on, draft, () => failed)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'council' })
  expect(draft.text).toBe('rewrite by sonnet')
  await ui.unmount()
})

test('a council where no member answers leaves the draft as typed', async ($, on) => {
  const draft = { text: 'fix the login bug' }
  const calls: string[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.messages', () => ({ value: [] }))
  on('prompt.read', () => ({ value: { text: draft.text, cursor: draft.text.length } }))
  on('model.complete', (_, e) => {
    calls.push(e.model)

    return { value: failed } as never
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'council' })
  expect(calls).toEqual(['opus', 'sonnet', 'haiku'])
  expect(draft.text).toBe('fix the login bug')
  expect(await ui.find({ type: 'Text', text: /no council member answered/ })).toBeDefined()
  await ui.unmount()
})

test('an empty draft convenes no council', async ($, on) => {
  const calls = council(on, { text: '  ' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'council' })
  expect(calls).toEqual([])
  await ui.unmount()
})
