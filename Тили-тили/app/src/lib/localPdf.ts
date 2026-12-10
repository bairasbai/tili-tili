import type { Template } from '@pdfme/common';
import { appRoot } from './i18n';
import type { PlaceCard } from './placeCardsPdf';
import type { FloorNode } from './seatingFloor';
import type { AlbumCardPdf } from './albumCardPdf';
import type { StationeryThemeId } from './stationeryThemes';

export type PdfPageSize = 'A4' | 'A3';
export type PdfText = string | readonly string[];

/** Local generation only. Text inputs never become HTML or executable markup. */
export async function createTextPdf(title: string, body: PdfText, font: Uint8Array, pageSize: PdfPageSize = 'A4'): Promise<Uint8Array> {
  const bodies = typeof body === 'string' ? [body] : body;
  if (!title.trim() || !bodies.length || bodies.some(text => !text.trim() || text.length > 100_000)) throw new Error('Invalid PDF content');
  const { generate } = await import('@pdfme/generator');
  const width = pageSize === 'A3' ? 297 : 210;
  const height = pageSize === 'A3' ? 420 : 297;
  const template: Template = {
    basePdf: { width, height, padding: [18, 18, 18, 18] },
    schemas: [[
      { name: 'title', type: 'text', position: { x: 18, y: 18 }, width: width - 36, height: 12, fontName: 'ProjectSans', fontSize: 18, overflow: 'expand' },
      { name: 'body', type: 'text', position: { x: 18, y: 38 }, width: width - 36, height: 10, fontName: 'ProjectSans', fontSize: 12, lineHeight: 1.4, overflow: 'expand' },
    ]],
  };
  return generate({ template, inputs: bodies.map(text => ({ title, body: text })), options: { font: { ProjectSans: { data: new Uint8Array(font).buffer, fallback: true } } } });
}

let fontPromise: Promise<Uint8Array> | null = null;
async function localFont(): Promise<Uint8Array> {
  if (!fontPromise) {
    fontPromise = fetch(appRoot() + 'fonts/pdf/ProjectSans.ttf', { credentials: 'omit', mode: 'same-origin' })
      .then(async response => {
        if (!response.ok) throw new Error('PDF font unavailable');
        return new Uint8Array(await response.arrayBuffer());
      }).catch(error => { fontPromise = null; throw error; });
  }
  return fontPromise;
}

type PdfDownload = { filename: string; isCurrent: () => boolean; beforeDownload?: () => Promise<unknown> };

/** A late result is discarded after logout, navigation, refresh or a newer operation. */
async function downloadPdf(options: PdfDownload, render: (font: Uint8Array) => Promise<Uint8Array | null>): Promise<boolean> {
  if (!options.isCurrent()) return false;
  const font = await localFont();
  if (!options.isCurrent()) return false;
  const bytes = await render(font);
  if (!bytes || !options.isCurrent()) return false;
  await options.beforeDownload?.();
  return deliverFile(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), options);
}

function deliverFile(file: Blob, options: PdfDownload): boolean {
  if (!options.isCurrent()) return false;
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = options.filename;
    link.hidden = true;
    document.body.appendChild(link);
    if (!options.isCurrent()) return false;
    link.click();
    return true;
  } finally {
    link.remove();
    // Safari needs the URL to survive the click's download dispatch.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function downloadTextPdf(options: PdfDownload & { title: string; body: PdfText; pageSize?: PdfPageSize }): Promise<boolean> {
  return downloadPdf(options, font => createTextPdf(options.title, options.body, font, options.pageSize));
}

export function downloadSeatingFloorPdf(options: PdfDownload & { nodes: readonly FloorNode[] }): Promise<boolean> {
  return downloadPdf(options, async font => {
    const { createSeatingFloorPdf } = await import('./seatingFloorPdf');
    return options.isCurrent() ? createSeatingFloorPdf(options.nodes, font) : null;
  });
}

export function downloadPlaceCardsPdf(options: PdfDownload & { cards: readonly PlaceCard[]; theme?: StationeryThemeId }): Promise<boolean> {
  return downloadPdf(options, async font => {
    const { createPlaceCardsPdf } = await import('./placeCardsPdf');
    if (!options.isCurrent()) return null;
    return createPlaceCardsPdf(options.cards, font, options.theme);
  });
}

export function downloadAlbumCardPdf(options: PdfDownload & AlbumCardPdf): Promise<boolean> {
  return downloadPdf(options, async font => {
    const { createAlbumCardPdf } = await import('./albumCardPdf');
    return options.isCurrent() ? createAlbumCardPdf(options, font) : null;
  });
}

export async function downloadPlainText(options: PdfDownload & { text: string }): Promise<boolean> {
  if (!options.isCurrent()) return false;
  await options.beforeDownload?.();
  return deliverFile(new Blob([options.text], { type: 'text/plain;charset=utf-8' }), options);
}
