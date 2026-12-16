import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly amqp: AmqpConnection,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.db.execute(sql`select 1`);
    } catch {
      throw new ServiceUnavailableException('postgres unavailable');
    }
    if (!this.amqp.connected) {
      throw new ServiceUnavailableException('rabbitmq unavailable');
    }
    return { status: 'ok' };
  }
}
