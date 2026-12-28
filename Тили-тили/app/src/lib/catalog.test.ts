import { describe, it, expect } from 'vitest'
import { projectFile } from '@/test/projectFiles'

// Справочник категорий загружается из данных бэкенда.
const categories = JSON.parse(projectFile('../backend/migrations/data/categories.json')) as { id: string }[]

describe('каталог', () => {
  it('категории объявлены по одному разу', () => {
    const ids = categories.map(c => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
