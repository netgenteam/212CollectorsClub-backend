import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdminAuthGuard } from '../common/admin-auth.guard.js';
import type { RequestWithAdminUser } from '../common/admin-auth.guard.js';
import { AdminProductsService } from './admin-products.service.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { ReorderProductImagesDto } from './dto/reorder-product-images.dto.js';
import { AdjustProductStockDto } from './dto/adjust-product-stock.dto.js';
import { OpenBoxDto } from './dto/open-box.dto.js';
import { AdminProductResponseDto } from './dto/admin-product-response.dto.js';
import {
  createProductImageMulterOptions,
  publishProductImages,
  StagedProductImagesInterceptor,
} from './product-image-multer.config.js';
import { MAX_PRODUCT_IMAGES_PER_REQUEST } from './product-image-upload-paths.constants.js';

const PRODUCT_IMAGES_API_BODY_SCHEMA = {
  type: 'object',
  properties: {
    images: {
      type: 'array',
      items: { type: 'string', format: 'binary' },
      description: `1-${MAX_PRODUCT_IMAGES_PER_REQUEST} image files (jpeg/png/webp/avif, up to 8192 px per side, max 10 MiB each).`,
    },
  },
} as const;

/**
 * Story 8.2 (FR-22, NFR-3, NFR-4; AD-2, AD-11, AD-12, AD-14). Admin CRUD
 * over `Product`/`ProductImage`, gated at the class level by
 * `AdminAuthGuard` — same wiring `AdminCategoriesController` (Story 8.1)
 * established, and living in the same `admin-catalog/` module so the
 * already-documented `PassportModule.register({ defaultStrategy: 'admin-
 * jwt' })` requirement (see `admin-catalog.module.ts`) is only paid once.
 *
 * `POST /admin/products` and `POST /admin/products/:id/images` are the two
 * `multipart/form-data` routes here — `FilesInterceptor('images', ...)`
 * parses every file under the repeated `images` field using
 * `createProductImageMulterOptions()`. Validated photos are moved
 * from private staging to the public product directory. `PATCH`/`GET`/`DELETE` stay plain JSON, same as
 * `AdminCategoriesController`.
 */
@ApiTags('admin-catalog')
@ApiBearerAuth('admin-jwt')
@UseGuards(AdminAuthGuard)
@Controller('admin/products')
export class AdminProductsController {
  constructor(private readonly adminProductsService: AdminProductsService) {}

