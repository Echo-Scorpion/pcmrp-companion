import { expect, it } from 'vitest';
import type { InventorySessionState } from './inventorySession';
import { observeResponseTiming, observeViewTiming } from '../lib/acceptanceTiming';
import {
  InventoryTimingRun,
  timingCount,
  timingPercentile,
  timingQueryIsUnfiltered,
} from './inventoryTiming';

function ready(search = ''): InventorySessionState {
  return {
    windowStart: 0,
    query: { search, sort_field: 'partno', sort_dir: 'asc' },
    online: true,
    lastRead: 'connected',
    blocked: false,
    loading: false,
    loadingMore: false,
    message: '',
    view: {
      context: {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      },
      contract: 'companion-v1',
      role: 'Operator',
      generation_id: 'a'.repeat(64),
      policy_revision: '1',
      cursor: '1',
      freshness: { last_load: '2026-10-26T12:00:00Z', is_stale: false, offline: false },
      result: {
        total: 1,
        items: [
          {
            partno: 'UTLN-TEST',
            descript: '',
            parttype: 'FAB',
            onhand: 0,
            area2qty: 0,
            onorder: 0,
            avail: 0,
            system_demand: 1,
            allocated_supply: 0,
            open_purchase_supply: 0,
            to_make: 1,
            locate: '',
            ltime: null,
            lead_days: 5,
            lead_source: 'global_default',
          },
        ],
        planning: {
          as_of_date: '2026-10-26',
          authoritative_path: 'canonical',
          mode: 'canonical',
          policy_version: 'test',
          snapshot_id: 'test',
          writes_permitted: false,
        },
        aggregates: {
          onhand: 0,
          area2qty: 0,
          onorder: 0,
          avail: 0,
          system_demand: 1,
          allocated_supply: 0,
          open_purchase_supply: 0,
          to_make: 1,
        },
      },
    },
  };
}

it('excludes cached, unfinished, offline and different-search render states', () => {
  const state = ready();
  const run = new InventoryTimingRun('');
  const term = run.begin(state, 100);
  expect(run.ready({ ...state, query: { ...state.query, search: term } }, term)).toBe(false);
  const fresh = ready(term);
  expect(run.ready(fresh, term)).toBe(true);
  for (const patch of [
    { loading: true },
    { loadingMore: true },
    { online: false },
    { blocked: true },
    { message: 'Unavailable' },
  ]) {
    expect(run.ready({ ...fresh, ...patch }, term)).toBe(false);
  }
  expect(run.ready(fresh, 'different')).toBe(false);
  expect(() => run.record(fresh, 'different', 200, 'b'.repeat(64))).toThrow('does not match');
});

it('requires unfiltered ascending queries for matched batches', () => {
  const state = ready();
  expect(timingQueryIsUnfiltered(state)).toBe(true);
  for (const query of [
    { type_filter: 'FAB' },
    { quick_filter: 'out_of_stock' as const },
    { column_filters: { parttype: { type: 'set' as const, values: ['FAB'] } } },
    { sort_dir: 'desc' as const },
  ]) {
    expect(timingQueryIsUnfiltered({ ...state, query: { ...state.query, ...query } })).toBe(false);
  }
});

it('alternates real query changes and excludes exactly two first searches from p95', () => {
  const run = new InventoryTimingRun('UTLN*');
  let state = ready('UTLN*');
  for (let i = 0; i < timingCount; i++) {
    const term = run.begin(state, i * 2000);
    expect(term).not.toBe(state.query.search);
    state = ready(term);
    run.record(state, term, i * 2000 + (i < 2 ? 1000 : i), 'b'.repeat(64));
  }
  expect(timingPercentile(run.samples)).toBe(30);
  expect(() => run.begin(state, 99999)).toThrow('already finished');
  expect(() => timingPercentile(run.samples.slice(1))).toThrow('incomplete');
});

it('detects changed results within one selection but permits a freshly published generation', () => {
  const run = new InventoryTimingRun('');
  let state = ready();
  for (let i = 0; i < 2; i++) {
    const term = run.begin(state, 100);
    state = ready(term);
    run.record(state, term, 200, 'b'.repeat(64));
  }
  const term = run.begin(state, 300);
  state = ready(term);
  expect(() => run.record(state, term, 400, 'c'.repeat(64))).toThrow('different results');
  state.view!.generation_id = 'd'.repeat(64);
  state.view!.cursor = '2';
  run.record(state, term, 400, 'c'.repeat(64));
  expect(run.samples.at(-1)?.cursor).toBe('2');
});

it('retains no invalid or empty-result samples', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const state = ready(term);
  expect(() => run.record(state, term, 99, 'b'.repeat(64))).toThrow('Invalid');
  expect(() => run.record(state, term, 200, 'bad')).toThrow('Invalid');
  expect(() => run.record(state, term, 10100, 'b'.repeat(64))).toThrow('deadline');
  state.view!.result.total = 3;
  expect(() => run.record(state, term, 200, 'b'.repeat(64))).toThrow('complete first page');
  state.view!.result.items = [];
  expect(() => run.record(state, term, 200, 'b'.repeat(64))).toThrow('complete first page');
  expect(run.samples).toHaveLength(0);
});

