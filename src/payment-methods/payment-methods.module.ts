import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PaymentMethodsService } from './payment-methods.service.js';

/** Story 23.1 (AD-112/114). No HTTP routes yet (23.2 admin, 23.3 public). */
@Module({
  imports: [AuditModule],
  providers: [PaymentMethodsService],
  exports: [PaymentMethodsService],
})
export class PaymentMethodsModule {}