  @Post()
  @ApiResponse({
    status: 503,
    description:
      'errorCode AUDIT_UNAVAILABLE: the action could not be written to the immutable audit log (fail-closed, Story 20.5); nothing was changed, retry in a few seconds.',
  })
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FilesInterceptor(
      'images',
      MAX_PRODUCT_IMAGES_PER_REQUEST,
      createProductImageMulterOptions(),
    ),
    StagedProductImagesInterceptor,
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      // Manual creation also requires name, slug, description, franchise,
      // productType, rarity, priceUsd, categoryId and >=1 image; with
      // masterCardId (Story 15.6) only stock is required.
      required: ['stock'],
      properties: {
        masterCardId: {
          type: 'string',
          format: 'uuid',
          description:
            'Story 15.6 (FR-69): create a SINGLE_CARD from this master card. Name, slug, description, franchise, rarity, editionLanguage, category, price (marketPriceUsd as is) and image come from the card; name/slug/description/franchise/productType/rarity/editionLanguage/priceUsd/categoryId, uploaded images and marketReferences sent with it are ignored. Accepted: stock (required), isActive, categoryIds, gradingCompany, gradeValue, certNumber, isPreorder, releaseDate. singleCondition does not exist.',
        },
        isActive: { type: 'boolean', default: true },
        name: { type: 'string' },
        slug: { type: 'string' },
        description: { type: 'string' },
        franchise: { type: 'string' },
        productType: { type: 'string' },
        editionLanguage: {
          type: 'string',
          enum: ['ES', 'EN', 'JP', 'CN', 'OTHER'],
          default: 'EN',
        },
        rarity: { type: 'string' },
        priceUsd: { type: 'number' },
        stock: { type: 'integer' },
        categoryId: { type: 'string', format: 'uuid' },
        ...PRODUCT_IMAGES_API_BODY_SCHEMA.properties,
      },
    },
  })
  @ApiOperation({
    summary: 'Create a Product (with at least one image)',
    description:
      'Multipart create: Franchise/Product Type/Rarity/price/stock/category plus >=1 image file under the repeated "images" field. Immediately visible via the public GET /api/v1/products (Epic 2) once created (isActive defaults true, no cache to invalidate, AD-10). Negative priceUsd/stock are rejected (400) before anything is persisted. With masterCardId (Story 15.6, FR-69) the Product is built from the master card: send only masterCardId + stock (+ optional isActive/categoryIds/gradingCompany/gradeValue/certNumber); the image is downloaded server-side from an allowlisted https host and stored in uploads/. singleCondition does not exist and is not accepted.',
  })
  @ApiResponse({ status: HttpStatus.CREATED, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'errorCode PRODUCT_IMAGE_REQUIRED (no image sent), CATEGORY_NOT_FOUND (categoryId does not exist), UNSUPPORTED_FILE_TYPE, PRODUCT_IMAGE_DIMENSIONS or a DTO validation error.',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'errorCode PRODUCT_SLUG_TAKEN — the given slug is already in use.',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'errorCode MASTER_CARD_NOT_FOUND (masterCardId).',
  })
  @ApiResponse({
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'errorCode MASTER_CARD_NO_PRICE (masterCardId).',
  })
  @ApiResponse({
    status: HttpStatus.BAD_GATEWAY,
    description:
      'errorCode MASTER_CARD_IMAGE_UNAVAILABLE — the card image could not be downloaded safely; no Product was created.',
  })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'errorCode INVALID_ADMIN_TOKEN.',
  })
  async create(
    @Body() dto: CreateProductDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Req() request: RequestWithAdminUser,
  ): Promise<AdminProductResponseDto> {
    const photos = dto.masterCardId
      ? (files ?? [])
      : await publishProductImages(files ?? []);
    return this.adminProductsService.create(dto, photos, request.user);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'List visible and hidden products, or select a separate archive or trash view.',
  })
  @ApiQuery({ name: 'state', required: false, enum: ['archived', 'trash'] })
  @ApiResponse({
    status: HttpStatus.OK,
    type: AdminProductResponseDto,
    isArray: true,
  })
  findAll(@Query('state') state?: string): Promise<AdminProductResponseDto[]> {
    return this.adminProductsService.findAll(state);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get one Product by id (admin, regardless of isActive)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: HttpStatus.OK, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AdminProductResponseDto> {
    return this.adminProductsService.findOne(id);
  }

  @Patch(':id')
  @ApiResponse({
    status: 503,
    description:
      'errorCode AUDIT_UNAVAILABLE: the action could not be written to the immutable audit log (fail-closed, Story 20.5); nothing was changed, retry in a few seconds.',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update a Product (including deactivate/reactivate via isActive)',
    description:
      'Partial update. PATCH { "isActive": false } deactivates the Product (hidden from the public catalog, still fully visible/editable here) without ever touching historical OrderLine snapshots; PATCH { "isActive": true } reactivates it. PATCH { "autoSyncPrice": false } (Products linked to a master card only, else 409 NOT_A_LINKED_PRODUCT) stops the nightly price sync.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: HttpStatus.OK, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'errorCode PRODUCT_SLUG_TAKEN, or NOT_A_LINKED_PRODUCT (autoSyncPrice sent for a Product without masterCardId).',
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'errorCode CATEGORY_NOT_FOUND, or a plain validation 400.',
  })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
    @Req() request: RequestWithAdminUser,
  ): Promise<AdminProductResponseDto> {
    return this.adminProductsService.update(id, dto, request.user);
  }

  @Patch(':id/stock')
  @ApiResponse({
    status: 503,
    description:
      'errorCode AUDIT_UNAVAILABLE: the action could not be written to the immutable audit log (fail-closed, Story 20.5); nothing was changed, retry in a few seconds.',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Directly set a Product's stock count (inventory correction)",
    description:
      'Sets Product.stock to the given absolute value, independent of any Order — never touches heldQty and never creates/resolves a StockHold or OrderStatusHistory row. Reflected immediately in the public GET /api/v1/products and /products/:id (no cache, AD-10). Negative values are rejected (400), same criterion as Story 8.2.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: HttpStatus.OK, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'A negative stock value.',
  })
  adjustStock(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdjustProductStockDto,
    @Req() request: RequestWithAdminUser,
  ): Promise<AdminProductResponseDto> {
    return this.adminProductsService.adjustStock(id, dto, request.user);
  }

  @Post(':id/open-box')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Convert one unreserved booster box into loose packs.',
  })
  @ApiResponse({ status: 200, type: OpenBoxDto })
  @ApiResponse({
    status: 409,
    description:
      'Unavailable stock, incompatible products or conflicting request ID.',
  })
  openBox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenBoxDto,
    @Req() request: RequestWithAdminUser,
  ): Promise<OpenBoxDto> {
    return this.adminProductsService.openBox(id, dto, request.user);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive a product and hide it from the store.' })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'Product already in trash.',
  })
  async archive(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: RequestWithAdminUser,
  ) {
    await this.adminProductsService.changeLifecycle(
      id,
      'PRODUCT_ARCHIVED',
      request.user,
    );
    return { id };
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore an archived or recently deleted product as hidden.',
  })
  @ApiResponse({
    status: HttpStatus.GONE,
    description: 'The recovery window has expired.',
  })
  async restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: RequestWithAdminUser,
  ) {
    await this.adminProductsService.changeLifecycle(
      id,
      'PRODUCT_RESTORED',
      request.user,
    );
    return { id };
  }

  @Delete(':id')
  @ApiResponse({
    status: 503,
    description:
      'errorCode AUDIT_UNAVAILABLE: the action could not be written to the immutable audit log (fail-closed, Story 20.5); nothing was changed, retry in a few seconds.',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Move a product to trash for 30 days, retaining historical orders and images.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '{ id, hardDeleted: false, trashed: true }',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: RequestWithAdminUser,
  ): Promise<{ id: string; hardDeleted: boolean; trashed: boolean }> {
    return this.adminProductsService.remove(id, request.user);
  }

  @Post(':id/images')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FilesInterceptor(
      'images',
      MAX_PRODUCT_IMAGES_PER_REQUEST,
      createProductImageMulterOptions(),
    ),
    StagedProductImagesInterceptor,
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: PRODUCT_IMAGES_API_BODY_SCHEMA })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Add one or more additional images to an existing Product',
    description:
      'Stores each file under uploads/public/ (AD-12, the only static-mounted path) and creates a new ProductImage row per file, continuing sortOrder after any images the Product already has. Each uploaded file is immediately reachable at its own public URL.',
  })
  @ApiResponse({ status: HttpStatus.CREATED, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'errorCode PRODUCT_IMAGE_REQUIRED, UNSUPPORTED_FILE_TYPE or PRODUCT_IMAGE_DIMENSIONS.',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  async addImages(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ): Promise<AdminProductResponseDto> {
    return this.adminProductsService.addImages(
      id,
      await publishProductImages(files ?? []),
    );
  }

  @Patch(':productId/images/order')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Reorder a Product's images (FR-39)",
    description:
      "imageIds must be an exact permutation of the Product's current image ids; sortOrder is reassigned 0..n-1 in that order, in one transaction. The first id becomes the primary image.",
  })
  @ApiParam({ name: 'productId', format: 'uuid' })
  @ApiResponse({ status: HttpStatus.OK, type: AdminProductResponseDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'errorCode INVALID_IMAGE_ORDER (missing, extra, duplicate or foreign ids), or a plain validation 400 (non-UUID).',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'No Product exists with the given id.',
  })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'errorCode INVALID_ADMIN_TOKEN.',
  })
  reorderImages(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: ReorderProductImagesDto,
  ): Promise<AdminProductResponseDto> {
    return this.adminProductsService.reorderImages(productId, dto);
  }

  @Delete(':productId/images/:imageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete one image of a Product (FR-38)',
    description:
      'Removes the ProductImage row and preserves its file when referenced by an order. Deleting the last image is rejected. Concurrent deletes are serialized by a row lock on the parent Product (AD-30). If the file is already gone the call still succeeds.',
  })
  @ApiParam({ name: 'productId', format: 'uuid' })
  @ApiParam({ name: 'imageId', format: 'uuid' })
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      "errorCode PRODUCT_IMAGE_REQUIRED (it is the Product's last image), or a plain validation 400 (non-UUID params).",
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description:
      'Unknown Product, unknown image, or the image belongs to another Product.',
  })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    description: 'errorCode INVALID_ADMIN_TOKEN.',
  })
  removeImage(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ): Promise<void> {
    return this.adminProductsService.removeImage(productId, imageId);
  }
}
