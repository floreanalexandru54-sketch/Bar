import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionUsage } from 'claude-code'

import type { MasterBarLimit, MasterBarMaster, MasterBarSnapshot } from '../types'

// What the bar draws from. Both live in $.state, so a reload keeps them.
const snapshot = atom({ plugin: 'master-bar', key: 'snapshot' } as const, null)
const master = atom({ plugin: 'master-bar', key: 'master' } as const, {
  phase: 'idle',
} as MasterBarMaster)

// How often the bar re-reads Claude Code's figures, so the cache's minutes
// count down between turns. `$.session.usage()` with no argument is free:
// it reads the status line's numbers and sends nothing to any model.
const REFRESH_MS = 20_000

/* ------------------------------------------------------------------ */
/* Reading Claude Code's own numbers                                   */
/* ------------------------------------------------------------------ */

function limitOf(usage: Pick<SessionUsage, 'rateLimits'>, kind: string): MasterBarLimit | undefined {
  const found = usage.rateLimits.find(limit => limit.kind === kind)

  return found === undefined
    ? undefined
    : { percent: found.percentUsed, resetsAt: found.resetsAt }
}

export function snapshotOf(
  usage: Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache'>,
  readAt: number,
): MasterBarSnapshot {
  const cache = usage.promptCache

  return {
    readAt,
    context: {
      percent: usage.context.percent,
      tokens: usage.context.tokens,
      window: usage.context.window,
    },
    fiveHour: limitOf(usage, 'five_hour'),
    sevenDay: limitOf(usage, 'seven_day'),
    cache:
      cache === undefined
        ? undefined
        : { isWarm: cache.isWarm, expiresAt: cache.expiresAt, ttl: cache.ttl },
  }
}

async function refresh($: EngineInterface): Promise<void> {
  const usage = await $.session.usage()
  const now = await $.clock.now()
  await update($, snapshot, () => snapshotOf(usage, now))
}

/** Warm with whole minutes left, or cold, at the moment `now`. */
export function cacheState(
  cache: MasterBarSnapshot['cache'],
  now: number,
): { isWarm: true; minutes: number } | { isWarm: false } {
  if (cache === undefined || !cache.isWarm || cache.expiresAt === undefined) {
    return { isWarm: false }
  }

  const leftMs = cache.expiresAt - now

  return leftMs <= 0 ? { isWarm: false } : { isWarm: true, minutes: Math.ceil(leftMs / 60_000) }
}

/* ------------------------------------------------------------------ */
/* Master prompt: the one place this mod calls a model                  */
/* ------------------------------------------------------------------ */

const REWRITE_SYSTEM = `You rewrite a draft prompt that a developer is about to send to Claude Code, an agentic coding assistant that works inside their project with tools (it reads and edits files, runs commands and tests).

Turn the draft into a stronger, more ambitious prompt that gets a better result on the first try, while keeping exactly what the developer wants:
- Lead with the goal, and the reason behind it when the draft or the conversation shows one.
- Make the scope and the deliverables concrete. Resolve vague references ("it", "that bug", "the file") from the recent conversation when it makes them clear.
- Raise the bar where it serves the goal: completeness, edge cases, error handling, tests, polish, and a clear way to verify the work is done (run the tests, try it, show the output).
- Ask Claude to investigate first (read the relevant code, reproduce the problem) where the draft depends on facts it does not state. Never invent file names, functions, APIs, versions or requirements that are not in the draft or the conversation.
- Keep every constraint, preference, path, code snippet, @mention and URL from the draft verbatim. If the draft starts with a slash command, keep it first.
- Keep the developer's voice: first person, addressed to Claude, plain and direct. No flattery, no role-play preamble ("You are an expert..."), no headings unless the prompt is long enough to need them.
- Keep it proportional: a one-line draft becomes a tight paragraph or a short list, not an essay.
- Write in the draft's language.

Reply with the rewritten prompt alone, inside <prompt></prompt>, and nothing else.`

const CONTEXT_MESSAGES = 6
const CONTEXT_CHARS = 1_500

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/** The model's reply, unwrapped from <prompt> tags or a stray code fence. */
export function extractPrompt(reply: string): string {
  const tagged = /<prompt>([\s\S]*?)<\/prompt>/i.exec(reply)
  let text = (tagged?.[1] ?? reply).trim()
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text)
  if (fenced?.[1] !== undefined) text = fenced[1].trim()

  return text
}

