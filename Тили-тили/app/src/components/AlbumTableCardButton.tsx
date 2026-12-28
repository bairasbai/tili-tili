import { useMemo, useState } from 'react'
import { AsyncState, ready } from '@/components/AsyncState'
import { OwnedPdfButton } from '@/components/OwnedPdfButton'
import { StationeryThemeSelect } from '@/components/StationeryThemeSelect'
import { getAlbumCard } from '@/lib/api/album'
import { useApi } from '@/lib/api/useApi'
import { albumCardInstructions } from '@/lib/albumCardPdf'
import { appRoot, t } from '@/lib/i18n'
import type { StationeryThemeId } from '@/lib/stationeryThemes'
import { useLegacyActionScope } from '@/lib/useLegacyActionScope'

export function AlbumTableCardButton({ scope, weddingId }: { scope: string; weddingId: string }) {
  const capture = useLegacyActionScope(scope, weddingId)
  const card = useApi(() => getAlbumCard(weddingId, capture().assertCurrent), [weddingId, capture])
  const marker = ready(card) && !card.refreshing ? card.data?.card : null
  const [theme, setTheme] = useState<StationeryThemeId>('white')
  const snapshot = useMemo(() => ({ marker, theme }), [marker, theme])
  if (!marker) return <AsyncState q={card} />

  async function verifyAccess() {
    const current = capture()
    const checked = await getAlbumCard(weddingId, current.assertCurrent)
    current.assertCurrent()
    if (checked.card !== marker) throw new Error('Album card changed')
  }

  return <div className="space-y-2">
    <StationeryThemeSelect value={theme} onChange={setTheme} />
    <OwnedPdfButton weddingId={weddingId} snapshot={snapshot} verifyAccess={verifyAccess}
      label={t('Скачать QR-карточку альбома')}
      createDocument={() => {
        const url = new URL('invite/album', new URL(appRoot(), window.location.origin))
        url.hash = 'album=' + marker
        return {
          filename: 'tili-album-card.pdf',
          title: t('Свадебный фотоальбом'),
          instructions: albumCardInstructions(),
          qrValue: url.href,
          theme,
        }
      }}
    />
    <p className="text-sm text-[var(--soft)]">
      {t('Гость сначала открывает личное приглашение, затем сканирует QR в том же браузере.')}
    </p>
  </div>
}
