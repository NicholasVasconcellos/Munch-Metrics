import { describe, it, expect } from 'vitest'
import {
  isUuid,
  clampInt,
  sanitizeSearchFoodsParams,
  DEFAULT_SEARCH_PAGE_SIZE,
  MAX_SEARCH_PAGE,
  MAX_SEARCH_PAGE_SIZE,
  MAX_SEARCH_LENGTH,
  MAX_FILTER_VALUES,
  MAX_NUTRIENT_RANGES,
  MAX_EXCLUDED_FOOD_IDS,
} from '@/lib/validation'
import { MAX_EXTRA_NUTRIENTS } from '@/types/table'

const UUID = '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0c3a'

describe('isUuid', () => {
  it('accepts canonical UUIDs in any case', () => {
    expect(isUuid(UUID)).toBe(true)
    expect(isUuid(UUID.toUpperCase())).toBe(true)
  })

  it.each([
    ['empty', ''],
    ['plain number', '123'],
    ['word', 'abc'],
    ['too short', UUID.slice(0, -1)],
    ['too long', UUID + 'a'],
    ['no dashes', UUID.replace(/-/g, '')],
    ['non-hex', UUID.replace('3', 'z')],
    ['sql', `${UUID}' OR '1'='1`],
    ['trailing newline', UUID + '\n'],
    ['braces', `{${UUID}}`],
    ['path traversal', '../../etc/passwd'],
  ])('rejects %s', (_label, value) => {
    expect(isUuid(value)).toBe(false)
  })

  it.each([[null], [undefined], [123], [{}], [[UUID]], [true]])(
    'rejects non-string %j',
    (value) => {
      expect(isUuid(value)).toBe(false)
    }
  )
})

describe('clampInt', () => {
  it('keeps integers in range', () => {
    expect(clampInt(7, 1, 100, 50)).toBe(7)
  })

  it('clamps to min and max', () => {
    expect(clampInt(-5, 1, 100, 50)).toBe(1)
    expect(clampInt(0, 1, 100, 50)).toBe(1)
    expect(clampInt(1e6, 1, 100, 50)).toBe(100)
    expect(clampInt(Number.MAX_SAFE_INTEGER, 1, 100, 50)).toBe(100)
  })

  it('floors non-integers', () => {
    expect(clampInt(2.9, 1, 100, 50)).toBe(2)
    expect(clampInt(0.5, 1, 100, 50)).toBe(1)
  })

  it.each([[NaN], [Infinity], [-Infinity], ['10'], [null], [undefined], [{}], [[5]], [true]])(
    'falls back for %j',
    (value) => {
      expect(clampInt(value, 1, 100, 50)).toBe(50)
    }
  )
})