async function recentConversation($: EngineInterface): Promise<string> {
  const rows = await $.session.messages({ last: CONTEXT_MESSAGES })
  if (!Array.isArray(rows)) return ''

  return rows
    .filter(row => row.text.trim() !== '')
    .map(row => `${row.role === 'user' ? 'Developer' : 'Claude'}: ${clip(row.text.trim(), CONTEXT_CHARS)}`)
    .join('\n\n')
}

type Ask = { system: string; prompt: string; maxTokens?: number }

function requestOf(ask: Ask) {
  return {
    system: ask.system,
    prompt: ask.prompt,
    maxTokens: ask.maxTokens ?? 4_096,
    effort: 'medium' as const,
    timeoutMs: 120_000,
  }
}

async function complete($: EngineInterface, ask: Ask) {
  const request = requestOf(ask)
  // The session's own model first, then Opus if that name is not one the
  // completion call takes.
  const sessionModel = await $.session.model().catch(() => '')
  if (sessionModel !== '') {
    try {
      const result = await $.model.complete({ ...request, model: sessionModel })
      if (result.isAnswered || result.reason !== 'api-error' || result.error !== 'invalid_request') {
        return result
      }
    } catch {
      // Refused before sending (a model name it does not know): fall through.
    }
  }

  return $.model.complete({ ...request, model: 'opus' })
}

/** The draft, with the recent conversation before it when there is one. */
async function draftPrompt($: EngineInterface, draft: string): Promise<string> {
  const conversation = await recentConversation($).catch(() => '')

  return (
    (conversation === '' ? '' : `<recent_conversation>\n${conversation}\n</recent_conversation>\n\n`) +
    `<draft>\n${draft}\n</draft>`
  )
}

let isRunning = false

async function setMaster($: EngineInterface, value: MasterBarMaster): Promise<void> {
  await update($, master, () => value)
}

export async function runMaster($: EngineInterface): Promise<void> {
  if (isRunning) return
  const draft = (await $.prompt.read()).text
  if (draft.trim() === '') {
    $.ui.toast('Master prompt: type a draft in the prompt box first.')
    return
  }

  isRunning = true
  await setMaster($, { phase: 'working', mode: 'master' })
  try {
    const prompt = await draftPrompt($, draft)
    const result = await complete($, { system: REWRITE_SYSTEM, prompt })

    if (!result.isAnswered) {
      const why = result.reason === 'api-error' ? `API error (${result.error})` : result.reason
      await setMaster($, { phase: 'error', note: why })
      $.ui.toast(`Master prompt failed: ${why}. Your draft is unchanged.`)
      return
    }

    const rewritten = extractPrompt(result.text)
    if (rewritten === '') {
      await setMaster($, { phase: 'error', note: 'empty reply' })
      $.ui.toast('Master prompt came back empty. Your draft is unchanged.')
      return
    }

    // Never write over edits the person made while the model was working.
    const now = (await $.prompt.read()).text
    if (now !== draft) {
      await setMaster($, { phase: 'error', note: 'draft changed' })
      $.ui.toast('Master prompt: the draft changed while rewriting, so it was left as you typed it. Press again.')
      return
    }

    const filled = await $.prompt.fill({ text: rewritten, mode: 'replace' })
    if (!filled.isFilled) {
      await setMaster($, { phase: 'error', note: filled.refusal ?? 'box refused' })
      $.ui.toast('Master prompt: the prompt box did not take the rewrite.')
      return
    }

    await setMaster($, { phase: 'done', mode: 'master', original: draft, rewritten })
  } catch (error) {
    await setMaster($, { phase: 'error', note: 'failed' })
    $.ui.toast('Master prompt failed. Your draft is unchanged.')
    throw error
  } finally {
    isRunning = false
  }
}

/* ------------------------------------------------------------------ */
/* Council: the LLM Council idea (karpathy/llm-council) on the draft    */
/* ------------------------------------------------------------------ */
//
// Stage 1: each council member rewrites the draft on its own.
// Stage 2: each member reads the rewrites, anonymized as Candidate A, B, …,
//          reviews them and ranks them, so nobody can favour its own.
// Stage 3: the chairman (the session's model, else Opus) reads the rewrites,
//          the reviews and the combined ranking and writes the final prompt.
// A member that fails is left out; if the chairman fails, the best-ranked
// rewrite goes in the box instead.

