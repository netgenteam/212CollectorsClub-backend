import { unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ApiException } from '../common/api-exception.js';
import { Prisma } from '../generated/prisma/client.js';
import type {
  Product,
  ProductImage,
  Category,
  ProductMarketReference,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditCollector } from '../audit/audit.service.js';
import { adminActor, payload } from '../audit/audit-events.js';
import type { AuthenticatedAdminUser } from '../common/admin-auth.guard.js';
import { mapRarity, slugify } from '../tcg/tcg-mappings.js';
import {
  MASTER_CARD_IMAGE_DOWNLOADER,
  MasterCardImageUnavailableError,
} from './master-card-image-downloader.js';
import type {
  DownloadedImage,
  MasterCardImageDownloader,
} from './master-card-image-downloader.js';
import type { GradingCompany } from '../catalog/grading-company.js';
import type { Franchise, ProductType } from '../generated/prisma/enums.js';
import {
  derivedTagSlugs,
  SEEDED_SLUGS,
  SEEDED_TAXONOMY,
  STANDARD_ROOTS,
} from './seeded-taxonomy.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import type { MarketReferenceInputDto } from './dto/market-reference-input.dto.js';
import { ReorderProductImagesDto } from './dto/reorder-product-images.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { AdjustProductStockDto } from './dto/adjust-product-stock.dto.js';
import type { OpenBoxDto } from './dto/open-box.dto.js';
import { assertBoxPair } from './box-opening.js';
import {
  AdminProductResponseDto,
  AdminProductImageDto,
} from './dto/admin-product-response.dto.js';
import {
  buildProductImagePublicUrl,
  PUBLIC_STATIC_PREFIX,
  UPLOADS_PUBLIC_ROOT,
} from './product-image-upload-paths.constants.js';

type ProductWithRelations = Product & {
  category: Category;
  boxOpenings: { packProductId: string; packsPerBox: number }[];
  taxonomyTags: {
    category: Pick<Category, 'id' | 'name' | 'slug' | 'dimension'>;
  }[];
  images: ProductImage[];
  marketReferences: ProductMarketReference[];
};

