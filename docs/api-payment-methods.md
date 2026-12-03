# Contrato de API: métodos de pago manuales (Epic 23)

> Para el equipo de **frontend** (panel admin `/admin/metodos-pago`, checkout, página de pago y revisión de órdenes). Describe la API **real**: se verificó contra el
> código, contra Swagger (`/api/docs-json`) y contra una app en vivo. Además, `test/api-payment-methods-doc.e2e-spec.ts` ejecuta
> los ejemplos de este documento contra el sistema real y **falla si el documento y el comportamiento divergen** (rutas,
> ejemplos JSON y catálogo de errores). Los bloques marcados con `<!-- example: ... -->` y las tablas de
> rutas y de errores son leídos por ese test: si los editas, mantén su formato.
>
> Convención de los ejemplos: `<uuid>` = cualquier UUID y `<iso>` = cualquier fecha ISO 8601 UTC. Un ejemplo con `mode=shape` se compara solo por **tipos** (los valores dependen de los datos de la prueba); con `mode=subset`, las claves del ejemplo deben existir con ese valor/tipo y el objeto real puede traer más.

## 0. Convenciones generales

- **Base:** `/api/v1`. Swagger: `GET /api/docs-json` (no se monta con `NODE_ENV=production` salvo `SWAGGER_ENABLED=true`).
- **Auth admin:** `Authorization: Bearer <accessToken>` de `POST /api/v1/admin/auth/login`; expira a las 8 h (`401 INVALID_ADMIN_TOKEN`).
- **Auth de orden (comprador):** `Authorization: Bearer <orderAccessToken>` (devuelto **una sola vez** por `POST /checkout`). Con sesión de cliente se usan las rutas `/auth/orders...`.
- **Importes** en **USD** (`amountUsd` en las instrucciones es **cadena** con 2 decimales, p. ej. `"20.00"`; `totalUsd` de la orden es número). Solo Pago Móvil trae importe en bolívares (`amountVes`, número o `null` sin tasa).
- **Dos formas de error:** (1) de negocio `{ statusCode, errorCode, message, details? }`; (2) validación estándar de DTO, **sin `errorCode`**: `{ message: [...], error: "Bad Request", statusCode: 400 }`.
- **Auditoría:** toda escritura de configuración queda en el log inmutable y falla cerrada (`503 AUDIT_UNAVAILABLE`, nada cambió, reintentar).
- **Archivos subidos (QR)** se sirven en `/uploads/public/payment-methods/<uuid>.<ext>` (sin prefijo `/api`).

## 1. Resumen y flujo admin recomendado

Hay **tres métodos manuales**, con slug en el admin y código en el checkout: `pago-movil` / `pago_movil`, `binance-pay` / `binance_pay`, `binance-onchain` / `binance_onchain`. Existen siempre (3 filas sembradas por la migración) y **arrancan apagados y vacíos**. Un método solo se ofrece al comprador si está **activado y completo** (`isAvailable = enabled && missing = []`). **Stripe** no se configura aquí: aparece en el listado público solo si `STRIPE_ENABLED` no es `false`.

Flujo recomendado en el panel:

1. **Leer** `GET /admin/payment-methods` → los tres, con `version`, `missing[]` e `isAvailable`.
2. **Configurar**: `PUT /admin/payment-methods/:method` con `{baseVersion, enabled, data, wallets?}` (reemplazo completo; `baseVersion` = la `version` leída). Binance Pay: subir antes el QR (`POST .../binance-pay/qr`) y mandar su `url` en `data.qrImageUrl`. On-chain: mandar el conjunto completo de `wallets`.
3. **Activar**: el mismo `PUT` con `enabled: true`. Si falta algo: `422 PAYMENT_METHOD_INCOMPLETE` con `details.missing[]`. Guardar un método **activo** que quedaría incompleto también se rechaza (no se desactiva en silencio).
4. **Verificar**: `GET /checkout/payment-methods` (público) lista exactamente lo que verá el comprador. **Antes de abrir ventas, Pago Móvil debe estar configurado y activado** (A120): con los tres apagados y Stripe apagado el listado es `{"data":[]}` y todo checkout responde `422 PAYMENT_METHOD_UNAVAILABLE`.