export const COUNCIL_MODELS = ['opus', 'sonnet', 'haiku'] as const

const REVIEW_SYSTEM = `You sit on a council that rewrites a developer's draft prompt for Claude Code, an agentic coding assistant. Several council members rewrote the same draft independently, under these rules:

<rewrite_rules>
${REWRITE_SYSTEM.slice(0, REWRITE_SYSTEM.indexOf('Reply with')).trim()}
</rewrite_rules>

The rewrites are anonymized as Candidate A, Candidate B, and so on. Judge them only on the rules and on how well each keeps what the developer actually wants. Penalize any candidate that invents files, APIs or requirements, drops a constraint from the draft, or changes its intent.

First, for each candidate, say in a sentence or two what it does well and what it does poorly. Then end your reply with the ranking, best first, in exactly this form and with nothing after it:

FINAL RANKING:
1. Candidate C
2. Candidate A
3. Candidate B`

const CHAIR_SYSTEM = `You chair a council that rewrites a developer's draft prompt for Claude Code, an agentic coding assistant. Council members each rewrote the draft, then reviewed and ranked each other's rewrites anonymously.

Write the single best rewrite: start from the strongest candidates, take what the reviews praise, fix what they criticize, and resolve disagreements in favour of what the draft and the conversation actually say. The rewrite must follow these rules:

<rewrite_rules>
${REWRITE_SYSTEM}
</rewrite_rules>`

/** Candidate A, B, C, … for the n-th rewrite. */
export function labelOf(index: number): string {
  return String.fromCharCode(65 + index)
}

/** The labels a review ranked, best first, read from its FINAL RANKING. */
export function parseRanking(review: string, labels: readonly string[]): string[] {
  const at = review.toUpperCase().lastIndexOf('FINAL RANKING')
  const section = at === -1 ? review : review.slice(at)
  const ranked: string[] = []
  for (const match of section.matchAll(/Candidate\s+([A-Z])\b/gi)) {
    const label = (match[1] ?? '').toUpperCase()
    if (labels.includes(label) && !ranked.includes(label)) ranked.push(label)
  }

  return ranked
}

export type CouncilStanding = { label: string; model: string; average: number; votes: number }

/** Average place of each candidate across the reviews, best first. */
export function aggregateRankings(
  rankings: readonly (readonly string[])[],
  candidates: readonly { label: string; model: string }[],
): CouncilStanding[] {
  return candidates
    .map(candidate => {
      const places = rankings
        .map(ranking => ranking.indexOf(candidate.label))
        .filter(place => place !== -1)
        .map(place => place + 1)
      const average = places.length === 0 ? Infinity : places.reduce((a, b) => a + b, 0) / places.length

      return { label: candidate.label, model: candidate.model, average, votes: places.length }
    })
    .sort((a, b) => a.average - b.average)
}

export function standingsText(standings: readonly CouncilStanding[]): string {
  return standings
    .map(s => `${s.model}${Number.isFinite(s.average) ? ` ${s.average.toFixed(1)}` : ''}`)
    .join(' › ')
}

async function ask($: EngineInterface, model: string, request: Ask): Promise<string | undefined> {
  try {
    const result = await $.model.complete({ ...requestOf(request), model })

    return result.isAnswered && result.text.trim() !== '' ? result.text : undefined
  } catch {
    return undefined
  }
}

function candidatesBlock(candidates: readonly { label: string; text: string }[]): string {
  return candidates
    .map(c => `<candidate label="${c.label}">\n${c.text}\n</candidate>`)
    .join('\n\n')
}

