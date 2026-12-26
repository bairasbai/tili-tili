// Format the submitted instant in the device's existing time zone.
export function formatManualSubmissionDate(iso: string, language: 'ru' | 'en'): string {
  return new Date(iso).toLocaleString(language === 'en' ? 'en-GB' : 'ru-RU')
}