describe('sanitizeSearchFoodsParams: paging', () => {
  it('uses defaults when nothing is passed', () => {
    for (const raw of [undefined, null, {}, 'x', 42, []]) {
      const out = sanitizeSearchFoodsParams(raw)
      expect(out.page).toBe(1)
      expect(out.pageSize).toBe(DEFAULT_SEARCH_PAGE_SIZE)
      expect(out.filters).toEqual({})
      expect(out.sort).toEqual({ field: 'name', direction: 'asc' })
      expect(out.groupBy).toBeNull()
      expect(out.extraNutrients).toEqual([])
    }
  })

  it('keeps valid paging, including the small autocomplete page', () => {
    expect(sanitizeSearchFoodsParams({ page: 3, pageSize: 25 })).toMatchObject({
      page: 3,
      pageSize: 25,
    })
    expect(sanitizeSearchFoodsParams({ pageSize: 6 }).pageSize).toBe(6)
  })

  it.each([[0], [-1], [-1e9], [NaN], [-Infinity]])('page %j never goes below 1', (page) => {
    expect(sanitizeSearchFoodsParams({ page }).page).toBe(1)
  })

  it('caps huge pages', () => {
    expect(sanitizeSearchFoodsParams({ page: 1e12 }).page).toBe(MAX_SEARCH_PAGE)
    expect(sanitizeSearchFoodsParams({ page: Infinity }).page).toBe(1)
  })

  it('floors non-integer pages', () => {
    expect(sanitizeSearchFoodsParams({ page: 2.7 }).page).toBe(2)
  })

  it.each([['2'], [null], [{}], [[2]], [true]])('wrong-type page %j falls back to 1', (page) => {
    expect(sanitizeSearchFoodsParams({ page }).page).toBe(1)
  })

  it('caps pageSize at the largest UI page size', () => {
    expect(sanitizeSearchFoodsParams({ pageSize: 1e6 }).pageSize).toBe(MAX_SEARCH_PAGE_SIZE)
    expect(sanitizeSearchFoodsParams({ pageSize: 101 }).pageSize).toBe(MAX_SEARCH_PAGE_SIZE)
  })

  it.each([[0], [-10]])('pageSize %j is raised to 1', (pageSize) => {
    expect(sanitizeSearchFoodsParams({ pageSize }).pageSize).toBe(1)
  })

  it.each([[NaN], [Infinity], ['100'], [null], [{}]])(
    'invalid pageSize %j falls back to the default',
    (pageSize) => {
      expect(sanitizeSearchFoodsParams({ pageSize }).pageSize).toBe(DEFAULT_SEARCH_PAGE_SIZE)
    }
  )

  it('floors non-integer pageSize', () => {
    expect(sanitizeSearchFoodsParams({ pageSize: 25.9 }).pageSize).toBe(25)
  })
})

describe('sanitizeSearchFoodsParams: sort and grouping', () => {
  it('keeps known sort fields and directions', () => {
    expect(
      sanitizeSearchFoodsParams({ sort: { field: 'proteinPer100g', direction: 'desc' } }).sort
    ).toEqual({ field: 'proteinPer100g', direction: 'desc' })
  })

  it.each([
    ['name; DROP TABLE foods'],
    ['constructor'],
    ['__proto__'],
    ['toString'],
    [42],
    [null],
  ])('unknown sort field %j falls back to name', (field) => {
    expect(sanitizeSearchFoodsParams({ sort: { field, direction: 'asc' } }).sort.field).toBe('name')
  })

  it('unknown direction falls back to asc', () => {
    for (const direction of ['DESC', 'sideways', 1, null]) {
      expect(sanitizeSearchFoodsParams({ sort: { field: 'name', direction } }).sort.direction).toBe(
        'asc'
      )
    }
  })

  it('non-object sort falls back to the default', () => {
    expect(sanitizeSearchFoodsParams({ sort: 'name' }).sort).toEqual({
      field: 'name',
      direction: 'asc',
    })
  })

  it('accepts only known groupBy values', () => {
    expect(sanitizeSearchFoodsParams({ groupBy: 'foodGroup' }).groupBy).toBe('foodGroup')
    expect(sanitizeSearchFoodsParams({ groupBy: 'dataSource' }).groupBy).toBe('dataSource')
    expect(sanitizeSearchFoodsParams({ groupBy: 'processingLevel' }).groupBy).toBe(
      'processingLevel'
    )
    for (const groupBy of ['name', 'toString', 7, {}, null]) {
      expect(sanitizeSearchFoodsParams({ groupBy }).groupBy).toBeNull()
    }
  })
})