export async function runCouncil($: EngineInterface): Promise<void> {
  if (isRunning) return
  const draft = (await $.prompt.read()).text
  if (draft.trim() === '') {
    $.ui.toast('Council: type a draft in the prompt box first.')
    return
  }

  isRunning = true
  try {
    const base = await draftPrompt($, draft)

    // Stage 1: independent rewrites.
    await setMaster($, { phase: 'working', mode: 'council', stage: 1 })
    const first = await Promise.all(
      COUNCIL_MODELS.map(async model => {
        const reply = await ask($, model, { system: REWRITE_SYSTEM, prompt: base })
        const text = reply === undefined ? '' : extractPrompt(reply)

        return text === '' ? undefined : { model: model as string, text }
      }),
    )
    const candidates = first
      .filter((c): c is { model: string; text: string } => c !== undefined)
      .map((c, i) => ({ ...c, label: labelOf(i) }))
    if (candidates.length === 0) {
      await setMaster($, { phase: 'error', mode: 'council', note: 'no council member answered' })
      $.ui.toast('Council failed: no member answered. Your draft is unchanged.')
      return
    }

    // Stage 2: anonymous peer review, when there is something to compare.
    const labels = candidates.map(c => c.label)
    let reviews: { model: string; text: string; ranking: string[] }[] = []
    if (candidates.length > 1) {
      await setMaster($, { phase: 'working', mode: 'council', stage: 2 })
      const reviewPrompt = `${base}\n\n<candidates>\n${candidatesBlock(candidates)}\n</candidates>`
      const replies = await Promise.all(
        COUNCIL_MODELS.map(async model => {
          const text = await ask($, model, { system: REVIEW_SYSTEM, prompt: reviewPrompt, maxTokens: 2_048 })

          return text === undefined ? undefined : { model: model as string, text, ranking: parseRanking(text, labels) }
        }),
      )
      reviews = replies.filter((r): r is NonNullable<typeof r> => r !== undefined)
    }
    const standings = aggregateRankings(
      reviews.map(r => r.ranking),
      candidates,
    )
    const ranking = standingsText(standings)

    // Stage 3: the chairman's synthesis.
    await setMaster($, { phase: 'working', mode: 'council', stage: 3 })
    const chairPrompt =
      `${base}\n\n<candidates>\n${candidatesBlock(candidates)}\n</candidates>` +
      (reviews.length === 0
        ? ''
        : `\n\n<reviews>\n${reviews.map((r, i) => `<review n="${i + 1}">\n${r.text}\n</review>`).join('\n\n')}\n</reviews>` +
          `\n\n<combined_ranking>\n${standings
            .map((s, i) => `${i + 1}. Candidate ${s.label} (average place ${Number.isFinite(s.average) ? s.average.toFixed(2) : 'unranked'})`)
            .join('\n')}\n</combined_ranking>`)
    const chair = await complete($, { system: CHAIR_SYSTEM, prompt: chairPrompt }).catch(() => undefined)
    let rewritten = chair?.isAnswered === true ? extractPrompt(chair.text) : ''
    let fellBack = false
    if (rewritten === '') {
      const best = candidates.find(c => c.label === standings[0]?.label) ?? candidates[0]
      rewritten = best?.text ?? ''
      fellBack = true
    }

    // Never write over edits the person made while the council was working.
    const now = (await $.prompt.read()).text
    if (now !== draft) {
      await setMaster($, { phase: 'error', mode: 'council', note: 'draft changed' })
      $.ui.toast('Council: the draft changed while the council worked, so it was left as you typed it. Press again.')
      return
    }

    const filled = await $.prompt.fill({ text: rewritten, mode: 'replace' })
    if (!filled.isFilled) {
      await setMaster($, { phase: 'error', mode: 'council', note: filled.refusal ?? 'box refused' })
      $.ui.toast('Council: the prompt box did not take the rewrite.')
      return
    }

    await setMaster($, { phase: 'done', mode: 'council', original: draft, rewritten, ranking })
    $.ui.toast(
      fellBack
        ? `Council: the chairman did not answer, so the best-ranked rewrite is in the box. Ranking: ${ranking}`
        : `Council done. Ranking: ${ranking}`,
    )
  } catch (error) {
    await setMaster($, { phase: 'error', mode: 'council', note: 'failed' })
    $.ui.toast('Council failed. Your draft is unchanged.')
    throw error
  } finally {
    isRunning = false
  }
}

async function undo($: EngineInterface): Promise<void> {
  const state = await read($, master)
  if (state.original === undefined) return
  await $.prompt.fill({ text: state.original, mode: 'replace' })
  await setMaster($, { phase: 'idle' })
}

/* ------------------------------------------------------------------ */
/* Drawing                                                              */
/* ------------------------------------------------------------------ */