Reglas para el panel: un `PUT` idéntico al estado actual responde 200 sin escribir (no sube `version` ni audita). Dos admins editando a la vez: el segundo recibe `409 PAYMENT_METHOD_VERSION_CONFLICT` (`details.currentVersion`): recargar y reintentar. `wallets` solo existe en on-chain (en otro método: `400` estándar). `data` solo admite las claves de su método (una desconocida ⇒ `422 PAYMENT_METHOD_DATA_INVALID`); un valor vacío equivale a ausente. Al desactivar o cambiar datos, las órdenes ya creadas **no cambian** (snapshot, §6).

## 2. Rutas

«Resp.» es el status de éxito. Todas las rutas de **admin** exigen el token admin; las de orden, el `orderAccessToken` (o la sesión de cliente en `/auth/orders`).

<!-- routes:start -->
| Ruta | Auth | Body / query | Respuesta |
|---|---|---|---|
| `GET /api/v1/admin/payment-methods` | admin | - | 200 `{data: PaymentMethodAdminDto[3]}` en orden fijo `pago-movil`, `binance-pay`, `binance-onchain` |
| `GET /api/v1/admin/payment-methods/stripe` | admin | - | 200 `StripeSwitchAdminDto` `{method:"stripe", enabled, configured, isAvailable, version, updatedAt}` |
| `PUT /api/v1/admin/payment-methods/stripe` | admin | `{baseVersion, enabled}` | 200 `StripeSwitchAdminDto`; mismo valor ⇒ 200 sin escribir; 409 `PAYMENT_METHOD_VERSION_CONFLICT`/`PAYMENT_METHOD_BUSY` |
| `GET /api/v1/admin/payment-methods/:method` | admin | `:method` ∈ `pago-movil\|binance-pay\|binance-onchain` | 200 `PaymentMethodAdminDto`; otro slug ⇒ 404 |
| `PUT /api/v1/admin/payment-methods/:method` | admin | `{baseVersion, enabled, data, wallets?}` | 200 `PaymentMethodAdminDto` |
| `POST /api/v1/admin/payment-methods/binance-pay/qr` | admin | multipart, campo `file` (jpg/png/webp/avif) | 201 `{url, width, height, bytes}` |
| `GET /api/v1/checkout/payment-methods` | pública | - | 200 `{data: PublicPaymentMethod[]}` (`Cache-Control: no-store`) |
| `POST /api/v1/checkout` | pública / sesión | `paymentRail`: `pago_movil\|binance_pay\|binance_onchain\|stripe`; con `binance_onchain`, `paymentAsset` + `paymentNetwork` obligatorios; el resto de campos del checkout no cambia | 201 respuesta de checkout con `paymentInstructions` |
| `POST /api/v1/orders/:orderId/proof-of-payment` | orden | multipart: `file` (jpg, png, webp o PDF, máx. 10 MiB) + `reference` (texto) | 201 `{hasProofOfPayment, latestProofOfPayment: {id, mimeType, sizeBytes, createdAt, reference}}` |
| `GET /api/v1/orders/:orderId/proof-of-payment` | orden | - | 200 mismo cuerpo (`latestProofOfPayment` es `null` si no hay) |
| `GET /api/v1/orders/:orderId` | orden | - | 200 detalle con `paymentRail`, `paymentInstructions`, `reference` |
| `GET /api/v1/auth/orders` | cliente | `page`, `limit` | 200 `{data, meta}` (el listado **no** trae instrucciones) |
| `GET /api/v1/auth/orders/:orderId` | cliente | - | 200 detalle (igual que el lookup + `statusHistory`) |
| `GET /api/v1/admin/orders` | admin | `paymentRail=pago_movil\|binance_pay\|binance_onchain\|stripe`, `status`, `page`, `limit`... | 200 `{data, meta}`; un riel desconocido ⇒ 400 |
| `GET /api/v1/admin/orders/:orderId` | admin | - | 200 detalle + `paymentSnapshot` + `proofsOfPayment[]` |
| `GET /api/v1/admin/orders/reconciliation` | admin | `from`, `to` | 200 `{breakdown, totalsByRail, grandTotal}`; Binance: `totalVes` es `null`/0 |
| `POST /api/v1/admin/orders/:orderId/confirm-payment` | admin | - | **200** `{orderId, status, updatedAt}` |
| `POST /api/v1/admin/orders/:orderId/reject-payment` | admin | - | **200** `{orderId, status, updatedAt}` |
| `GET /api/v1/admin/orders/:orderId/proof-of-payment` | admin | - | 200 archivo del último comprobante |
<!-- routes:end -->