describe('sanitizeSearchFoodsParams: filters', () => {
  it('trims and caps the search text', () => {
    expect(sanitizeSearchFoodsParams({ filters: { search: '  apple  ' } }).filters.search).toBe(
      'apple'
    )
    const long = sanitizeSearchFoodsParams({ filters: { search: 'a'.repeat(1e5) } })
    expect(long.filters.search).toHaveLength(MAX_SEARCH_LENGTH)
  })

  it('drops empty or non-string search', () => {
    for (const search of ['   ', '', 5, null, ['apple'], { toString: () => 'x' }]) {
      expect(sanitizeSearchFoodsParams({ filters: { search } }).filters.search).toBeUndefined()
    }
  })

  it('caps array filter lengths and drops non-strings', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => `group-${i}`)
    const out = sanitizeSearchFoodsParams({
      filters: {
        foodGroups: many,
        dietary: many,
        excludeAllergens: many,
        processingLevels: ['processed', 3, null, {}, '', 'x'.repeat(5000), 'processed'],
      },
    }).filters
    expect(out.foodGroups).toHaveLength(MAX_FILTER_VALUES)
    expect(out.dietary).toHaveLength(MAX_FILTER_VALUES)
    expect(out.excludeAllergens).toHaveLength(MAX_FILTER_VALUES)
    expect(out.processingLevels).toEqual(['processed'])
  })

  it('drops array filters that are not arrays', () => {
    const out = sanitizeSearchFoodsParams({
      filters: { foodGroups: 'Dairy', dietary: { length: 5 }, excludeAllergens: 7 },
    }).filters
    expect(out).toEqual({})
  })

  it('keeps only whitelisted nutrient ranges with finite bounds', () => {
    const out = sanitizeSearchFoodsParams({
      filters: {
        nutrientRanges: [
          { nutrient: 'protein', min: 10, max: 50 },
          { nutrient: 'protein; DROP TABLE foods', min: 1 },
          { nutrient: 'constructor', min: 1 },
          { nutrient: 'fat', min: NaN, max: Infinity },
          { nutrient: 'carbs', min: '5' },
          { nutrient: 'fiber', min: '5', max: 9 },
          null,
          'protein',
        ],
      },
    }).filters
    expect(out.nutrientRanges).toEqual([
      { nutrient: 'protein', min: 10, max: 50 },
      { nutrient: 'fiber', max: 9 },
    ])
  })

  it('caps the number of nutrient ranges', () => {
    const ranges = Array.from({ length: 5000 }, () => ({ nutrient: 'protein', min: 1 }))
    const out = sanitizeSearchFoodsParams({ filters: { nutrientRanges: ranges } }).filters
    expect(out.nutrientRanges).toHaveLength(MAX_NUTRIENT_RANGES)
  })

  it('keeps only finite price bounds', () => {
    expect(
      sanitizeSearchFoodsParams({ filters: { priceRange: { min: 0, max: 2.5 } } }).filters
        .priceRange
    ).toEqual({ min: 0, max: 2.5 })
    expect(
      sanitizeSearchFoodsParams({ filters: { priceRange: { min: NaN, max: 3 } } }).filters
        .priceRange
    ).toEqual({ max: 3 })
    for (const priceRange of [{ min: '1' }, { min: Infinity }, 'cheap', null, [1, 2]]) {
      expect(sanitizeSearchFoodsParams({ filters: { priceRange } }).filters.priceRange).toBeUndefined()
    }
  })

  it('keeps only UUIDs in excludedFoodIds and caps the count', () => {
    const out = sanitizeSearchFoodsParams({
      filters: { excludedFoodIds: [UUID, 'not-a-uuid', 12, null, UUID] },
    }).filters
    expect(out.excludedFoodIds).toEqual([UUID])

    const ids = Array.from(
      { length: 5000 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    )
    expect(
      sanitizeSearchFoodsParams({ filters: { excludedFoodIds: ids } }).filters.excludedFoodIds
    ).toHaveLength(MAX_EXCLUDED_FOOD_IDS)
  })

  it('caps extraNutrients and drops non-strings', () => {
    const many = Array.from({ length: 1000 }, (_, i) => `Nutrient ${i}`)
    expect(sanitizeSearchFoodsParams({ extraNutrients: many }).extraNutrients).toHaveLength(
      MAX_EXTRA_NUTRIENTS
    )
    expect(
      sanitizeSearchFoodsParams({ extraNutrients: ['Vitamin C', 1, null, 'x'.repeat(10_000)] })
        .extraNutrients
    ).toEqual(['Vitamin C'])
    expect(sanitizeSearchFoodsParams({ extraNutrients: 'Vitamin C' }).extraNutrients).toEqual([])
  })
})