const GREEN = '#3fb950'
const AMBER = '#d29922'
const RED = '#f85149'
const TRACK = '#8b949e55'

export function tone(percent: number): 'success' | 'warning' | 'error' {
  return percent >= 80 ? 'error' : percent >= 50 ? 'warning' : 'success'
}

const HEX = { success: GREEN, warning: AMBER, error: RED } as const

/** A ring drawn in one terminal cell: empty, quarter, half, three quarters, full. */
export function ringGlyph(percent: number | undefined): string {
  if (percent === undefined) return '◌'
  const glyphs = ['○', '◔', '◑', '◕', '●']

  return glyphs[Math.min(4, Math.max(0, Math.round(percent / 25)))] ?? '◌'
}

/** A donut as SVG, for the surfaces that draw it. */
export function ringSvg(percent: number | undefined, color: string): string {
  const r = 7
  const c = 2 * Math.PI * r
  const filled = percent === undefined ? 0 : (Math.min(100, Math.max(0, percent)) / 100) * c

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">` +
    `<circle cx="9" cy="9" r="${r}" fill="none" stroke="${TRACK}" stroke-width="3"/>` +
    `<circle cx="9" cy="9" r="${r}" fill="none" stroke="${color}" stroke-width="3" ` +
    `stroke-linecap="round" stroke-dasharray="${filled.toFixed(2)} ${c.toFixed(2)}" ` +
    `transform="rotate(-90 9 9)"/></svg>`
  )
}

function resetText(resetsAt: string | undefined, now: number): string {
  if (resetsAt === undefined) return ''
  const ms = Date.parse(resetsAt) - now
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.ceil((ms % 3_600_000) / 60_000)

  return hours >= 24
    ? `, resets in ${Math.round(hours / 24)}d`
    : hours > 0
      ? `, resets in ${hours}h ${minutes}m`
      : `, resets in ${minutes}m`
}

export type Ring = { key: string; label: string; percent?: number; detail: string }

export function ringsOf(snap: MasterBarSnapshot | null, now: number): Ring[] {
  const ctx = snap?.context
  const tokens = ctx?.tokens

  return [
    {
      key: 'ctx',
      label: 'ctx',
      percent: ctx?.percent,
      detail:
        ctx === undefined
          ? 'Context window: no reading yet'
          : `Context window: ${tokens === undefined ? 'no reading yet' : `${Math.round(tokens / 1000)}k of ${Math.round(ctx.window / 1000)}k tokens`}`,
    },
    {
      key: '5h',
      label: '5h',
      percent: snap?.fiveHour?.percent,
      detail:
        snap?.fiveHour === undefined
          ? '5-hour limit: no reading (off a subscription, or before the first reply)'
          : `5-hour limit: ${snap.fiveHour.percent}% used${resetText(snap.fiveHour.resetsAt, now)}`,
    },
    {
      key: '7d',
      label: '7d',
      percent: snap?.sevenDay?.percent,
      detail:
        snap?.sevenDay === undefined
          ? '7-day limit: no reading (off a subscription, or before the first reply)'
          : `7-day limit: ${snap.sevenDay.percent}% used${resetText(snap.sevenDay.resetsAt, now)}`,
    },
  ]
}

function percentText(percent: number | undefined): string {
  return percent === undefined ? '—' : `${Math.round(percent)}%`
}

export function cacheText(snap: MasterBarSnapshot | null, now: number): string {
  const state = cacheState(snap?.cache, now)

  return state.isWarm ? `cache warm ${state.minutes}m` : 'cache cold'
}

function masterLabel(state: MasterBarMaster): string {
  return state.phase === 'working' && state.mode !== 'council' ? 'Rewriting…' : 'Master prompt'
}

function councilLabel(state: MasterBarMaster): string {
  return state.phase === 'working' && state.mode === 'council' ? `Council ${state.stage ?? 1}/3…` : 'Council'
}