### 2.1 `PaymentMethodAdminDto`

`GET /admin/payment-methods` en una instalación recién migrada (nada configurado):

<!-- example: admin-list-initial -->
```json
{
  "data": [
    {
      "method": "pago-movil",
      "enabled": false,
      "isAvailable": false,
      "missing": ["bankName", "bankCode", "phone", "holderIdDoc", "holderName"],
      "data": {},
      "version": 1,
      "updatedAt": "<iso>"
    },
    {
      "method": "binance-pay",
      "enabled": false,
      "isAvailable": false,
      "missing": ["payId", "displayName"],
      "data": {},
      "version": 1,
      "updatedAt": "<iso>"
    },
    {
      "method": "binance-onchain",
      "enabled": false,
      "isAvailable": false,
      "missing": ["wallets"],
      "data": {},
      "wallets": [],
      "version": 1,
      "updatedAt": "<iso>"
    }
  ]
}
```

`wallets` solo aparece en `binance-onchain` (el admin ve también las **inactivas**). `missing` es informativo aunque el método esté apagado (en on-chain, `"wallets"` = ninguna billetera activa).

### 2.2 `PUT` y campos de `data`

Pago Móvil. Los valores se normalizan al guardar (teléfono sin guiones, cédula `V-12345678`); el `PUT` devuelve lo guardado:

<!-- example: put-pago-movil-request -->
```json
{
  "baseVersion": 1,
  "enabled": true,
  "data": {
    "bankName": "Banesco",
    "bankCode": "0134",
    "phone": "0412-1234567",
    "holderIdDoc": "v 12.345.678",
    "holderName": "Tienda 212",
    "instructions": "Indica el número de orden"
  }
}
```

<!-- example: put-pago-movil-response -->
```json
{
  "method": "pago-movil",
  "enabled": true,
  "isAvailable": true,
  "missing": [],
  "data": {
    "bankName": "Banesco",
    "bankCode": "0134",
    "phone": "04121234567",
    "holderIdDoc": "V-12345678",
    "holderName": "Tienda 212",
    "instructions": "Indica el número de orden"
  },
  "version": 2,
  "updatedAt": "<iso>"
}
```

Binance Pay (la `url` del QR viene de la subida de §2.3; **no** se acepta ninguna otra forma de `qrImageUrl`, ni `https` externo):

<!-- example: put-binance-pay-request -->
```json
{
  "baseVersion": 1,
  "enabled": true,
  "data": {
    "payId": "987654321",
    "displayName": "Tienda 212",
    "binanceUser": "tienda212",
    "qrImageUrl": "/uploads/public/payment-methods/<uuid>.png"
  }
}
```

<!-- example: put-binance-pay-response -->
```json
{
  "method": "binance-pay",
  "enabled": true,
  "isAvailable": true,
  "missing": [],
  "data": {
    "payId": "987654321",
    "displayName": "Tienda 212",
    "binanceUser": "tienda212",
    "qrImageUrl": "/uploads/public/payment-methods/<uuid>.png"
  },
  "version": 2,
  "updatedAt": "<iso>"
}
```

Binance on-chain: el `PUT` **reemplaza el conjunto completo** de billeteras (sin `wallets` ⇒ queda vacío). Máximo `PAYMENT_ONCHAIN_MAX_WALLETS` (5 por defecto); una billetera por par (activo, red). El `id` de una billetera es opcional (solo referencia a una existente):

<!-- example: put-binance-onchain-request -->
```json
{
  "baseVersion": 1,
  "enabled": true,
  "data": {},
  "wallets": [
    { "asset": "USDT", "network": "TRC20", "address": "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "active": true },
    { "asset": "USDT", "network": "BEP20", "address": "0xabababababababababababababababababababab", "memo": "tienda", "active": true }
  ]
}
```

