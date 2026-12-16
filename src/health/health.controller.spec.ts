import { ServiceUnavailableException } from '@nestjs/common';
import { buildSnapshot, SnapshotStore } from '../leaderboard/snapshot';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let store: SnapshotStore;
  let controller: HealthController;

  beforeEach(() => {
    store = new SnapshotStore();
    controller = new HealthController(store);
  });

  it('live is always ok', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
  });

  it('ready is 503 before the first snapshot', () => {
    expect(() => controller.ready()).toThrow(ServiceUnavailableException);
  });

  it('ready is ok after the first snapshot', () => {
    store.replace(buildSnapshot([], new Date()));
    expect(controller.ready()).toEqual({ status: 'ok' });
  });
});