/** The council's ranking, shown while its rewrite is in the box. */
function councilNote(state: MasterBarMaster): string | undefined {
  return state.phase === 'done' && state.mode === 'council' && state.ranking !== undefined
    ? `council: ${state.ranking}`
    : undefined
}

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await refresh($).catch(() => undefined)
    timer?.cancel()
    timer = $.clock.every(REFRESH_MS, () => {
      void refresh($).catch(() => undefined)
    })

    return result
  })

  // Pushed after each turn, and when a usage window moves a whole point.
  on('session.measure', async ($, e, next) => {
    const now = await $.clock.now()
    await update($, snapshot, () => snapshotOf(e, now))

    return next(e)
  })

  // A prompt sent: the Undo offer is over.
  on('prompt.submit', async ($, e, next) => {
    const state = await read($, master)
    if (state.phase !== 'idle' && state.phase !== 'working') {
      await setMaster($, { phase: 'idle' })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // Ctrl+X then M, at the prompt in the terminal: the same as the button.
  on('ui.key', { component: 'Prompt', key: 'ctrl+x m' }, $ => {
    $.clock.after(0, () => {
      void runMaster($).catch(() => undefined)
    })

    return {}
  })

  // Ctrl+X then C: the Council button.
  on('ui.key', { component: 'Prompt', key: 'ctrl+x c' }, $ => {
    $.clock.after(0, () => {
      void runCouncil($).catch(() => undefined)
    })

    return {}
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const snap = await read($, snapshot)
    const state = await read($, master)
    const now = await $.clock.now()
    const rings = ringsOf(snap, now)
    const cache = cacheState(snap?.cache, now)
    const showUndo = state.phase === 'done' && state.original !== undefined
    const onMaster = () => runMaster($)
    const onCouncil = () => runCouncil($)
    const onUndo = () => undo($)
    const ranked = councilNote(state)

    if (e.surface === 'terminal') {
      const { Box, Text, Button } = $.ui.resolve(e)

      return (
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {rings.map(ring => (
            <Text key={ring.key}>
              <Text color={ring.percent === undefined ? 'inactive' : tone(ring.percent)}>
                {ringGlyph(ring.percent)}
              </Text>{' '}
              <Text dimColor>{ring.label}</Text> {percentText(ring.percent)}
            </Text>
          ))}
          <Text>
            <Text color={cache.isWarm ? 'warning' : 'suggestion'}>{cache.isWarm ? '●' : '○'}</Text>{' '}
            {cacheText(snap, now)}
          </Text>
          <Button key="master" label={masterLabel(state)} variant="primary" onPress={onMaster} />
          <Button key="council" label={councilLabel(state)} onPress={onCouncil} />
          {showUndo ? <Button key="undo" label="Undo" onPress={onUndo} /> : null}
          {ranked !== undefined ? <Text dimColor>{ranked}</Text> : null}
          {state.phase === 'error' && state.note !== undefined ? (
            <Text color="error">{state.note}</Text>
          ) : null}
        </Box>
      )
    }

    const { Box, Text, Button, Svg } = $.ui.resolve(e)

    return (
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2}>
        {rings.map(ring => (
          <Box key={ring.key} flexDirection="row" alignItems="center" gap={1}>
            <Svg
              source={ringSvg(ring.percent, ring.percent === undefined ? TRACK : HEX[tone(ring.percent)])}
              alt={ring.detail}
              width={18}
              height={18}
            />
            <Text size="footnote" tabular>
              <Text dimColor>{ring.label}</Text> {percentText(ring.percent)}
            </Text>
          </Box>
        ))}
        <Box key="cache" flexDirection="row" alignItems="center" gap={1}>
          <Svg
            source={ringSvg(cache.isWarm ? 100 : 0, cache.isWarm ? AMBER : TRACK)}
            alt={cache.isWarm ? `Prompt cache warm, ${cache.minutes} minutes left` : 'Prompt cache cold'}
            width={18}
            height={18}
          />
          <Text size="footnote" tabular color={cache.isWarm ? undefined : 'inactive'}>
            {cacheText(snap, now)}
          </Text>
        </Box>
        <Button key="master" label={masterLabel(state)} variant="primary" onPress={onMaster} />
        <Button key="council" label={councilLabel(state)} onPress={onCouncil} />
        {showUndo ? <Button key="undo" label="Undo" onPress={onUndo} /> : null}
        {ranked !== undefined ? (
          <Text size="footnote" dimColor>
            {ranked}
          </Text>
        ) : null}
        {state.phase === 'error' && state.note !== undefined ? (
          <Text size="footnote" color="error">
            {state.note}
          </Text>
        ) : null}
      </Box>
    )
  })
}

