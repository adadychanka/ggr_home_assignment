import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { LeaderboardController } from './leaderboard.controller';
import { buildSnapshot, SnapshotStore } from './snapshot';

const takenAt = new Date('2026-12-16T10:00:00Z');

describe('LeaderboardController', () => {
  let store: SnapshotStore;
  let controller: LeaderboardController;

  beforeEach(() => {
    store = new SnapshotStore();
    controller = new LeaderboardController(store);
  });

  const withPlayers = (rows: { playerId: string; points: string }[]): void => {
    store.replace(buildSnapshot(rows, takenAt));
  };

  it('throws 503 before the first snapshot', () => {
    expect(() => controller.get(undefined)).toThrow(ServiceUnavailableException);
  });

  it('returns top without me when the header is absent', () => {
    withPlayers([{ playerId: 'a', points: '10' }]);
    const res = controller.get(undefined);
    expect(res).toEqual({
      snapshotAt: '2026-12-16T10:00:00.000Z',
      top: [{ position: 1, playerId: 'a', points: '10.00' }],
    });
    expect(res).not.toHaveProperty('me');
  });

  it('returns me for a ranked player, also present in top', () => {
    withPlayers([
      { playerId: 'a', points: '10' },
      { playerId: 'b', points: '5' },
    ]);
    const res = controller.get('b');
    expect(res.me).toEqual({ position: 2, points: '5.00' });
    expect(res.top.map((p) => p.playerId)).toContain('b');
  });

  it('returns position null and "0.00" for an unknown player', () => {
    withPlayers([{ playerId: 'a', points: '10' }]);
    expect(controller.get('nobody').me).toEqual({ position: null, points: '0.00' });
  });

  it('rounds points down to 2 places', () => {
    // DECISIONS.md #9: never show more than the player has.
    withPlayers([
      { playerId: 'a', points: '10.809' },
      { playerId: 'b', points: '0.999' },
    ]);
    expect(controller.get(undefined).top.map((p) => p.points)).toEqual(['10.80', '0.99']);
  });

  it.each<[string, string | string[]]>([
    ['empty', ''],
    ['with a space', 'a b'],
    ['65 chars', 'a'.repeat(65)],
    ['repeated header', ['p1', 'p2']],
    ['joined repeated header', 'p1, p2'],
  ])('rejects a header %s with 400', (_, header) => {
    withPlayers([{ playerId: 'a', points: '10' }]);
    expect(() => controller.get(header)).toThrow(BadRequestException);
  });

  it('accepts a 64-char player id', () => {
    withPlayers([{ playerId: 'a', points: '10' }]);
    expect(controller.get('p'.repeat(64)).me).toEqual({ position: null, points: '0.00' });
  });
});
