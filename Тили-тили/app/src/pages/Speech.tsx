import { useRef, useState } from 'react'
import { TopBar } from '@/components/chrome'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { key, t } from '@/lib/i18n'
import { useLegacyActionScope, useLegacySessionKey } from '@/lib/useLegacyActionScope'

const vowPrompts = [
  key('Как вы познакомились'), key('Момент, который хочется вспомнить'),
  key('За что вы благодарны партнёру'), key('Что вы обещаете друг другу'),
]
const toastPrompts = [
  key('Что вы хотите сказать паре'), key('История, которую можно рассказать гостям'),
  key('За что вы благодарны паре'), key('Ваше пожелание'),
]
const speakers = {
  bride: { name: key('Невеста'), kind: key('Клятва'), prompts: vowPrompts },
  groom: { name: key('Жених'), kind: key('Клятва'), prompts: vowPrompts },
  parents: { name: key('Родители'), kind: key('Тост'), prompts: toastPrompts },
  friends: { name: key('Друзья и свидетели'), kind: key('Тост'), prompts: toastPrompts },
} as const
type Speaker = keyof typeof speakers
const choices = Object.keys(speakers) as Speaker[]
const secondaryButton = 'press flex min-h-11 items-center justify-center rounded-full border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50'

export default function Speech() {
  const scope = useLegacySessionKey('speech-draft')
  return <SpeechDraft key={scope} scope={scope} />
}

function SpeechDraft({ scope }: { scope: string }) {
  const [speaker, setSpeaker] = useState<Speaker>('bride')
  const [drafts, setDrafts] = useState<Partial<Record<Speaker, string[]>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const saving = useRef(false)
  const revision = useRef(0)
  const capture = useLegacyActionScope(scope)
  const { prompts, kind } = speakers[speaker]
  const draft = drafts[speaker] ?? []
  const text = draft.map(part => part.trim()).filter(Boolean).join('\n\n')
  const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  const seconds = Math.round(words / 2)
  const duration = t('Примерно {seconds} сек. при темпе 120 слов в минуту.').replace('{seconds}', String(seconds))

  function edit(index: number, value: string) {
    revision.current++
    setError(false)
    setDrafts(current => {
      const fields = prompts.map((_, at) => at === index ? value : current[speaker]?.[at] ?? '')
      return { ...current, [speaker]: fields }
    })
  }

  async function savePdf() {
    if (!text || saving.current) return
    let action: ReturnType<typeof capture>
    try { action = capture() } catch { return }
    const version = revision.current
    const isCurrent = () => action.isCurrent() && revision.current === version
    saving.current = true
    setBusy(true)
    setError(false)
    try {
      const { downloadTextPdf } = await import('@/lib/localPdf')
      if (isCurrent()) await downloadTextPdf({ title: t(kind), body: text, filename: 'tili-speech.pdf', isCurrent })
    } catch {
      if (isCurrent()) setError(true)
    } finally {
      saving.current = false
      if (action.isCurrent()) setBusy(false)
    }
  }

  function saveText() {
    if (!text) return
    try { capture().assertCurrent() } catch { return }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'tili-speech.txt'
    link.hidden = true
    document.body.appendChild(link)
    try { link.click() } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  }

  return (
    <div className="pb-28">
      <TopBar back fallback="/us" title={t('Клятвы и тосты')} />
      <div className="space-y-4 px-5 pt-3">
        <fieldset className="min-w-0">
          <legend className="text-sm font-semibold">{t('Кто говорит')}</legend>
          <div className="flex flex-wrap gap-2 pt-2">
            {choices.map(choice => (
              <label key={choice} className="card-s flex min-h-11 items-center gap-2 px-3 text-[13px]">
                <input name="speech-speaker" type="radio" checked={speaker === choice} onChange={() => {
                  revision.current++
                  setError(false)
                  setSpeaker(choice)
                }} />
                {t(speakers[choice].name)}
              </label>
            ))}
          </div>
        </fieldset>
        {prompts.map((prompt, index) => (
          <label key={prompt} className="block text-[13px] font-medium">
            {t(prompt)}
            <textarea rows={3} maxLength={20_000} value={draft[index] ?? ''} onChange={e => edit(index, e.target.value)}
              className="mt-1 block w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3 text-sm font-normal" />
          </label>
        ))}
        <p className="text-[12px] text-[var(--soft)]">{t('Скачайте речь, чтобы сохранить её после закрытия страницы. Формат TXT сохраняет и те символы, которых нет в шрифте PDF.')}</p>
        <p role="status" className="text-[12px] text-[var(--soft)]">{text && duration}</p>
        <div className="flex flex-wrap gap-2">
          <Dialog>
            <DialogTrigger asChild><button type="button" className={secondaryButton} disabled={!text}>{t('Телесуфлёр')}</button></DialogTrigger>
            <DialogContent showCloseButton={false} className="max-h-[90dvh] overflow-y-auto">
              <DialogTitle>{t('Телесуфлёр')}</DialogTitle>
              <DialogDescription>{duration}</DialogDescription>
              <div tabIndex={0} aria-label={t('Текст для репетиции')} role="region"
                className="max-h-[55dvh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--card)] p-4 text-xl leading-relaxed">
                {text}
              </div>
              <DialogClose asChild><button type="button" className={secondaryButton}>{t('Вернуться к тексту')}</button></DialogClose>
            </DialogContent>
          </Dialog>
          <button type="button" className={secondaryButton} disabled={!text || busy} aria-busy={busy} onClick={() => void savePdf()}>
            {t(busy ? 'Готовим PDF…' : 'Скачать текст в PDF')}
          </button>
          <button type="button" className={secondaryButton} disabled={!text} onClick={saveText}>{t('Скачать TXT')}</button>
        </div>
        {error && <p role="alert" className="text-[12px] text-[var(--rose-ink)]">{t('Не удалось сохранить PDF. Повторите.')}</p>}
      </div>
    </div>
  )
}