const PRODUCT_INCLUDE = {
  category: true,
  boxOpenings: {
    select: { packProductId: true, packsPerBox: true },
    orderBy: { sequence: 'desc' },
    take: 1,
  },
  // Story 13.5 (AD-36): one batched relation query for any number of products.
  taxonomyTags: {
    select: {
      category: {
        select: { id: true, name: true, slug: true, dimension: true },
      },
    },
    orderBy: [
      { category: { sortOrder: 'asc' } },
      { category: { name: 'asc' } },
    ],
  },
  images: { orderBy: { sortOrder: 'asc' } },
  marketReferences: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.ProductInclude;

/** Story 11.4: duplicate (provider, url) pairs would violate the unique key. */
function assertNoDuplicateMarketReferences(
  refs: readonly MarketReferenceInputDto[],
): void {
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.provider}|${ref.url}`;
    if (seen.has(key)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'MARKET_REFERENCE_DUPLICATE',
        `Duplicate market reference (${ref.provider}, ${ref.url}).`,
      );
    }
    seen.add(key);
  }
}

/** Array position becomes `sortOrder`. */
function toMarketReferenceRows(
  productId: string,
  refs: readonly MarketReferenceInputDto[],
) {
  return refs.map((ref, index) => ({
    productId,
    provider: ref.provider,
    label: ref.label,
    url: ref.url,
    suggestedPriceEur: ref.suggestedPriceEur ?? null,
    sortOrder: index,
  }));
}

function isPrismaKnownError(
  err: unknown,
  code: string,
): err is Prisma.PrismaClientKnownRequestError {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === code
  );
}

function productNotFoundException(id: string): NotFoundException {
  return new NotFoundException(`Product ${id} not found`);
}

function productSlugTakenException(slug: string): ApiException {
  return new ApiException(
    HttpStatus.CONFLICT,
    'PRODUCT_SLUG_TAKEN',
    `Product slug "${slug}" is already in use by another Product.`,
  );
}

function categoryNotFoundForProductException(categoryId: string): ApiException {
  return new ApiException(
    HttpStatus.BAD_REQUEST,
    'CATEGORY_NOT_FOUND',
    `Category ${categoryId} does not exist — cannot assign this Product to it.`,
  );
}

function tagCategoryNotFoundException(ids: readonly string[]): ApiException {
  return new ApiException(
    HttpStatus.BAD_REQUEST,
    'CATEGORY_NOT_FOUND',
    `Category ${ids.join(', ')} does not exist — cannot use it as a tag.`,
  );
}

/** Story 15.6 (AD-57): slug of the standard category singles are filed under. */
const SINGLES_CATEGORY_SLUG = 'cartas-sueltas';
/** Slug attempts for a repeated master card: base, -2, -3, -4, -5 (A34). */
const MASTER_CARD_SLUG_MAX_ATTEMPTS = 5;

function productImageRequiredException(): ApiException {
  return new ApiException(
    HttpStatus.BAD_REQUEST,
    'PRODUCT_IMAGE_REQUIRED',
    'At least one image file is required in the "images" multipart field.',
  );
}

/** Best-effort cleanup of files multer already wrote to disk before a
 * validation/business-rule rejection runs — same "delete the now-orphaned
 * upload, never surface a cleanup failure on top of the real rejection"
 * pattern `ProofOfPaymentService.recordUpload` (Story 4.2) already
 * established. */
async function cleanupUploadedFiles(
  files: readonly Express.Multer.File[],
): Promise<void> {
  await Promise.all(
    files.map((file) => unlink(file.path).catch(() => undefined)),
  );
}

const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

type LifecycleAction =
  'PRODUCT_ARCHIVED' | 'PRODUCT_DELETED' | 'PRODUCT_RESTORED';

@Injectable()
export class AdminProductsService {
  private readonly logger = new Logger(AdminProductsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MASTER_CARD_IMAGE_DOWNLOADER)
    private readonly imageDownloader: MasterCardImageDownloader,
    private readonly audit: AuditService,
  ) {}

  async create(
    dto: CreateProductDto,
    files: readonly Express.Multer.File[],
    admin?: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<AdminProductResponseDto> {
    if (dto.masterCardId) {
      // R4: images sent next to a masterCardId are ignored and removed.
      await cleanupUploadedFiles(files);
      return this.createFromMasterCard(dto, dto.masterCardId, admin);
    }
    if (files.length === 0) {
      throw productImageRequiredException();
    }

    const marketRefs = dto.marketReferences ?? [];
    try {
      assertNoDuplicateMarketReferences(marketRefs);
      // Story 20.5: `PRODUCT_CREATED` in the same transaction (flushed last, after the tags).
      const created = await this.audit.transaction(async (tx, audit) => {
        const product = await tx.product.create({
          data: {
            name: dto.name,
            slug: dto.slug,
            description: dto.description,
            franchise: dto.franchise,
            productType: dto.productType,
            editionLanguage: dto.editionLanguage,
            rarity: dto.rarity,
            priceUsd: dto.priceUsd,
            stock: dto.stock,
            categoryId: dto.categoryId,
            isActive: dto.isActive,
            isPreorder: dto.isPreorder,
            releaseDate: dto.releaseDate
              ? new Date(dto.releaseDate)
              : undefined,
            gradingCompany: dto.gradingCompany,
            gradeValue: dto.gradeValue,
            certNumber: dto.certNumber,
          },
        });
        await tx.productImage.createMany({
          data: files.map((file, index) => ({
            productId: product.id,
            url: buildProductImagePublicUrl(file.filename),
            altText: null,
            sortOrder: index,
          })),
        });
        if (marketRefs.length > 0) {
          await tx.productMarketReference.createMany({
            data: toMarketReferenceRows(product.id, marketRefs),
          });
        }
        await this.replaceTags(
          tx,
          product.id,
          dto.categoryIds ?? [],
          dto.franchise,
          dto.productType,
          product.categoryId,
        );
        this.addProductCreated(audit, admin, product, 'MANUAL');
        return product;
      });

      return this.findOne(created.id);
    } catch (err) {
      // Nothing was persisted (the transaction above rolled back in full)
      // — the uploaded files are now orphaned on disk, so clean them up
      // best-effort before rethrowing a stable response.
      await cleanupUploadedFiles(files);
      if (isPrismaKnownError(err, 'P2002')) {
        throw productSlugTakenException(dto.slug);
      }
      if (isPrismaKnownError(err, 'P2003')) {
        throw categoryNotFoundForProductException(dto.categoryId);
      }
      throw err;
    }
  }

  /**
   * Story 15.6 (FR-69, AD-57, A33, A34). Single-card Product from a master
   * card: price = `marketPriceUsd` as is, image downloaded BEFORE the
   * transaction (R5) and deleted if the Product is not created.
   */
  private async createFromMasterCard(
    dto: CreateProductDto,
    masterCardId: string,
    admin?: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<AdminProductResponseDto> {
    const card = await this.prisma.masterCard.findUnique({
      where: { id: masterCardId },
    });
    if (!card) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        'MASTER_CARD_NOT_FOUND',
        `Master card ${masterCardId} does not exist.`,
      );
    }
    if (card.marketPriceUsd === null) {
      throw new ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'MASTER_CARD_NO_PRICE',
        `Master card ${masterCardId} has no market price, so a Product cannot be created from it.`,
      );
    }
    const category = await this.prisma.category.findUnique({
      where: { slug: SINGLES_CATEGORY_SLUG },
      select: { id: true },
    });
    if (!category) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'SINGLES_CATEGORY_MISSING',
        `Category "${SINGLES_CATEGORY_SLUG}" does not exist; run the seed/migrations.`,
      );
    }

    let image: DownloadedImage;
    try {
      image = await this.imageDownloader.download(
        [card.imageLarge, card.imageSmall].filter(
          (u): u is string => typeof u === 'string' && u.length > 0,
        ),
      );
    } catch (err) {
      if (err instanceof MasterCardImageUnavailableError) {
        throw new ApiException(
          HttpStatus.BAD_GATEWAY,
          'MASTER_CARD_IMAGE_UNAVAILABLE',
          'The master card image could not be downloaded; no Product was created.',
        );
      }
      throw err;
    }

    const baseSlug = slugify(
      `${card.name} ${card.setName} ${card.cardNumber ?? ''}`,
    )
      .slice(0, 150)
      .replace(/-+$/, '');
    const slugBase = `${baseSlug}-tcg-${slugify(card.externalId)}`;
    const numberPart = card.cardNumber ? ` #${card.cardNumber}` : '';
    const description = [
      `${card.name}${numberPart} (${card.setName}).`,
      card.rarity ? `Rareza: ${card.rarity}.` : '',
      card.printing ? `Impresión: ${card.printing}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    const market = card.tcgplayerId
      ? [
          {
            provider: 'TCGPLAYER' as const,
            label: 'TCGplayer',
            url: `https://www.tcgplayer.com/product/${card.tcgplayerId}`,
          },
        ]
      : [];

    let createdId: string | undefined;
    try {
      for (
        let attempt = 1;
        attempt <= MASTER_CARD_SLUG_MAX_ATTEMPTS;
        attempt++
      ) {
        const slug = attempt === 1 ? slugBase : `${slugBase}-${attempt}`;
        try {
          const created = await this.audit.transaction(async (tx, audit) => {
            const product = await tx.product.create({
              data: {
                name: card.name.slice(0, 200),
                slug,
                description,
                franchise: card.franchise,
                productType: 'SINGLE_CARD',
                editionLanguage: card.editionLanguage,
                rarity: mapRarity(card.rarity),
                priceUsd: card.marketPriceUsd!,
                stock: dto.stock,
                categoryId: category.id,
                isActive: dto.isActive,
                isPreorder: dto.isPreorder,
                releaseDate: dto.releaseDate
                  ? new Date(dto.releaseDate)
                  : undefined,
                gradingCompany: dto.gradingCompany,
                gradeValue: dto.gradeValue,
                certNumber: dto.certNumber,
                masterCardId: card.id,
                isManual: false,
                autoSyncPrice: true,
                lastMarketSyncAt: new Date(),
              },
            });
            await tx.productImage.create({
              data: {
                productId: product.id,
                url: buildProductImagePublicUrl(image.filename),
                altText: null,
                sortOrder: 0,
              },
            });
            if (market.length > 0) {
              await tx.productMarketReference.createMany({
                data: toMarketReferenceRows(product.id, market),
              });
            }
            await this.replaceTags(
              tx,
              product.id,
              dto.categoryIds ?? [],
              card.franchise,
              'SINGLE_CARD',
              product.categoryId,
            );
            this.addProductCreated(audit, admin, product, 'MASTER_CARD');
            return product;
          });
          createdId = created.id;
          break;
        } catch (err) {
          // A taken slug (second product of the same card, A34) retries
          // with a suffix; the aborted transaction left nothing behind.
          if (
            isPrismaKnownError(err, 'P2002') &&
            attempt < MASTER_CARD_SLUG_MAX_ATTEMPTS
          ) {
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      await unlink(image.path).catch(() => undefined);
      if (isPrismaKnownError(err, 'P2002')) {
        throw productSlugTakenException(slugBase);
      }
      throw err;
    }
    return this.findOne(createdId!);
  }

  async findAll(state?: string): Promise<AdminProductResponseDto[]> {
    let where: Prisma.ProductWhereInput;
    switch (state) {
      case undefined:
        where = { archivedAt: null, deletedAt: null };
        break;
      case 'archived':
        where = { archivedAt: { not: null } };
        break;
      case 'trash':
        where = { deletedAt: { gt: new Date(Date.now() - RESTORE_WINDOW_MS) } };
        break;
      default:
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_PRODUCT_STATE',
          'Expected archived or trash.',
        );
    }
    const products = await this.prisma.product.findMany({
      where,
      include: PRODUCT_INCLUDE,
      orderBy: { name: 'asc' },
    });
    return products.map((p) => this.toDto(p));
  }

  async findOne(id: string): Promise<AdminProductResponseDto> {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: PRODUCT_INCLUDE,
    });
    if (!product) {
      throw productNotFoundException(id);
    }
    return this.toDto(product);
  }

  async update(
    id: string,
    dto: UpdateProductDto,
    admin?: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<AdminProductResponseDto> {
    const data: Prisma.ProductUncheckedUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.slug !== undefined) data.slug = dto.slug;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.franchise !== undefined) data.franchise = dto.franchise;
    if (dto.productType !== undefined) data.productType = dto.productType;
    if (dto.editionLanguage !== undefined)
      data.editionLanguage = dto.editionLanguage;
    if (dto.rarity !== undefined) data.rarity = dto.rarity;
    if (dto.priceUsd !== undefined) data.priceUsd = dto.priceUsd;
    if (dto.stock !== undefined) data.stock = dto.stock;
    if (dto.categoryId !== undefined) data.categoryId = dto.categoryId;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.isPreorder !== undefined) data.isPreorder = dto.isPreorder;
    if (dto.releaseDate !== undefined)
      data.releaseDate =
        dto.releaseDate === null ? null : new Date(dto.releaseDate);
    if (dto.gradeValue !== undefined) data.gradeValue = dto.gradeValue;
    if (dto.certNumber !== undefined) data.certNumber = dto.certNumber;
    if (dto.autoSyncPrice !== undefined) {
      // Story 15.6 (A36, AD-57): only meaningful for a linked Product.
      const linked = await this.prisma.product.findUnique({
        where: { id },
        select: { masterCardId: true },
      });
      if (!linked) throw productNotFoundException(id);
      if (linked.masterCardId === null) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'NOT_A_LINKED_PRODUCT',
          'autoSyncPrice can only be changed on a Product created from a master card.',
        );
      }
      data.autoSyncPrice = dto.autoSyncPrice;
    }

    // Story 11.1 (AD-18): grade/cert only make sense with a real grading
    // house. Validate against the RESULTING company (body, else stored) and
    // clear them when the company is set to null/RAW.
    const touchesGrading =
      dto.gradingCompany !== undefined ||
      (dto.gradeValue !== undefined && dto.gradeValue !== null) ||
      (dto.certNumber !== undefined && dto.certNumber !== null);
    if (touchesGrading) {
      let company: string | null;
      if (dto.gradingCompany !== undefined) {
        company = dto.gradingCompany;
      } else {
        const stored = await this.prisma.product.findUnique({
          where: { id },
          select: { gradingCompany: true },
        });
        if (!stored) throw productNotFoundException(id);
        company = stored.gradingCompany;
      }
      const graded = company !== null && company !== 'RAW';
      if (!graded) {
        if (
          (dto.gradeValue !== undefined && dto.gradeValue !== null) ||
          (dto.certNumber !== undefined && dto.certNumber !== null)
        ) {
          throw new ApiException(
            HttpStatus.BAD_REQUEST,
            'GRADING_COMPANY_REQUIRED',
            'gradeValue/certNumber require gradingCompany to be PSA, BGS or CGC (not null/RAW).',
          );
        }
        data.gradeValue = null;
        data.certNumber = null;
      }
      if (dto.gradingCompany !== undefined) {
        data.gradingCompany = dto.gradingCompany;
      }
    }

    try {
      const marketRefs = dto.marketReferences;
      if (marketRefs !== undefined)
        assertNoDuplicateMarketReferences(marketRefs);
      // AD-38: tags are rewritten when `categoryIds` is sent OR an enum that
      // drives the derived tags changes (then the stored tags are re-merged).
      const touchesTags =
        dto.categoryId !== undefined ||
        dto.categoryIds !== undefined ||
        dto.franchise !== undefined ||
        dto.productType !== undefined;
      // Story 20.5: a manual price or stock change is audited in the SAME transaction.
      // Hiding/showing a product (`isActive`) is audited too: it is the fastest way to take
      // a product off the shop.
      const audited =
        dto.priceUsd !== undefined ||
        dto.stock !== undefined ||
        dto.isActive !== undefined;
      // All edits and lifecycle changes serialize on the same row.
      await this.audit.transaction(async (tx, audit) => {
        const prev = await this.lockEditableProduct(tx, id);
        const stored = await tx.product.update({
          where: { id },
          data,
          select: {
            franchise: true,
            productType: true,
            categoryId: true,
            priceUsd: true,
            stock: true,
            isActive: true,
            taxonomyTags: { select: { categoryId: true } },
          },
        });
        if (audited) {
          this.addCatalogEvents(audit, admin, id, prev, stored);
          this.addActiveEvent(audit, admin, id, prev.isActive, stored.isActive);
        }
        if (marketRefs !== undefined) {
          await tx.productMarketReference.deleteMany({
            where: { productId: id },
          });
          if (marketRefs.length > 0) {
            await tx.productMarketReference.createMany({
              data: toMarketReferenceRows(id, marketRefs),
            });
          }
        }
        if (touchesTags) {
          await this.replaceTags(
            tx,
            id,
            dto.categoryIds ?? stored.taxonomyTags.map((t) => t.categoryId),
            stored.franchise,
            stored.productType,
            stored.categoryId,
          );
        }
      });
    } catch (err) {
      if (isPrismaKnownError(err, 'P2025')) {
        throw productNotFoundException(id);
      }
      if (isPrismaKnownError(err, 'P2002')) {
        throw productSlugTakenException(dto.slug ?? '');
      }
      if (isPrismaKnownError(err, 'P2003')) {
        throw categoryNotFoundForProductException(dto.categoryId ?? '');
      }
      throw err;
    }
    return this.findOne(id);
  }

  /**
   * Story 8.3 (FR-24, NFR-2, NFR-4; AD-10). `PATCH /admin/products/:id/
   * stock` — sets `Product.stock` directly to the given absolute value,
   * completely independent of any Order: unlike the checkout/hold flow
   * (Epic 4, AD-6), this never touches `Product.heldQty` and never
   * creates/resolves a `StockHold` or `OrderStatusHistory` row. It exists
   * as its own narrow endpoint (rather than requiring admins to go through
   * the general `update()` above, which also technically accepts `stock`)
   * so a physical-inventory-count correction reads as its own intent in
   * the API surface, matching the story's framing.
   *
   * No cache layer sits in front of the public catalog reads (AD-10,
   * already the case since Epic 2) — this write is a plain, synchronous
   * `UPDATE` against the same table `CatalogService.listProducts`/
   * `getProductDetail` read from on every request, so the new value is
   * visible on the very next public read with no invalidation step needed
   * (~0s staleness, per this story's AC2).
   *
   * **Design decision — `stock` set below the current `heldQty`**: not
   * explicit in the AC, so documented here rather than silently picked.
   * `heldQty` counts Pago Móvil checkouts currently sitting in
   * `pending_verification` (Epic 4, AD-6) — a physical inventory count is
   * authoritative and can legitimately land below that number (e.g. an
   * admin finds fewer physical units than the DB believes are even
   * "available"). This method allows the write unconditionally: it does
   * NOT block, warn, or auto-adjust `heldQty` to compensate. Two reasons:
   * (1) the public reads that matter (`listProducts`/`getProductDetail`)
   * already clamp `availableStock = max(stock - heldQty, 0)` to zero, so a
   * `stock < heldQty` state never surfaces a negative number to a buyer —
   * it just means the Product correctly shows as out of stock; (2) the
   * in-flight Pago Móvil Orders that hold that `heldQty` are still
   * pending admin verification (Story 9.2, not yet implemented) — that is
   * the right place to decide whether each specific held Order can still
   * be honored against the corrected physical count, not this blunt
   * stock-setter. Silently "fixing" `heldQty` here would be worse: it
   * would make a stock correction invisibly cancel a buyer's pending
   * reservation with no record of why.
   */
  async adjustStock(
    id: string,
    dto: AdjustProductStockDto,
    admin?: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<AdminProductResponseDto> {
    try {
      // Story 20.5: `PRODUCT_STOCK_ADJUSTED` in the same transaction (flushed last).
      await this.audit.transaction(async (tx, audit) => {
        const prev = await this.lockEditableProduct(tx, id);
        const stored = await tx.product.update({
          where: { id },
          data: { stock: dto.stock },
          select: { priceUsd: true, stock: true },
        });
        this.addCatalogEvents(audit, admin, id, prev, stored);
      });
    } catch (err) {
      if (isPrismaKnownError(err, 'P2025')) {
        throw productNotFoundException(id);
      }
      throw err;
    }
    return this.findOne(id);
  }

  async openBox(
    id: string,
    dto: OpenBoxDto,
    admin: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<OpenBoxDto> {
    const boxProductId = id.toLowerCase();
    const packProductId = dto.packProductId.toLowerCase();
    const requestId = dto.requestId.toLowerCase();
    const packsPerBox = dto.packsPerBox;

    await this.audit.transaction(async (tx, audit) => {
      // Serialize concurrent retries before looking up the receipt, even if
      // the caller accidentally reuses the key with a different pair.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(21224, hashtext(${requestId}))`;
      const previous = await tx.boxOpening.findUnique({ where: { requestId } });
      if (previous) {
        if (
          previous.boxProductId !== boxProductId ||
          previous.packProductId !== packProductId ||
          previous.packsPerBox !== packsPerBox
        ) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            'BOX_REQUEST_CONFLICT',
            'The request ID already belongs to a different opening.',
          );
        }
        return;
      }

      // All conversions take product locks in the same order. Checkout and
      // lifecycle changes also lock these rows before changing availability.
      const [firstId, secondId] = [boxProductId, packProductId].sort();
      const first = await this.lockEditableProduct(tx, firstId);
      const second = await this.lockEditableProduct(tx, secondId);
      const [box, pack] =
        first.id === boxProductId ? [first, second] : [second, first];
      await assertBoxPair(tx, box, pack);
      if (box.stock <= box.heldQty) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'INSUFFICIENT_STOCK',
          'No unreserved box is available.',
        );
      }
      if (pack.stock > 2_147_483_647 - packsPerBox) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'PACK_STOCK_LIMIT',
          'Opening the box would exceed the stock limit.',
        );
      }
      for (const [product, delta] of [
        [box, -1],
        [pack, packsPerBox],
      ] as const) {
        const stored = await tx.product.update({
          where: { id: product.id },
          data: { stock: { increment: delta } },
          select: { priceUsd: true, stock: true },
        });
        this.addCatalogEvents(audit, admin, product.id, product, stored);
      }
      await tx.boxOpening.create({
        data: { boxProductId, packProductId, packsPerBox, requestId },
      });
    });
    return { packProductId, packsPerBox, requestId };
  }

  async remove(id: string, admin?: Pick<AuthenticatedAdminUser, 'id'>) {
    await this.changeLifecycle(id, 'PRODUCT_DELETED', admin);
    return { id, hardDeleted: false, trashed: true };
  }

  async changeLifecycle(
    id: string,
    action: LifecycleAction,
    admin?: Pick<AuthenticatedAdminUser, 'id'>,
  ): Promise<void> {
    await this.audit.transaction(async (tx, audit) => {
      const current = await this.lockProductOrThrow(tx, id);
      const now = new Date();
      if (action === 'PRODUCT_RESTORED') {
        if (!current.deletedAt && !current.archivedAt) return;
        if (
          current.deletedAt &&
          now.getTime() - current.deletedAt.getTime() >= RESTORE_WINDOW_MS
        ) {
          throw new ApiException(
            HttpStatus.GONE,
            'PRODUCT_RESTORE_EXPIRED',
            'The 30-day restoration period has expired.',
          );
        }
      } else if (action === 'PRODUCT_ARCHIVED') {
        if (current.deletedAt) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            'PRODUCT_IN_TRASH',
            'A trashed product cannot be archived.',
          );
        }
        if (current.archivedAt) return;
      } else if (current.deletedAt) {
        // A retry must never restart the 30-day window.
        return;
      }

      const data = {
        isActive: false,
        archivedAt: action === 'PRODUCT_ARCHIVED' ? now : null,
        deletedAt: action === 'PRODUCT_DELETED' ? now : null,
      };
      await tx.product.update({ where: { id }, data });
      audit.add({
        ...adminActor(admin),
        action,
        entityType: 'Product',
        entityId: id,
        before: payload({
          priceUsd: current.priceUsd,
          stock: current.stock,
          isActive: current.isActive,
          fromMasterCard: current.masterCardId !== null,
          archivedAt: current.archivedAt,
          deletedAt: current.deletedAt,
        }),
        after: payload(data),
      });
    });
  }

  /** Story 8.2 AC4: `POST .../products/:id/images` — appends >=1
   * `ProductImage` row to an existing Product, `sortOrder` continuing after
   * whatever images already exist (never renumbering/overwriting them). */
  async addImages(
    id: string,
    files: readonly Express.Multer.File[],
  ): Promise<AdminProductResponseDto> {
    if (files.length === 0) {
      throw productImageRequiredException();
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockEditableProduct(tx, id);
        const maxSortOrder = await tx.productImage.aggregate({
          where: { productId: id },
          _max: { sortOrder: true },
        });
        const startOrder = (maxSortOrder._max.sortOrder ?? -1) + 1;
        await tx.productImage.createMany({
          data: files.map((file, index) => ({
            productId: id,
            url: buildProductImagePublicUrl(file.filename),
            altText: null,
            sortOrder: startOrder + index,
          })),
        });
      });
    } catch (error) {
      await cleanupUploadedFiles(files);
      throw error;
    }

    return this.findOne(id);
  }

  /** Story 12.1 (FR-38, AD-30): deletes one image of a Product. Locks the
   * PARENT `Products` row (`SELECT ... FOR UPDATE`) — the invariant "at
   * least one image" is about the set of children, which a per-image lock
   * cannot protect — then checks ownership, counts, and deletes in the same
   * transaction. The physical file is unlinked post-commit, tolerantly. */
  async removeImage(productId: string, imageId: string): Promise<void> {
    const url = await this.prisma.$transaction(async (tx) => {
      await this.lockEditableProduct(tx, productId);

      const image = await tx.productImage.findFirst({
        where: { id: imageId, productId },
        select: { id: true, url: true },
      });
      if (!image) {
        throw new NotFoundException(
          `Image ${imageId} not found for Product ${productId}`,
        );
      }

      const count = await tx.productImage.count({ where: { productId } });
      if (count <= 1) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'PRODUCT_IMAGE_REQUIRED',
          'A Product must keep at least one image — the last image cannot be deleted.',
        );
      }

      await tx.productImage.delete({ where: { id: image.id } });
      // Checkout reads the cover after locking this same product.
      const snapshot = await tx.orderLine.findFirst({
        where: { productImageUrl: image.url },
        select: { id: true },
      });
      return snapshot ? null : image.url;
    });

    if (url) await this.unlinkPublicImageFile(url);
  }

  /** Story 12.1 (FR-39, AD-30): reassigns `sortOrder` 0..n-1 following
   * `dto.imageIds`, which must be an exact permutation of the Product's
   * current images (validated against the set read under the parent lock). */
  async reorderImages(
    productId: string,
    dto: ReorderProductImagesDto,
  ): Promise<AdminProductResponseDto> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditableProduct(tx, productId);

      const current = await tx.productImage.findMany({
        where: { productId },
        select: { id: true },
      });
      const currentIds = new Set(current.map((image) => image.id));
      const requested = new Set(dto.imageIds);
      const isPermutation =
        requested.size === dto.imageIds.length &&
        requested.size === currentIds.size &&
        dto.imageIds.every((id) => currentIds.has(id));
      if (!isPermutation) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_IMAGE_ORDER',
          'imageIds must contain each image of the Product exactly once (no missing, extra, duplicate or foreign ids).',
        );
      }

      for (const [index, id] of dto.imageIds.entries()) {
        await tx.productImage.update({
          where: { id },
          data: { sortOrder: index },
        });
      }
    });

    return this.findOne(productId);
  }

  /**
   * Story 13.5 (AD-38): full replacement of the product's tags inside `tx`.
   * Submitted ids are de-duplicated and must exist (inactive/ROOT allowed);
   * seeded tags are dropped and re-derived from the resulting enums so tags
   * follow `franchise`/`productType`; custom tags are kept.
   */
  private async replaceTags(
    tx: Prisma.TransactionClient,
    productId: string,
    submitted: readonly string[],
    franchise: Franchise,
    productType: ProductType,
    primaryId: string,
  ): Promise<void> {
    const unique = [...new Set(submitted.map((id) => id.toLowerCase()))];
    const derivedSlugs = derivedTagSlugs(franchise, productType);
    const rows = await tx.category.findMany({
      where: {
        OR: [
          { id: { in: [...unique, primaryId] } },
          { slug: { in: derivedSlugs } },
        ],
      },
      select: {
        id: true,
        slug: true,
        dimension: true,
        isActive: true,
        parent: {
          select: {
            slug: true,
            isActive: true,
            parent: { select: { slug: true, isActive: true } },
          },
        },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = unique.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw tagCategoryNotFoundException(missing);
    }
    const seeded = new Set(SEEDED_SLUGS);
    const finalIds = new Set<string>();
    for (const id of unique) {
      if (!seeded.has(byId.get(id)!.slug)) finalIds.add(id);
    }
    // An explicit sealed format replaces the broad enum-derived tag. Otherwise
    // an ETB would also count as a booster box in public facets.
    const hasSpecificFormat = rows.some(
      (row) =>
        (finalIds.has(row.id) || row.id === primaryId) &&
        !seeded.has(row.slug) &&
        row.isActive &&
        row.parent?.isActive !== false &&
        row.parent?.parent?.isActive !== false &&
        (row.dimension === 'SEALED_FORMAT' ||
          row.parent?.slug === STANDARD_ROOTS.SEALED_FORMAT.slug ||
          row.parent?.parent?.slug === STANDARD_ROOTS.SEALED_FORMAT.slug),
    );
    for (const row of rows) {
      if (
        hasSpecificFormat &&
        row.slug === SEEDED_TAXONOMY.productType[productType]
      )
        continue;
      if (derivedSlugs.includes(row.slug)) finalIds.add(row.id);
    }
    await tx.productCategory.deleteMany({ where: { productId } });
    if (finalIds.size > 0) {
      try {
        await tx.productCategory.createMany({
          data: [...finalIds].map((categoryId) => ({ productId, categoryId })),
          skipDuplicates: true,
        });
      } catch (err) {
        // Category deleted between validation and insert (RESTRICT FK).
        if (isPrismaKnownError(err, 'P2003')) {
          throw tagCategoryNotFoundException([...finalIds]);
        }
        throw err;
      }
    }
  }

  /** Story 20.5: price / stock events, only for a real change. Money as strings. */
  private addCatalogEvents(
    audit: AuditCollector,
    admin: Pick<AuthenticatedAdminUser, 'id'> | undefined,
    productId: string,
    prev: { priceUsd: Prisma.Decimal; stock: number },
    next: { priceUsd: Prisma.Decimal; stock: number },
  ): void {
    if (!prev.priceUsd.equals(next.priceUsd)) {
      audit.add({
        ...adminActor(admin),
        action: 'PRODUCT_PRICE_CHANGED',
        entityType: 'Product',
        entityId: productId,
        before: payload({ priceUsd: prev.priceUsd }),
        after: payload({
          productId,
          priceUsd: next.priceUsd,
          previousPriceUsd: prev.priceUsd,
        }),
      });
    }
    if (prev.stock !== next.stock) {
      audit.add({
        ...adminActor(admin),
        action: 'PRODUCT_STOCK_ADJUSTED',
        entityType: 'Product',
        entityId: productId,
        before: { stock: prev.stock },
        after: {
          productId,
          stock: next.stock,
          previousStock: prev.stock,
          delta: next.stock - prev.stock,
        },
      });
    }
  }

  /** `PRODUCT_CREATED`: what was created and from where (ids and money only, no title/slug/description). */
  private addProductCreated(
    audit: AuditCollector,
    admin: Pick<AuthenticatedAdminUser, 'id'> | undefined,
    product: {
      id: string;
      priceUsd: Prisma.Decimal;
      stock: number;
      isActive: boolean;
      categoryId: string | null;
    },
    via: 'MANUAL' | 'MASTER_CARD',
  ): void {
    audit.add({
      ...adminActor(admin),
      action: 'PRODUCT_CREATED',
      entityType: 'Product',
      entityId: product.id,
      before: null,
      after: payload({
        productId: product.id,
        priceUsd: product.priceUsd,
        stock: product.stock,
        isActive: product.isActive,
        categoryId: product.categoryId,
        via,
      }),
    });
  }

  /** `PRODUCT_ACTIVE_CHANGED`: only a real transition of `isActive`. */
  private addActiveEvent(
    audit: AuditCollector,
    admin: Pick<AuthenticatedAdminUser, 'id'> | undefined,
    productId: string,
    was: boolean,
    now: boolean,
  ): void {
    if (was === now) return;
    audit.add({
      ...adminActor(admin),
      action: 'PRODUCT_ACTIVE_CHANGED',
      entityType: 'Product',
      entityId: productId,
      before: { isActive: was },
      after: { productId, isActive: now, via: 'UPDATE' },
    });
  }

  private async lockProductOrThrow(
    tx: Prisma.TransactionClient,
    productId: string,
  ) {
    const [product] = await tx.$queryRaw<
      Array<
        Pick<
          Product,
          | 'archivedAt'
          | 'id'
          | 'heldQty'
          | 'franchise'
          | 'productType'
          | 'deletedAt'
          | 'isActive'
          | 'priceUsd'
          | 'stock'
          | 'masterCardId'
        >
      >
    >`SELECT "id", "heldQty", "franchise", "productType",
             "archivedAt", "deletedAt", "isActive", "priceUsd", "stock", "masterCardId"
      FROM "Products" WHERE "id" = ${productId}::uuid FOR UPDATE`;
    if (!product) throw productNotFoundException(productId);
    return product;
  }

  private async lockEditableProduct(tx: Prisma.TransactionClient, id: string) {
    const product = await this.lockProductOrThrow(tx, id);
    if (product.archivedAt || product.deletedAt) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'PRODUCT_RESTORE_REQUIRED',
        'Restore the product before editing it.',
      );
    }
    return product;
  }

  /** Post-commit, tolerant unlink: the physical path is derived from `url`
   * and refused if it resolves outside the public uploads root (path
   * traversal). ENOENT is silent; any other failure is only logged. */
  private async unlinkPublicImageFile(url: string): Promise<void> {
    if (!url.startsWith(PUBLIC_STATIC_PREFIX)) {
      this.logger.warn(`Refusing to unlink non-public image url "${url}"`);
      return;
    }
    const root = resolve(UPLOADS_PUBLIC_ROOT);
    const absolutePath = resolve(root, url.slice(PUBLIC_STATIC_PREFIX.length));
    if (!absolutePath.startsWith(root + sep)) {
      this.logger.warn(
        `Refusing to unlink "${url}": resolves outside the public uploads directory`,
      );
      return;
    }
    try {
      await unlink(absolutePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      this.logger.warn(
        `Could not unlink image file ${absolutePath}: ${(err as Error).message}`,
      );
    }
  }

  private toDto(product: ProductWithRelations): AdminProductResponseDto {
    const images: AdminProductImageDto[] = product.images.map((image) => ({
      id: image.id,
      url: image.url,
      altText: image.altText,
      sortOrder: image.sortOrder,
    }));

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.description,
      franchise: product.franchise,
      productType: product.productType,
      editionLanguage: product.editionLanguage,
      rarity: product.rarity,
      priceUsd: Number(product.priceUsd),
      stock: product.stock,
      heldQty: product.heldQty,
      ...product.boxOpenings?.[0],
      isActive: product.isActive,
      archivedAt: product.archivedAt?.toISOString() ?? null,
      deletedAt: product.deletedAt?.toISOString() ?? null,
      isPreorder: product.isPreorder,
      releaseDate: product.releaseDate?.toISOString() ?? null,
      gradingCompany: product.gradingCompany as GradingCompany | null,
      gradeValue: product.gradeValue,
      certNumber: product.certNumber,
      masterCardId: product.masterCardId,
      isManual: product.isManual,
      autoSyncPrice: product.autoSyncPrice,
      lastMarketSyncAt: product.lastMarketSyncAt?.toISOString() ?? null,
      category: {
        id: product.category.id,
        name: product.category.name,
        slug: product.category.slug,
      },
      categories: (product.taxonomyTags ?? []).map((t) => ({
        id: t.category.id,
        name: t.category.name,
        slug: t.category.slug,
        dimension: t.category.dimension,
      })),
      images,
      marketReferences: (product.marketReferences ?? []).map((ref) => ({
        provider: ref.provider,
        label: ref.label,
        url: ref.url,
        suggestedPriceEur:
          ref.suggestedPriceEur === null ? null : Number(ref.suggestedPriceEur),
      })),
      createdAt: product.createdAt.toISOString(),
      updatedAt: product.updatedAt.toISOString(),
    };
  }
}
