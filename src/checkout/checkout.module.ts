import { Module } from '@nestjs/common';
import { LegalModule } from '../legal/legal.module.js';
import { FxModule } from '../fx/fx.module.js';
import { CartModule } from '../cart/cart.module.js';
import { PaymentMethodsModule } from '../payment-methods/payment-methods.module.js';
import { PaymentsStripeModule } from '../payments-stripe/payments-stripe.module.js';
import { ShippingModule } from '../shipping/shipping.module.js';
import { CheckoutController } from './checkout.controller.js';
import { CheckoutService } from './checkout.service.js';

// PrismaService is provided by the global PrismaModule — no need to
// re-import it here. CartModule is imported (not re-implemented) so
// CheckoutController reuses the exact same AD-5 cart-cookie logic
// CartController already uses, per CartModule's own exports doc comment.
// PaymentsStripeModule provides the STRIPE_CLIENT used by CheckoutService.
@Module({
  imports: [
    CartModule,
    FxModule,
    PaymentsStripeModule,
    PaymentMethodsModule,
    ShippingModule,
    LegalModule,
  ],
  controllers: [CheckoutController],
  providers: [CheckoutService],
})
export class CheckoutModule {}
