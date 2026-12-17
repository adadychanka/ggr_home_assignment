import { Writable } from 'node:stream';
import { AmqpConnection, AmqpConnectionManager } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import { MessagingShutdownService, SHUTDOWN_TIMEOUT_MS } from './shutdown.service';

describe('MessagingShutdownService (docs/tech-design.md §9)', () => {
  let moduleRef: TestingModule;
  let lines: string[];
  let close: jest.Mock<Promise<void>, []>;
  let clearConnections: jest.Mock<undefined, []>;
  let closeManagedConn: jest.Mock<Promise<void>, []>;

  async function createService(timeoutMs: number): Promise<MessagingShutdownService> {
    lines = [];
    close = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    clearConnections = jest.fn<undefined, []>();
    closeManagedConn = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);

    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [{ level: 'info' }, sink] })],
      providers: [
        MessagingShutdownService,
        {
          provide: AmqpConnection,
          useValue: {
            close,
            managedConnection: { close: closeManagedConn },
          },
        },
        { provide: AmqpConnectionManager, useValue: { clearConnections } },
        { provide: SHUTDOWN_TIMEOUT_MS, useValue: timeoutMs },
      ],
    }).compile();
    return moduleRef.get(MessagingShutdownService);
  }

  afterEach(async () => {
    await moduleRef.close();
  });

  it('closes AmqpConnection and clears manager connections cleanly within timeout', async () => {
    const service = await createService(500);

    await service.beforeApplicationShutdown();

    expect(close).toHaveBeenCalledTimes(1);
    expect(clearConnections).toHaveBeenCalledTimes(1);
    expect(closeManagedConn).not.toHaveBeenCalled();
    expect(lines.join('')).not.toContain('Timed out');
  });

  it('forces close and clears connections when in-flight messages exceed shutdown timeout', async () => {
    const service = await createService(50);
    close.mockReturnValueOnce(new Promise<void>(() => undefined));

    const started = Date.now();
    await service.beforeApplicationShutdown();
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(400);
    expect(closeManagedConn).toHaveBeenCalledTimes(1);
    expect(clearConnections).toHaveBeenCalledTimes(1);
    expect(lines.join('')).toContain('Timed out waiting for in-flight messages during shutdown');
  });

  it('does not leak an unhandled rejection if close rejects after timeout', async () => {
    const service = await createService(30);
    let rejectClose: ((err: Error) => void) | undefined;
    close.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectClose = reject;
      }),
    );

    await service.beforeApplicationShutdown();
    rejectClose?.(new Error('late close error'));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(clearConnections).toHaveBeenCalledTimes(1);
  });
});