<!-- example: put-binance-onchain-response -->
```json
{
  "method": "binance-onchain",
  "enabled": true,
  "isAvailable": true,
  "missing": [],
  "data": {},
  "wallets": [
    { "id": "<uuid>", "asset": "USDT", "network": "TRC20", "address": "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "memo": null, "active": true, "position": 0 },
    { "id": "<uuid>", "asset": "USDT", "network": "BEP20", "address": "0xabababababababababababababababababababab", "memo": "tienda", "active": true, "position": 1 }
  ],
  "version": 2,
  "updatedAt": "<iso>"
}
```

Reglas de `data` por método (los obligatorios alimentan `missing[]`):

| Método | Obligatorios | Opcionales | Reglas |
|---|---|---|---|
| `pago-movil` | `bankName`, `bankCode`, `phone`, `holderIdDoc`, `holderName` | `instructions` | `bankName` ≤ 80; `bankCode` `^\d{4}$`; `phone` `04(12\|14\|16\|24\|26)` + 7 dígitos (se aceptan guiones); `holderIdDoc` `[VEJGP]` + 6..10 dígitos (acepta espacios, puntos, guion y minúsculas; se guarda `V-12345678`); `holderName` ≤ 120; `instructions` ≤ 500 |
| `binance-pay` | `payId`, `displayName` | `binanceUser`, `qrImageUrl`, `instructions` | `payId` `^\d{6,20}$`; `displayName` ≤ 80; `binanceUser` ≤ 100; `qrImageUrl` solo `/uploads/public/payment-methods/<uuid>.(webp\|png\|jpg\|avif)` (la que devuelve la subida); `instructions` ≤ 500 |
| `binance-onchain` | (ninguno en `data`; **al menos una billetera activa**) | `instructions` | `instructions` ≤ 500; las billeteras tienen sus reglas en §4 |

### 2.3 Subida del QR de Binance Pay

`POST /admin/payment-methods/binance-pay/qr` (multipart, campo `file`, un solo archivo). El formato se decide por el **contenido** (no por la extensión). Máximo `PAYMENT_QR_MAX_BYTES` (2 MB por defecto), ancho ≥ 200 px y lado ≤ 4096 px. Los archivos huérfanos (subidos y nunca usados en un `PUT`) no se borran.

<!-- example: qr-response mode=shape -->
```json
{
  "url": "/uploads/public/payment-methods/<uuid>.png",
  "width": 300,
  "height": 300,
  "bytes": 66
}
```

### 2.4 Endpoint público `GET /checkout/payment-methods`

Sin autenticación, `Cache-Control: no-store`. Lista **solo** los métodos activados y completos, en el orden fijo `pago_movil`, `binance_pay`, `binance_onchain`, `stripe` (Stripe solo con `STRIPE_ENABLED` distinto de `false` **y** el switch admin de tarjeta encendido: `PUT /admin/payment-methods/stripe`, sembrado apagado). `options` (solo `binance_onchain`) trae los pares (activo, red) **activos**, en el orden configurado: ese par es el que el checkout debe enviar como `paymentAsset`/`paymentNetwork`. Nunca expone ids, direcciones, Pay ID, teléfonos ni billeteras inactivas. Con nada configurado y Stripe apagado: `{"data":[]}`. La parte manual se cachea 30 s en memoria y se invalida en cada cambio de configuración.

<!-- example: public-all -->
```json
{
  "data": [
    { "code": "pago_movil", "label": "Pago Móvil" },
    { "code": "binance_pay", "label": "Binance Pay" },
    {
      "code": "binance_onchain",
      "label": "Binance (blockchain)",
      "options": [
        { "asset": "USDT", "network": "TRC20", "label": "USDT (TRC20)" },
        { "asset": "USDT", "network": "BEP20", "label": "USDT (BEP20)" }
      ]
    },
    { "code": "stripe", "label": "Tarjeta (Stripe)" }
  ]
}
```

Etiquetas fijas: `Pago Móvil`, `Binance Pay`, `Binance (blockchain)`, `Tarjeta (Stripe)`; las opciones se llaman `<ACTIVO> (<RED>)`.

### 2.5 `paymentInstructions` por método

`POST /checkout` (201) y el detalle de la orden (`GET /orders/:orderId`, `/auth/orders/:orderId`, admin) devuelven `paymentInstructions`, una unión discriminada por `method` (código en minúsculas), construida **del snapshot de la orden** (§6) y nunca de la configuración viva. Es `null` para Stripe y para órdenes anteriores al Epic 23. Con `binance_*` el total no tiene bolívares (`totalVes` y `fxRateVesPerUsd` son `null`).

