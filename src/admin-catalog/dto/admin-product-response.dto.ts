import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProductTagDto } from '../../catalog/dto/product-tag.dto.js';
import { GradingCompany } from '../../catalog/grading-company.js';
import {
  Franchise,
  MarketProvider,
  ProductLanguage,
  ProductType,
  Rarity,
} from '../../generated/prisma/enums.js';

export class AdminProductImageDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    example: '/uploads/public/products/3f9e4b8a-...-c1a2.jpg',
    description:
      'Server-relative, publicly-fetchable URL (AD-12) — prefix with the API host to load the real file.',
  })
  url: string;

  @ApiProperty({ nullable: true, example: null })
  altText: string | null;

  @ApiProperty({ example: 0 })
  sortOrder: number;
}

export class AdminMarketReferenceDto {
  @ApiProperty({ enum: MarketProvider, enumName: 'MarketProvider' })
  provider: MarketProvider;

  @ApiProperty()
  label: string;

  @ApiProperty()
  url: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  suggestedPriceEur: number | null;
}

export class AdminProductCategoryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Cartas Sueltas' })
  name: string;

  @ApiProperty({ example: 'cartas-sueltas' })
  slug: string;
}

/**
 * Story 8.2. Response shape for every `admin/products` route. Deliberately
 * its own DTO, not a reuse of the public `ProductDetailDto` (Story 2.3) —
 * this one exposes `isActive`/`heldQty`/raw `stock` (never shown to public
 * callers) and every image (not just the primary one), matching the same
 * "admin sees the full row, public sees a curated projection" split
 * `AdminCategoriesService` already established relative to
 * `CatalogService.listCategories`.
 */
export class AdminProductResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Blastoise VMAX' })
  name: string;

  @ApiProperty({ example: 'blastoise-vmax' })
  slug: string;

  @ApiProperty({ example: 'Carta individual Blastoise VMAX.' })
  description: string;

  @ApiProperty({ enum: Franchise, enumName: 'Franchise' })
  franchise: Franchise;

  @ApiProperty({ enum: ProductType, enumName: 'ProductType' })
  productType: ProductType;

  @ApiProperty({ enum: ProductLanguage, enumName: 'ProductLanguage' })
  editionLanguage: ProductLanguage;

  @ApiProperty({ enum: Rarity, enumName: 'Rarity' })
  rarity: Rarity;

  @ApiProperty({ example: 79.99, description: 'Product.priceUsd.' })
  priceUsd: number;

  @ApiProperty({ example: 25, description: 'Raw Product.stock (not clamped).' })
  stock: number;

  @ApiProperty({
    example: 0,
    description: 'Currently held by in-flight Pago Móvil checkouts (AD-6).',
  })
  heldQty: number;

  @ApiPropertyOptional({ format: 'uuid' })
  packProductId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000 })
  packsPerBox?: number;

  @ApiProperty({
    example: true,
    description:
      'false = deactivated: hidden from GET /api/v1/products and /products/:id (public), still visible/editable here.',
  })
  isActive: boolean;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  archivedAt: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  deletedAt: string | null;

  @ApiProperty({ example: false, description: 'Preorder flag (Story 11.1).' })
  isPreorder: boolean;

  @ApiProperty({ nullable: true, example: null, type: String })
  releaseDate: string | null;

  @ApiPropertyOptional({
    enum: GradingCompany,
    enumName: 'GradingCompany',
    nullable: true,
  })
  gradingCompany: GradingCompany | null;

  @ApiProperty({ nullable: true, example: null, type: String })
  gradeValue: string | null;

  @ApiProperty({ nullable: true, example: null, type: String })
  certNumber: string | null;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Story 15.6: master card this Product was created from.',
  })
  masterCardId: string | null;

  @ApiProperty({
    example: true,
    description: 'true = created by hand; false = created from a master card.',
  })
  isManual: boolean;

  @ApiProperty({
    example: false,
    description: 'true = the nightly sync overwrites priceUsd (AD-57/58).',
  })
  autoSyncPrice: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Last time priceUsd was taken from the market price.',
  })
  lastMarketSyncAt: string | null;

  @ApiProperty({ type: AdminProductCategoryDto })
  category: AdminProductCategoryDto;

  @ApiProperty({
    type: ProductTagDto,
    isArray: true,
    description:
      'Story 13.5: taxonomy tags (derived + custom), ordered by sortOrder, name. `category` stays the single main category.',
  })
  categories: ProductTagDto[];

  @ApiProperty({ type: AdminProductImageDto, isArray: true })
  images: AdminProductImageDto[];

  @ApiProperty({
    type: AdminMarketReferenceDto,
    isArray: true,
    description:
      'STORED references only, ordered by sortOrder (the calculated PSA link appears only on the public detail).',
  })
  marketReferences: AdminMarketReferenceDto[];

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
