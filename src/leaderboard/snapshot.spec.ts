import { buildSnapshot } from './snapshot';

const takenAt = new Date('2026-12-16T10:00:00Z');

describe('buildSnapshot', () => {
  it('numbers positions in row order', () => {
    const snapshot = buildSnapshot(
      [
        { playerId: 'a', points: '10.5' },
        { playerId: 'b', points: '3' },
      ],
      takenAt,
    );
    expect(snapshot.takenAt).toBe(takenAt);
    expect(snapshot.top.map((p) => [p.position, p.playerId, p.points.toFixed()])).toEqual([
      [1, 'a', '10.5'],
      [2, 'b', '3'],
    ]);
    expect(snapshot.byPlayer.get('b')?.position).toBe(2);
  });

  it('keeps only the first 100 in top but all players in byPlayer', () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({
      playerId: `p${String(i)}`,
      points: '1',
    }));
    const snapshot = buildSnapshot(rows, takenAt);
    expect(snapshot.top).toHaveLength(100);
    expect(snapshot.byPlayer.size).toBe(150);
    expect(snapshot.byPlayer.get('p149')?.position).toBe(150);
  });
});