<!-- example: instructions-pago-movil mode=shape -->
```json
{
  "method": "pago_movil",
  "bankName": "Banesco",
  "bankCode": "0134",
  "idNumber": "V-12345678",
  "holderName": "Tienda 212",
  "phone": "04121234567",
  "reference": "<uuid>",
  "amountUsd": "4.49",
  "amountVes": 4185.07,
  "instructions": "Indica el número de orden"
}
```

**Ojo:** en Pago Móvil, `paymentInstructions.reference` es el **id de la orden** (el concepto que el comprador escribe en la transferencia). **No** es el número de operación que el comprador reporta después (campo `reference` del comprobante y `reference` raíz del detalle, §3). Son dos cosas distintas con el mismo nombre.

<!-- example: instructions-binance-pay mode=shape -->
```json
{
  "method": "binance_pay",
  "payId": "987654321",
  "displayName": "Tienda 212",
  "binanceUser": "tienda212",
  "qrImageUrl": "/uploads/public/payment-methods/<uuid>.png",
  "amountUsd": "4.49",
  "asset": "USDT",
  "instructions": null
}
```

`binanceUser`, `qrImageUrl` e `instructions` son `null` si no se configuraron.

<!-- example: instructions-binance-onchain mode=shape -->
```json
{
  "method": "binance_onchain",
  "asset": "USDT",
  "network": "TRC20",
  "address": "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "memo": null,
  "amountUsd": "4.49",
  "instructions": null,
  "networkWarning": "Envía únicamente USDT por la red TRC20. Enviar otro activo o usar otra red puede causar la pérdida permanente de tus fondos."
}
```

`networkWarning` debe mostrarse tal cual junto a la dirección (texto en español generado por el backend).

## 3. Checkout, reporte de pago y revisión

**Checkout.** `paymentRail` + (solo on-chain) `paymentAsset` y `paymentNetwork` (mayúsculas o minúsculas, se normalizan). Los pares válidos son los `options` del endpoint público. Respuesta (extracto, con Pago Móvil):

<!-- example: checkout-response-pago-movil mode=subset -->
```json
{
  "orderId": "<uuid>",
  "status": "pending_verification",
  "totalUsd": 4.49,
  "fxRateSource": "BCV_USD",
  "paymentInstructions": {
    "method": "pago_movil",
    "reference": "<uuid>"
  },
  "stripe": null,
  "orderAccessToken": "<token>"
}
```

La orden nace en `pending_verification` con reserva de stock de 24 h (igual que Pago Móvil antes del epic). `orderAccessToken` es de un solo uso de lectura: guardarlo.

**Reporte de pago.** `POST /orders/:orderId/proof-of-payment`, multipart con `file` (comprobante) y `reference` (número de operación / Pay Order ID / hash de transacción, según el método; formato en §4). En órdenes con snapshot la referencia es **obligatoria** (`400 PAYMENT_REFERENCE_REQUIRED`) y se valida por método y red (`400 PAYMENT_REFERENCE_INVALID`, `details.expected`). Se recorta y se guarda tal como se envió; la clave de unicidad se normaliza (hex en minúsculas, Pay ID en mayúsculas). Una orden anterior al epic (sin snapshot) puede subir comprobante sin referencia.

<!-- example: proof-response mode=shape -->
```json
{
  "hasProofOfPayment": true,
  "latestProofOfPayment": {
    "id": "<uuid>",
    "mimeType": "image/png",
    "sizeBytes": 4,
    "createdAt": "<iso>",
    "reference": "cDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcD"
  }
}
```

Reglas de unicidad de la referencia:

- Una misma referencia **no** puede estar reportada en dos órdenes **activas** (`pending_verification`, `payment_processing`, `paid`, `fulfilled`): `409 PAYMENT_REFERENCE_DUPLICATE` (sin revelar la otra orden). Se libera cuando la otra orden se **rechaza, expira o se cancela**.
- Reenviar la misma referencia en la **misma** orden es válido (201). Las referencias de reenvíos anteriores de una orden **siguen reservadas mientras la orden esté activa**: si el comprador corrige una referencia mal escrita, la anterior no queda libre para otras órdenes hasta que esta orden se rechace, expire o cancele. El frontend no puede «liberarla» por su cuenta.
- La comprobación del estado va antes que la de la referencia: una orden que ya no espera pago responde `409 ORDER_NOT_AWAITING_PROOF`.

