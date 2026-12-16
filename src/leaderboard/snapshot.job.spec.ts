import { Test, type TestingModule } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import { LeaderboardRepository, type RankingRow } from './leaderboard.repository';
import { SnapshotStore } from './snapshot';
import { SnapshotJob } from './snapshot.job';

describe('SnapshotJob', () => {
  let moduleRef: TestingModule;
  const ranking = jest.fn<Promise<RankingRow[]>, []>();

  beforeEach(async () => {
    ranking.mockReset();
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: { level: 'silent' } })],
      providers: [
        SnapshotJob,
        SnapshotStore,
        { provide: LeaderboardRepository, useValue: { ranking } },
      ],
    }).compile();
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  const job = (): SnapshotJob => moduleRef.get(SnapshotJob);
  const store = (): SnapshotStore => moduleRef.get(SnapshotStore);

  it('builds the first snapshot at startup, without waiting for the first tick', async () => {
    ranking.mockResolvedValue([{ playerId: 'a', points: '1' }]);
    await moduleRef.init();
    await new Promise((resolve) => setImmediate(resolve));
    expect(store().current()?.top[0]?.playerId).toBe('a');
  });

  it('keeps the previous snapshot when a build fails', async () => {
    ranking
      .mockResolvedValueOnce([{ playerId: 'a', points: '1' }])
      .mockRejectedValueOnce(new Error('db down'));
    await job().tick();
    const first = store().current();
    await job().tick();
    expect(first).toBeDefined();
    expect(store().current()).toBe(first);
  });

  it('skips a tick while the previous build is running', async () => {
    let finish: (rows: RankingRow[]) => void = () => undefined;
    ranking.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const running = job().tick();
    await job().tick();
    expect(ranking).toHaveBeenCalledTimes(1);
    finish([]);
    await running;
    expect(store().current()).toBeDefined();
  });
});
