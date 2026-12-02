import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { AuditModule } from '../audit/audit.module.js';
import { PaymentsStripeModule } from '../payments-stripe/payments-stripe.module.js';
import { PaymentMethodsPublicController } from './payment-methods-public.controller.js';
import { PaymentMethodsService } from './payment-methods.service.js';
import { PaymentMethodsCache } from './payment-methods-cache.js';
import { PaymentMethodsAdminController } from './payment-methods-admin.controller.js';
import { PaymentMethodQrController } from './payment-method-qr.controller.js';
import { PaymentMethodQrService } from './payment-method-qr.service.js';

/** Stories 23.1 (service), 23.2 (admin API + QR upload); 23.3 the public endpoint. */
@Module({
  // PassportModule.register: AdminAuthGuard needs a module-scoped AuthModuleOptions.
  imports: [
    AuditModule,
    PaymentsStripeModule,
    PassportModule.register({ defaultStrategy: 'admin-jwt' }),
  ],
  controllers: [
    PaymentMethodsAdminController,
    PaymentMethodQrController,
    PaymentMethodsPublicController,
  ],
  providers: [
    PaymentMethodsService,
    PaymentMethodsCache,
    PaymentMethodQrService,
  ],
  exports: [PaymentMethodsService, PaymentMethodsCache],
})
export class PaymentMethodsModule {}