**Detalle de la orden** (lookup público, `/auth/orders/:orderId` y admin) — claves nuevas a nivel raíz:

<!-- example: lookup-after-report mode=subset -->
```json
{
  "orderId": "<uuid>",
  "status": "pending_verification",
  "paymentRail": "binance_onchain",
  "paymentInstructions": {
    "method": "binance_onchain",
    "network": "TRC20"
  },
  "reference": "cDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcDcD",
  "totalVes": null
}
```

`reference` raíz = referencia del **último** comprobante (`null` si no hay). `paymentRail` va en minúsculas (`pago_movil`, `binance_pay`, `binance_onchain`, `stripe`). El lookup sigue mostrando `paymentInstructions` en estado `payment_rejected` (permite reintentar el pago). Una orden anterior al epic devuelve `paymentInstructions: null`, `reference: null`.

**Admin.** `GET /admin/orders/:orderId` añade `paymentSnapshot` (forma en §6) y `proofsOfPayment[]` (cada uno con `id`, `mimeType`, `sizeBytes`, `createdAt`, `reference`). `confirm-payment` y `reject-payment` funcionan igual para los tres métodos (200; la confirmación sin comprobante da 200, como antes del epic); la carrera confirmar‖rechazar tiene un único ganador (el otro recibe `409`). Rechazar o dejar expirar libera el stock. El cron de expiración de reservas expira también las órdenes `binance_*`.

## 4. Catálogo (activo / red) y formatos

Catálogo cerrado (se amplía solo en código; la cadena nunca se consulta):

| Activo | Redes |
|---|---|
| `USDT` | `TRC20`, `BEP20`, `ERC20`, `POLYGON`, `SOL`, `ARBITRUM`, `OPTIMISM` |
| `USDC` | `BEP20`, `ERC20`, `POLYGON`, `SOL`, `ARBITRUM`, `OPTIMISM` |
| `FDUSD` | `BEP20`, `ERC20` |

Familias de red, **regex de dirección** (billetera) y **regex de referencia** (hash de transacción):

| Familia | Redes | Dirección | Referencia (hash) |
|---|---|---|---|
| EVM | `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM` | `^0x[0-9a-fA-F]{40}$` (sin validar checksum EIP-55) | `^0x[0-9a-fA-F]{64}$` (se compara en minúsculas) |
| TRON | `TRC20` | `^T[1-9A-HJ-NP-Za-km-z]{33}$` | `^[0-9a-fA-F]{64}$` (**sin** `0x`; minúsculas) |
| Solana | `SOL` | `^[1-9A-HJ-NP-Za-km-z]{32,44}$` | `^[1-9A-HJ-NP-Za-km-z]{64,90}$` (base58, distingue mayúsculas) |

Otros formatos: `memo` de billetera `^[A-Za-z0-9_.:\- ]{1,64}$` (opcional, `null` si vacío). Referencia de **Pago Móvil** `^\d{4,20}$`. Referencia de **Binance Pay** `^[A-Za-z0-9]{8,64}$`. La referencia on-chain se valida contra la **red de la orden** (un hash EVM en una orden TRC20 ⇒ `400 PAYMENT_REFERENCE_INVALID`). Se rechazan homoglifos, anchos completos y caracteres invisibles.

## 5. Catálogo de `errorCode`

Status HTTP y rutas donde ocurren. `PAYMENT_METHOD_*`/`PAYMENT_WALLET*` de configuración vienen del `PUT`; los de checkout, del `POST /checkout`; los de referencia, del reporte de pago.

