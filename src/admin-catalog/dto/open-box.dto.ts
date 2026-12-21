import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsUUID, Max, Min } from 'class-validator';

export class OpenBoxDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  packProductId: string;

  @ApiProperty({ minimum: 1, maximum: 1000 })
  @IsInt()
  @Min(1)
  @Max(1000)
  packsPerBox: number;

  @ApiProperty({
    format: 'uuid',
    description: 'Reuse this ID when retrying the same conversion.',
  })
  @IsUUID()
  requestId: string;
}
