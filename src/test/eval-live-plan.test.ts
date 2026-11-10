import { describe, expect, it } from 'vitest';
import { CONVERSATIONS } from './eval/conversations';
import type { Result } from './eval/harness';
import {
  clarificationCounts,
  parseLiveArgs,
  plannedCalls,
  selectConversations,
} from './eval/live-plan';

describe('live Gemini evaluation planning (no model calls)', () => {
  it('parses a dry run, a budget and a selection; rejects anything else', () => {
    expect(parseLiveArgs([])).toEqual({ dryRun: false, budget: null, only: [] });
    expect(parseLiveArgs(['--dry-run', '--budget=12', '--only=a, period_basis'])).toEqual({
      dryRun: true,
      budget: 12,
      only: ['a', 'period_basis'],
    });
    for (const bad of ['--budget=0', '--budget=-3', '--budget=2.5', '--budget=x', '--all'])
      expect(typeof parseLiveArgs([bad])).toBe('string');
  });

  it('selects by id or category, never a turn the route must refuse, and names unknowns', () => {
    const all = selectConversations(CONVERSATIONS, []) as typeof CONVERSATIONS;
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((c) => !c.turns.some((t) => t.rejected))).toBe(true);
    const one = selectConversations(CONVERSATIONS, [all[0].id]) as typeof CONVERSATIONS;
    expect(one.map((c) => c.id)).toEqual([all[0].id]);
    const cat = selectConversations(CONVERSATIONS, ['period_basis']) as typeof CONVERSATIONS;
    expect(cat.length).toBeGreaterThan(0);
    expect(cat.every((c) => c.category === 'period_basis')).toBe(true);
    expect(selectConversations(CONVERSATIONS, ['no-such-thing'])).toMatch(/no-such-thing/);
  });

  it('counts one model call per turn', () => {
    const cat = selectConversations(CONVERSATIONS, ['period_basis']) as typeof CONVERSATIONS;
    expect(plannedCalls(cat)).toBe(cat.reduce((n, c) => n + c.turns.length, 0));
    expect(plannedCalls([])).toBe(0);
  });

  it('counts only the app’s own clarifying questions about amounts', () => {
    const result = (replies: string[]) => ({ id: 'x', replies }) as unknown as Result;
    expect(
      clarificationCounts([
        result([
          'I can’t tell whether $9000 is before or after tax, and I only use take-home pay.',
          'I only use monthly amounts, and I won’t convert $500 a week for you.',
          'What else should I know?',
        ]),
      ]),
    ).toEqual([{ id: 'x', questions: 2 }]);
  });
});