<!-- catalog:start -->
| errorCode | HTTP | Ruta | Cuándo | `details` |
|---|---|---|---|---|
| `PAYMENT_METHOD_UNAVAILABLE` | 422 | `POST /checkout` | El riel elegido no está activado/completo, o `stripe` con `STRIPE_ENABLED=false` (antes 503 `STRIPE_DISABLED`) | `method` |
| `PAYMENT_METHOD_INCOMPLETE` | 422 | `PUT /admin/payment-methods/:method` | Activar (o guardar activo) un método al que le falta algo | `missing[]` |
| `PAYMENT_METHOD_DATA_INVALID` | 422 | `PUT /admin/payment-methods/:method` | Clave desconocida o valor inválido en `data` | `fields[]` |
| `PAYMENT_METHOD_NOT_FOUND` | 404 | `GET\|PUT /admin/payment-methods/:method` | Slug que no es uno de los tres | - |
| `PAYMENT_METHOD_VERSION_CONFLICT` | 409 | `PUT /admin/payment-methods/:method` | `baseVersion` distinto de la versión actual | `currentVersion` |
| `PAYMENT_METHOD_BUSY` | 409 | `PUT /admin/payment-methods/:method` | Otro proceso retiene el bloqueo de la fila más de 5 s; reintentar | - |
| `PAYMENT_WALLET_UNAVAILABLE` | 422 | `POST /checkout` | `binance_onchain` con un par (activo, red) que no está activo | `asset`, `network` |
| `PAYMENT_WALLET_INVALID` | 422 | `PUT /admin/payment-methods/binance-onchain` | Par fuera del catálogo, dirección inválida para su red, memo inválido, `id` ajeno, `active` no booleano | `index`, `reason` (`pair\|address\|memo\|id\|active\|shape`) |
| `PAYMENT_WALLET_DUPLICATE` | 422 | `PUT /admin/payment-methods/binance-onchain` | Dos billeteras con el mismo par | `index` |
| `PAYMENT_WALLETS_LIMIT` | 422 | `PUT /admin/payment-methods/binance-onchain` | Más de `PAYMENT_ONCHAIN_MAX_WALLETS` billeteras | `max` |
| `PAYMENT_WALLET_REQUIRED` | 400 | `POST /checkout` | `binance_onchain` sin `paymentAsset`/`paymentNetwork` | `missing[]` |
| `PAYMENT_WALLET_NOT_ALLOWED` | 400 | `POST /checkout` | `paymentAsset`/`paymentNetwork` con otro riel | - |
| `PAYMENT_QR_REQUIRED` | 400 | `POST .../binance-pay/qr` | Sin campo `file` (o campo con otro nombre) | - |
| `PAYMENT_QR_MULTIPART_INVALID` | 400 | `POST .../binance-pay/qr` | Más de un archivo / multipart mal formado | `hint` |
| `UNSUPPORTED_FILE_TYPE` | 400 | `POST .../binance-pay/qr` | El contenido no es jpg/png/webp/avif | - |
| `PAYMENT_QR_TOO_LARGE` | 413 | `POST .../binance-pay/qr` | Más de `PAYMENT_QR_MAX_BYTES` | `maxBytes` |
| `PAYMENT_QR_DIMENSIONS` | 422 | `POST .../binance-pay/qr` | Ancho < 200 px, lado > 4096 px o imagen ilegible | `width`, `height` |
| `PAYMENT_REFERENCE_REQUIRED` | 400 | `POST /orders/:orderId/proof-of-payment` | Orden con snapshot y `reference` ausente o vacía | - |
| `PAYMENT_REFERENCE_INVALID` | 400 | `POST /orders/:orderId/proof-of-payment` | Formato de la referencia incorrecto para el método/red | `expected` |
| `PAYMENT_REFERENCE_DUPLICATE` | 409 | `POST /orders/:orderId/proof-of-payment` | Referencia ya reportada en otra orden activa | - |
<!-- catalog:end -->

Además, estos errores ya existentes siguen aplicando: `401 INVALID_ADMIN_TOKEN`, `503 AUDIT_UNAVAILABLE`, `409 ORDER_NOT_AWAITING_PROOF`, `404 ORDER_NOT_FOUND`, `400` estándar de DTO (p. ej. `baseVersion` no entero, `wallets` en un método que no es on-chain).

Ejemplos de cuerpos de error:

<!-- example: error-incomplete -->
```json
{
  "statusCode": 422,
  "errorCode": "PAYMENT_METHOD_INCOMPLETE",
  "message": "The payment method is incomplete and cannot be enabled.",
  "details": { "missing": ["bankName", "bankCode", "phone", "holderIdDoc", "holderName"] }
}
```

<!-- example: error-version-conflict mode=shape -->
```json
{
  "statusCode": 409,
  "errorCode": "PAYMENT_METHOD_VERSION_CONFLICT",
  "message": "The payment method was modified by someone else; reload and retry.",
  "details": { "currentVersion": 2 }
}
```