it('separates observed query and result commits without changing elapsed time', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  run.observeCommit(ready('different'), term, 110);
  const loading = { ...ready(term), loading: true, view: null };
  run.observeCommit(loading, term, 250);
  run.observeCommit(loading, term, 260);
  const result = ready(term);
  run.observeCommit(result, term, 340);
  run.observeCommit(result, term, 350);
  run.record(result, term, 375, 'b'.repeat(64));
  expect(run.samples[0]).toMatchObject({
    elapsedMs: 275,
    queryCommitMs: 150,
    resultCommitMs: 240,
  });
  const next = run.begin(result, 400);
  const nextResult = ready(next);
  run.observeCommit(nextResult, next, 440);
  run.record(nextResult, next, 475, 'b'.repeat(64));
  expect(run.samples[1]).toMatchObject({ elapsedMs: 75, queryCommitMs: null, resultCommitMs: 40 });
});

it('does not attribute a prior result commit to a newer response or invent absent observations', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const prior = ready(term);
  run.observeCommit(prior, term, 200);
  const replacement = ready(term);
  run.record(replacement, term, 250, 'b'.repeat(64));
  expect(run.samples[0]).toMatchObject({
    elapsedMs: 150,
    queryCommitMs: null,
    resultCommitMs: null,
  });
});

it('separates a responsive task queue from delayed frames without shortening elapsed time', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const state = ready(term);
  run.observeCommit(state, term, 150);
  run.observeScheduling(state, term, 'postCommitTaskMs', 155);
  run.observeScheduling(state, term, 'firstFrameMs', 450);
  run.observeScheduling(state, term, 'secondFrameMs', 700);
  run.record(state, term, 700, 'b'.repeat(64));
  expect(run.samples[0]).toMatchObject({
    elapsedMs: 600,
    resultCommitMs: 50,
    renderScheduling: { postCommitTaskMs: 55, firstFrameMs: 350, secondFrameMs: 600 },
  });
});

it('keeps absent, late and obsolete scheduling observations null and resets between searches', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const state = ready(term);
  run.observeScheduling(ready('different'), term, 'firstFrameMs', 150);
  run.observeScheduling(state, 'different', 'firstFrameMs', 150);
  run.observeScheduling(state, term, 'postCommitTaskMs', NaN);
  run.observeScheduling(state, term, 'postCommitTaskMs', 99);
  run.observeScheduling(state, term, 'postCommitTaskMs', 251);
  run.record(state, term, 250, 'b'.repeat(64));
  expect(run.samples[0].renderScheduling).toEqual({
    postCommitTaskMs: null,
    firstFrameMs: null,
    secondFrameMs: null,
  });
  const next = run.begin(state, 300);
  const prior = ready(next);
  run.observeScheduling(prior, next, 'firstFrameMs', 350);
  const replacement = ready(next);
  run.record(replacement, next, 400, 'b'.repeat(64));
  expect(run.samples[1].renderScheduling).toEqual({
    postCommitTaskMs: null,
    firstFrameMs: null,
    secondFrameMs: null,
  });
});

it('preserves the first scheduling callback including zero and ignores non-finite clocks', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const state = ready(term);
  run.observeScheduling(state, term, 'postCommitTaskMs', 100);
  run.observeScheduling(state, term, 'postCommitTaskMs', 110);
  run.observeScheduling(state, term, 'firstFrameMs', Infinity);
  run.observeScheduling(state, term, 'secondFrameMs', -Infinity);
  run.record(state, term, 200, 'b'.repeat(64));
  expect(run.samples[0].renderScheduling).toEqual({
    postCommitTaskMs: 0,
    firstFrameMs: null,
    secondFrameMs: null,
  });
});

it('attaches transport only to the exact rendered view without subtracting it from elapsed time', () => {
  const run = new InventoryTimingRun('');
  const term = run.begin(ready(), 100);
  const state = ready(term);
  const response = new Response('{}');
  observeResponseTiming(response, {
    ipcMs: 35,
    nativeHttpMs: 30,
    decodeMs: 2,
    responseReadyAt: 200,
  });
  observeViewTiming(state.view!, response, 203);
  run.observeCommit(state, term, 220);
  run.record(state, term, 250, 'b'.repeat(64));
  expect(run.samples[0]).toMatchObject({
    elapsedMs: 150,
    transport: {
      ipcMs: 35,
      nativeHttpMs: 30,
      decodeMs: 2,
      parseAndValidateMs: 3,
      viewReadyMs: 103,
    },
  });
  const next = run.begin(state, 300);
  const replacement = ready(next);
  run.record(replacement, next, 400, 'b'.repeat(64));
  expect(run.samples[1].transport).toBeNull();
});
