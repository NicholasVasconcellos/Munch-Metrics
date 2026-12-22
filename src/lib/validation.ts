/**
 * Runtime validation for client-controlled input on public endpoints
 * (server actions and route handlers). TypeScript types are not enforced at
 * runtime, so everything here takes `unknown` and returns safe values.
 */

import type {
  FoodFilters,
  DietaryTag,
  AllergenTag,
  ProcessingLevel,
  NutrientRangeFilter,
} from '@/types/filters'
import type { SortConfig, GroupByField, ColumnKey } from '@/types/table'
import { MAX_EXTRA_NUTRIENTS } from '@/types/table'
import { SORT_COLUMN_MAP, NUTRIENT_COLUMN_MAP } from '@/lib/constants'

// ─── Limits ───────────────────────────────────────────────────────────────────

export const DEFAULT_SEARCH_PAGE_SIZE = 50
/** Largest page the UI offers. Smaller sizes are allowed (autocomplete uses 6). */
export const MAX_SEARCH_PAGE_SIZE = 100
export const MAX_SEARCH_PAGE = 100_000
export const MAX_SEARCH_LENGTH = 200
export const MAX_FILTER_VALUES = 50
export const MAX_FILTER_VALUE_LENGTH = 100
export const MAX_NUTRIENT_RANGES = 20
export const MAX_EXCLUDED_FOOD_IDS = 500

// ─── Primitives ───────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** True only for a canonical 8-4-4-4-12 hex UUID string. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** Integer in [min, max]; `fallback` when the value is not a finite number. */
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Keep non-empty strings up to a max length, deduplicated, capped in count. */
function stringList(
  value: unknown,
  maxItems: number,
  maxLength: number = MAX_FILTER_VALUE_LENGTH,
): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (out.length >= maxItems) break
    if (typeof item !== 'string' || item.length === 0 || item.length > maxLength) continue
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out.length > 0 ? out : undefined
}

// ─── searchFoods ──────────────────────────────────────────────────────────────

const VALID_GROUP_BY = new Set<string>(['foodGroup', 'dataSource', 'processingLevel'])

export interface SafeSearchFoodsParams {
  filters: FoodFilters
  sort: SortConfig
  groupBy: GroupByField
  extraNutrients: string[]
  page: number
  pageSize: number
}

function sanitizeFilters(raw: unknown): FoodFilters {
  if (!isRecord(raw)) return {}
  const filters: FoodFilters = {}

  if (typeof raw.search === 'string') {
    const search = raw.search.trim().slice(0, MAX_SEARCH_LENGTH)
    if (search) filters.search = search
  }

  const foodGroups = stringList(raw.foodGroups, MAX_FILTER_VALUES)
  if (foodGroups) filters.foodGroups = foodGroups

  const dietary = stringList(raw.dietary, MAX_FILTER_VALUES)
  if (dietary) filters.dietary = dietary as DietaryTag[]

  const excludeAllergens = stringList(raw.excludeAllergens, MAX_FILTER_VALUES)
  if (excludeAllergens) filters.excludeAllergens = excludeAllergens as AllergenTag[]

  const processingLevels = stringList(raw.processingLevels, MAX_FILTER_VALUES)
  if (processingLevels) filters.processingLevels = processingLevels as ProcessingLevel[]

  if (Array.isArray(raw.nutrientRanges)) {
    const ranges: NutrientRangeFilter[] = []
    for (const item of raw.nutrientRanges) {
      if (ranges.length >= MAX_NUTRIENT_RANGES) break
      if (!isRecord(item) || typeof item.nutrient !== 'string') continue
      // hasOwn: keys like "constructor" must not resolve to Object.prototype
      if (!Object.hasOwn(NUTRIENT_COLUMN_MAP, item.nutrient)) continue
      const min = finiteNumber(item.min)
      const max = finiteNumber(item.max)
      if (min === undefined && max === undefined) continue
      const range: NutrientRangeFilter = { nutrient: item.nutrient }
      if (min !== undefined) range.min = min
      if (max !== undefined) range.max = max
      ranges.push(range)
    }
    if (ranges.length > 0) filters.nutrientRanges = ranges
  }

  if (isRecord(raw.priceRange)) {
    const min = finiteNumber(raw.priceRange.min)
    const max = finiteNumber(raw.priceRange.max)
    if (min !== undefined || max !== undefined) {
      filters.priceRange = {}
      if (min !== undefined) filters.priceRange.min = min
      if (max !== undefined) filters.priceRange.max = max
    }
  }

  // food_computed.id is a uuid column: anything else is a Postgres error
  if (Array.isArray(raw.excludedFoodIds)) {
    const ids = [...new Set(raw.excludedFoodIds.filter(isUuid))].slice(0, MAX_EXCLUDED_FOOD_IDS)
    if (ids.length > 0) filters.excludedFoodIds = ids
  }

  return filters
}

/**
 * Turn whatever a client sent to the `searchFoods` server action into values
 * that are safe to put in the query. Never throws: bad values fall back to
 * defaults or are dropped.
 */
export function sanitizeSearchFoodsParams(raw: unknown): SafeSearchFoodsParams {
  const params = isRecord(raw) ? raw : {}

  const rawSort = isRecord(params.sort) ? params.sort : {}
  const field: ColumnKey =
    typeof rawSort.field === 'string' && Object.hasOwn(SORT_COLUMN_MAP, rawSort.field)
      ? (rawSort.field as ColumnKey)
      : 'name'
  const direction: SortConfig['direction'] = rawSort.direction === 'desc' ? 'desc' : 'asc'

  const groupBy: GroupByField =
    typeof params.groupBy === 'string' && VALID_GROUP_BY.has(params.groupBy)
      ? (params.groupBy as GroupByField)
      : null

  return {
    filters: sanitizeFilters(params.filters),
    sort: { field, direction },
    groupBy,
    extraNutrients: stringList(params.extraNutrients, MAX_EXTRA_NUTRIENTS, MAX_SEARCH_LENGTH) ?? [],
    page: clampInt(params.page, 1, MAX_SEARCH_PAGE, 1),
    pageSize: clampInt(params.pageSize, 1, MAX_SEARCH_PAGE_SIZE, DEFAULT_SEARCH_PAGE_SIZE),
  }
}
