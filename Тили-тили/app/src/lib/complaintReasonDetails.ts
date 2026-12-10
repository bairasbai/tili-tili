import type { ComplaintCategory, ComplaintReasonDetail, ComplaintTarget } from './api/reviews'

export const complaintReasonDetailLabels: Record<ComplaintReasonDetail, string> = {
  fake_profile: 'Поддельная анкета',
  fake_review: 'Поддельный отзыв',
  inappropriate_content: 'Неприемлемые материалы',
  scam_prepayment: 'Мошенническая предоплата',
}

export function complaintReasonDetails(target: ComplaintTarget, category: ComplaintCategory | null): ComplaintReasonDetail[] {
  if (target !== 'vendor' && target !== 'review') return []
  if (category === 'fraud') return ['scam_prepayment']
  if (category !== 'content') return []
  return [target === 'vendor' ? 'fake_profile' : 'fake_review', 'inappropriate_content']
}
