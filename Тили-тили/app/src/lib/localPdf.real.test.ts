// @vitest-environment node
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { createTextPdf } from './localPdf'
import { createPlaceCardsPdf } from './placeCardsPdf'
import { albumCardInstructions, createAlbumCardPdf } from './albumCardPdf'
import { stationeryThemes } from './stationeryThemes'
import { banquetPdfSections, buildBanquetSummary } from './banquetSummary'
import { seatingPdfBody } from './seatingPdf'
import { setI18nLang, t } from './i18n'
import type { SeatingRead } from './useSeating'
import { contractPdfBody, guestListPdfBody, programPdfBody } from './documentPdf'

it('generates one banquet PDF for dietary notes longer than the single-section limit', async () => {
  setI18nLang('ru')
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const guests = Array.from({ length: 300 }, (_, index) => ({
    name: `Гость ${index + 1}`.padEnd(120, 'и'), status: 'yes' as const, dietNote: `Без арахиса ${index + 1} `.padEnd(300, 'а'),
  }))
  const sections = banquetPdfSections(buildBanquetSummary(guests, []))
  expect(sections.join('\n').length).toBeGreaterThan(100_000)
  const bytes = await createTextPdf('Сводка для ресторана', sections, font)
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF')
}, 30_000)

it.each(['ru', 'en'] as const)('generates actual contract, program and guest PDFs in %s without HTML sinks', async language => {
  setI18nLang(language)
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const hostile = '<script>alert(1)</script> <a href="javascript:alert(2)">Әлиә Ғәлиева</a>'
  const documents = [
    { name: 'contract', title: t('Договор с фотографом'), body: contractPdfBody({ city: 'Уфа', customer: 'Анна "Иванова"', passport: 'TEST PASSPORT', vendor: hostile, date: '14.06.2027', amount: '90 000 ₽' }, '03.11.2026') },
    { name: 'program', title: t('Программа свадьбы'), body: programPdfBody([{ time: '14:00', name: 'Әлиә Ғәлиева', loc: 'Уфа', who: 'Coordinator' }], '14.06.2027') },
    { name: 'guests', title: t('Список гостей'), body: guestListPdfBody(Array.from({ length: 200 }, (_, i) => ({ name: `${i + 1}. Әлиә Ғәлиева`, status: i % 2 ? 'yes' : 'no', phone: 'PRIVATE_PHONE', diet: 'PRIVATE_DIET' }))) },
  ]
  for (const document of documents) {
    expect(document.body).not.toContain('PRIVATE_')
    const bytes = await createTextPdf(document.title, document.body, font)
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF')
    const evidence = process.env.LOCAL_PDF_EVIDENCE_DIR
    if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(resolve(evidence, `${document.name}-${language}.pdf`), bytes) }
  }
}, 30_000)

it('generates place cards and a table sign with the project font', async () => {
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const cards = Array.from({ length: 8 }, (_, i) => ({ title: `${i + 1}. Әлиә Ғәлиева`, subtitle: 'Семья' }))
  const bytes = await createPlaceCardsPdf([...cards, { title: 'Семья' }], font)
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF')
}, 30_000)

it.each(['ru', 'en'] as const)('generates the actual printable album QR card in %s', async language => {
  setI18nLang(language)
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const bytes = await createAlbumCardPdf({
    title: t('Свадебный фотоальбом'),
    instructions: albumCardInstructions(),
    qrValue: `https://wedding-preview.example/invite/album#album=${'a'.repeat(43)}`,
  }, font)
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF')
  const evidence = process.env.LOCAL_PDF_EVIDENCE_DIR
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    writeFileSync(resolve(evidence, 'album-qr-print-' + language + '.pdf'), bytes)
  }
}, 30_000)

it('generates both PDF formats with each stationery palette', async () => {
  setI18nLang('ru')
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const cards = [{ title: 'Әлиә Ғәлиева', subtitle: 'Стол «Семья»' }, { title: 'Стол «Семья»' }]
  const album = {
    title: t('Свадебный фотоальбом'),
    instructions: albumCardInstructions(),
    qrValue: `https://wedding-preview.example/invite/album#album=${'a'.repeat(43)}`,
  }
  const plainCards = await createPlaceCardsPdf(cards, font)
  const plainAlbum = await createAlbumCardPdf(album, font)
  const evidence = process.env.LOCAL_PDF_EVIDENCE_DIR

  for (const { id } of stationeryThemes.slice(1)) {
    const placeCards = await createPlaceCardsPdf(cards, font, id)
    const albumCard = await createAlbumCardPdf({ ...album, theme: id }, font)
    expect(new TextDecoder().decode(placeCards.slice(0, 4))).toBe('%PDF')
    expect(new TextDecoder().decode(albumCard.slice(0, 4))).toBe('%PDF')
    expect(placeCards.length).toBeGreaterThan(plainCards.length)
    expect(albumCard.length).toBeGreaterThan(plainAlbum.length)
    if (evidence) {
      mkdirSync(evidence, { recursive: true })
      writeFileSync(resolve(evidence, `place-cards-${id}.pdf`), placeCards)
      writeFileSync(resolve(evidence, `album-card-${id}.pdf`), albumCard)
    }
  }
  if (evidence) {
    const shortQr = await createAlbumCardPdf({
      ...album, theme: 'editorial', qrValue: `http://a/invite/album#album=${'a'.repeat(43)}`,
    }, font)
    writeFileSync(resolve(evidence, 'album-card-short.pdf'), shortQr)
  }
}, 30_000)

it.each(['ru', 'en'] as const)('generates an actual multi-page A3 seating PDF in %s', async language => {
  setI18nLang(language)
  const font = new Uint8Array(readFileSync(resolve('public/fonts/pdf/ProjectSans.ttf')))
  const data = {
    generation: 1,
    tables: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `${t('Стол')} ${i + 1}`, capacity: 8 })),
    guests: Array.from({ length: 161 }, (_, i) => ({ id: `g${i}`, name: `${i + 1}. Әлиә Ғәлиева Guest`, status: 'yes', tableId: i < 160 ? `t${Math.floor(i / 8)}` : null,
      phone: 'PRIVATE_PHONE', diet: 'PRIVATE_DIET', token: 'PRIVATE_TOKEN' })),
  } as unknown as SeatingRead
  const body = seatingPdfBody(data)
  expect(body).not.toContain('PRIVATE_')
  expect(body).toContain('161. Әлиә Ғәлиева Guest')
  const bytes = await createTextPdf(t('Рассадка'), body, font, 'A3')
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('%PDF')
  const evidence = process.env.LOCAL_PDF_EVIDENCE_DIR
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(resolve(evidence, `seating-${language}.pdf`), bytes) }
}, 30_000)
