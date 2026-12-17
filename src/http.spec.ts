import { isLeaderboardPath } from './http';

describe('isLeaderboardPath', () => {
  it.each(['/leaderboard', '/leaderboard/', '/leaderboard?foo=bar', '/leaderboard/?x=1'])(
    'matches leaderboard path %s',
    (url) => {
      expect(isLeaderboardPath(url)).toBe(true);
    },
  );

  it.each(['/health/live', '/health/ready', '/leaderboard-other', '/', ''])(
    'does not match non-leaderboard path %s',
    (url) => {
      expect(isLeaderboardPath(url)).toBe(false);
    },
  );
});
