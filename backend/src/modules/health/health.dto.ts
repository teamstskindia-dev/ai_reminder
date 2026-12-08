import { ApiProperty } from '@nestjs/swagger';
import { ApiInteger } from '../../common/swagger/api-docs.decorators';

/** Health responses are returned as-is (no `{ success, data }` envelope). */

export class HealthChecks {
  redis: boolean;
  database: boolean;
}

export class HealthStatus {
  @ApiProperty({ enum: ['ok', 'degraded'] }) status: 'ok' | 'degraded';
  /** Process uptime in seconds. */
  @ApiInteger({ minimum: 0 }) uptime: number;
  /** Git SHA of the running image (`dev` locally). */
  version: string;
  checks: HealthChecks;
}
