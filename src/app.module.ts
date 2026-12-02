import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { FxModule } from './fx/fx.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthCoreModule } from './auth-core/auth-core.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { CartModule } from './cart/cart.module.js';
import { ContactModule } from './contact/contact.module.js';
import { CheckoutModule } from './checkout/checkout.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { TcgModule } from './tcg/tcg.module.js';
import { PaymentsStripeModule } from './payments-stripe/payments-stripe.module.js';
import { AdminAuthModule } from './admin-auth/admin-auth.module.js';
import { AdminCatalogModule } from './admin-catalog/admin-catalog.module.js';
import { AdminLandingModule } from './admin-landing/admin-landing.module.js';
import { SimulatorModule } from './simulator/simulator.module.js';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module.js';
import { CustomerAuthModule } from './customer-auth/customer-auth.module.js';
import { AdminCustomersModule } from './admin-customers/admin-customers.module.js';
import { AdminTcgModule } from './admin-tcg/admin-tcg.module.js';
import { CustomerAddressesModule } from './customer-addresses/customer-addresses.module.js';
import { ShippingModule } from './shipping/shipping.module.js';
import { VitrinaModule } from './vitrina/vitrina.module.js';
import { LegalModule } from './legal/legal.module.js';
import { WishlistModule } from './wishlist/wishlist.module.js';
import { AuditModule } from './audit/audit.module.js';
import { UsageModule } from './usage/usage.module.js';
import { RetentionModule } from './retention/retention.module.js';
import { CryptoModule } from './crypto/crypto.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    // Story 5.2: registers `@nestjs/schedule`'s SchedulerRegistry once,
    // globally — required for the `@Cron` decorators on
    // StockHoldExpiryCronService/PaymentProcessingTimeoutCronService
    // (OrdersModule) to actually register and fire. Root-level `forRoot()`
    // call, per `@nestjs/schedule`'s own setup contract — never imported a
    // second time by any feature module.
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthCoreModule,
    CatalogModule,
    CartModule,
    ContactModule,
    PaymentsStripeModule,
    TcgModule,
    CheckoutModule,
    OrdersModule,
    // Story 7.1: registered once, here — instantiates AdminJwtStrategy
    // exactly once, which is all `AdminAuthGuard` (src/common/, imported
    // directly by every later Epic 8/9/10 module) needs to work anywhere
    // in the app. See AdminAuthGuard's own doc comment for the full
    // reasoning.
    AdminAuthModule,
    // Story 8.1 (AD-2, AD-14): admin CRUD over Category, gated by
    // AdminAuthGuard at the route level — imported directly by its own
    // controller from common/, so this module (like CatalogModule) never
    // needs to import AdminAuthModule itself.
    AdminCatalogModule,
    // Story 10.1 (Epic 10, AD-9, AD-10): the public landing-content GET
    // plus the guarded admin texts/banners PUTs. Same AdminAuthGuard
    // pattern as AdminCatalogModule — never imports AdminAuthModule itself.
    AdminLandingModule,
    SimulatorModule,
    PaymentMethodsModule,
    // Story 11.5 (FR-36, AD-22): anonymous wishlist via signed cookie.
    WishlistModule,
    // Story 12.3 (FR-42, AD-28): storefront customer accounts under /auth.
    CustomerAuthModule,
    // Story 13.1 (FR-53): TEMPORARY manual email verification, flag-gated.
    AdminCustomersModule,
    // Story 15.5 (FR-68, AD-56): admin master card search.
    AdminTcgModule,
    // Story 17.1 (FR-82, AD-71): shipping agency catalog.
    ShippingModule,
    CustomerAddressesModule,
    // Story 18.1 (AD-79): FX rate provider, validation and refresh cron.
    FxModule,
    // Story 18.7 (AD-82): view/cart-add interest signals.
    VitrinaModule,
    // Story 19.1 (AD-88..91): legal documents, safe Markdown, public read API.
    LegalModule,
    AuditModule,
    UsageModule,
    // Story 20.8 (AD-101): the retention job (off unless production or RETENTION_PURGE_ENABLED=true).
    RetentionModule,
    // Story 20.2 (AD-95): ID document crypto; aborts the boot if the keyring is invalid.
    CryptoModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
