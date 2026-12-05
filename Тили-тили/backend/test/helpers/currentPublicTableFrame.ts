import { expect } from 'vitest'

export const CURRENT_PUBLIC_TABLE_COUNT = 179

const CURRENT_PUBLIC_TABLE_WITNESSES = [
  'venue_banquet_menu_receipts',
  'venue_banquet_menu_versions',
  'venue_banquet_menu_agreements',
  'event_banquet_menus',
  'event_banquet_options',
  'event_banquet_choices',
  'wedding_pre_party_plans',
  'vendor_hall_plans',
  'guest_arrivals',
  'invitation_designs',
  'tilly_actions',
  'media_uploads',
  'media_objects',
  'order_delivery_steps',
  'order_delivery_attachments',
  'guest_thanks_batches',
  'guest_thanks_recipients',
  'support_cases',
  'support_case_events',
  'complaint_appeals',
  'home_tip_decisions',
  'wedding_decisions',
  'wedding_decision_versions',
  'wedding_task_delegations',
  'offer_price_breakdowns',
  'budget_family_contribution_versions',
  'wedding_purchase_versions',
  'wedding_item_versions',
  'shuttle_change_requests',
  'shuttle_pickup_notices',
  'lodging_rooms',
  'lodging_placements',
  'contract_agreements',
  'vendor_free_date_confirmations',
  'vendor_external_calendar_periods',
  'service_plan_manual_orders',
  'vendor_calendar_feeds',
  'wedding_microsites',
  'received_wedding_gift_versions',
  'telegram_guest_link_attempts',
  'telegram_guest_subscriptions',
  'telegram_guest_notifications',
  'telegram_guest_hook_receipts',
  'account_recovery_settings',
  'account_recovery_challenges',
  'account_recovery_limits',
  'account_recovery_mail',
  'account_recovery_requests',
]

export function expectCurrentPublicTableFrame(names: string[]) {
  expect(names).toHaveLength(CURRENT_PUBLIC_TABLE_COUNT)
  expect(names).toEqual(expect.arrayContaining(CURRENT_PUBLIC_TABLE_WITNESSES))
}