## 6. Snapshot de la orden y compatibilidad

Al crear la orden se congela en `Orders.paymentSnapshot` lo que el comprador vio (método, datos, billetera elegida, importe y versión de la configuración). Cambiar o desactivar después un método, o borrar/editar una billetera, **no altera** las órdenes ya creadas: el comprador sigue viendo las instrucciones originales y el admin revisa contra ellas. Forma (solo se expone al admin, en `GET /admin/orders/:orderId`):

<!-- example: snapshot mode=subset -->
```json
{
  "paymentSnapshot": {
    "v": 1,
    "method": "binance_onchain",
    "configVersion": 2,
    "capturedAt": "<iso>",
    "amountUsd": "4.49",
    "data": {},
    "wallet": { "asset": "USDT", "network": "TRC20", "address": "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "memo": null }
  }
}
```

`wallet` solo existe en `binance_onchain`; `data` es la configuración congelada del método (p. ej. `bankName`, `phone`... en Pago Móvil). Compatibilidad:

- Órdenes **sin snapshot** (Stripe y las creadas antes del Epic 23): `paymentInstructions: null`, `reference: null`, `paymentSnapshot: null`; siguen mostrándose y revisándose; el reporte de pago no exige referencia (si envían una no vacía se valida como Pago Móvil `\d{4,20}`).
- Un frontend viejo contra el backend nuevo no podría reportar la referencia en órdenes nuevas: **desplegar el backend antes que el frontend**, y el frontend nuevo justo después (`docs/deployment.md` §25).

## 7. Cambio: Stripe apagado ya no es 503

Con `STRIPE_ENABLED=false`, `POST /checkout` con `paymentRail=stripe` responde ahora **`422 PAYMENT_METHOD_UNAVAILABLE`** (`details.method: "stripe"`), antes de crear nada. Antes del Epic 23 era `503 STRIPE_DISABLED`. El 503 sigue existiendo solo como defensa interna del cliente Stripe apagado; el frontend debe tratar el 422 con el mismo mensaje «método no disponible» que cualquier otro riel, y **no mostrar la tarjeta** mientras `GET /checkout/payment-methods` no incluya `stripe`.

### 7.1 Switch admin de pago con tarjeta (Stripe)

En «Métodos de pago» el admin enciende/apaga Stripe en el checkout (`GET`/`PUT /admin/payment-methods/stripe`, fila única `Card_Payment_Settings`, migración `20261203100000_add_card_payment_setting`, **sembrada apagada**). Stripe se ofrece solo si `configured` (`STRIPE_ENABLED` distinto de `false`) **y** `enabled`. Apagado: no aparece en `GET /checkout/payment-methods` y `POST /checkout` con `paymentRail=stripe` responde `422 PAYMENT_METHOD_UNAVAILABLE`. El webhook sigue aceptando eventos para no dejar colgados pagos ya iniciados. Auditoría: `PAYMENT_METHOD_ENABLED`/`DISABLED` con `entityId: "STRIPE"`.

## 8. Observaciones operativas para el frontend

- **Sin métodos disponibles** (`data: []`): mostrar «Sin métodos de pago disponibles» y no permitir pagar; es el estado de una instalación recién migrada hasta que el admin active Pago Móvil.
- Releer `GET /checkout/payment-methods` justo antes de pagar: un método puede apagarse entre la carga de la página y el envío (entonces `422 PAYMENT_METHOD_UNAVAILABLE`/`PAYMENT_WALLET_UNAVAILABLE`: recargar el listado).
- La referencia del reporte se envía **dentro** del multipart del comprobante (campo `reference`), no por separado.
- `amountUsd` de las instrucciones es cadena; `totalUsd` es número. Solo Pago Móvil trae `amountVes`.
- Las imágenes del QR se sirven con `Cross-Origin-Resource-Policy: cross-origin` bajo `/uploads/public/`, pensadas para incrustarse.
- Eventos de auditoría de la configuración: `PAYMENT_METHOD_ENABLED`, `PAYMENT_METHOD_DISABLED`, `PAYMENT_METHOD_CONFIG_UPDATED` (solo nombres de campos y contadores; nunca valores, direcciones ni Pay ID).
