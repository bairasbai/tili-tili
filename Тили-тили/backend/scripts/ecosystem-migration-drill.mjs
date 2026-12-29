import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, lstatSync, existsSync, mkdirSync, writeFileSync, symlinkSync, readlinkSync, realpathSync, unlinkSync, rmdirSync } from 'node:fs'
import { dirname, resolve, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import pg from 'pg'
import { runOssProductEmptyCycle, runOssProductPopulatedCycle } from '../test-support/oss-product-migration-drill.mjs'
import { AUDIT_MIGRATION, runCalendarAdoptionAuditCycle } from '../test-support/calendar-adoption-audit-migration-drill.mjs'
import { MEDIA_MIGRATION, runManagedMediaCycle, runManagedMediaGuardedDown } from '../test-support/managed-media-migration-drill.mjs'
import { ALBUM_MIGRATION, runManagedAlbumCycle, runManagedAlbumGuardedDown } from '../test-support/managed-album-migration-drill.mjs'
import { CONTRACT_MIGRATION, runManagedContractCycle, runManagedContractGuardedDown } from '../test-support/managed-contract-migration-drill.mjs'
import { runOrderDeliveryCycle } from '../test-support/order-delivery-migration-drill.mjs'
import { runOrderDeliveryFilesCycle } from '../test-support/order-delivery-files-migration-drill.mjs'
import { runGuestThanksCycle } from '../test-support/guest-thanks-migration-drill.mjs'
import { runSupportCasesCycle } from '../test-support/support-cases-migration-drill.mjs'
import { COMPLAINT_REASON_DETAIL_MIGRATION,
  runComplaintReasonCycle, runComplaintReasonDetailCycle } from '../test-support/complaint-public-reason-migration-drill.mjs'
import { VENDOR_VERIFICATION_DECLARATIONS_MIGRATION,
  runVendorVerificationDeclarationsCycle } from '../test-support/vendor-verification-declarations-migration-drill.mjs'
import { VENDOR_SAFE_DEAL_MIGRATION, runVendorSafeDealCycle } from '../test-support/vendor-safe-deal-migration-drill.mjs'
import { VENDOR_VERIFICATION_UPLOAD_MIGRATION,
  runVendorVerificationUploadCycle } from '../test-support/vendor-verification-migration-drill.mjs'
import { ALBUM_PHOTO_MODERATION_MIGRATION,
  runAlbumPhotoModerationCycle } from '../test-support/album-photo-moderation-migration-drill.mjs'
import { OFFER_RESOURCE_AGREEMENT_MIGRATION,
  runOfferResourceAgreementCycle } from '../test-support/offer-resource-agreement-migration-drill.mjs'
import { RESOURCE_VENDOR_REPLACEMENT_MIGRATION,
  runResourceVendorReplacementCycle } from '../test-support/resource-vendor-replacement-migration-drill.mjs'
import { CHAT_MESSAGE_REVISIONS_MIGRATION,
  runChatMessageRevisionsCycle } from '../test-support/chat-message-revisions-migration-drill.mjs'
import { runComplaintAppealCycle } from '../test-support/complaint-appeals-migration-drill.mjs'
import { HOME_TIP_DECISIONS_MIGRATION, runHomeTipDecisionsCycle } from '../test-support/home-tip-decisions-migration-drill.mjs'
import { TASK_APPLICABILITY_MIGRATION, runTaskApplicabilityCycle } from '../test-support/task-applicability-migration-drill.mjs'
import { CHECKLIST_STAGES_MIGRATION, runChecklistStagesCycle } from '../test-support/checklist-plan-stages-migration-drill.mjs'
import { FINAL_MENU_MIGRATION, runFinalMenuCycle } from '../test-support/checklist-final-menu-migration-drill.mjs'
import { COUPLE_DECISIONS_MIGRATION, runCoupleDecisionsCycle } from '../test-support/couple-decisions-migration-drill.mjs'
import { TASK_DELEGATIONS_MIGRATION, runTaskDelegationsCycle } from '../test-support/task-delegations-migration-drill.mjs'
import { OFFER_PRICING_MIGRATION, runOfferPricingCycle } from '../test-support/offer-pricing-migration-drill.mjs'
import { OFFER_FORMULA_MIGRATION, runOfferFormulaCycle } from '../test-support/offer-formula-migration-drill.mjs'
import { FAMILY_CONTRIBUTION_MIGRATION, runFamilyContributionCycle } from '../test-support/family-contribution-migration-drill.mjs'
import { BUDGET_DEAL_LINK_MIGRATION, runBudgetDealLinkCycle } from '../test-support/budget-deal-link-migration-drill.mjs'
import { WEDDING_PURCHASES_MIGRATION, runWeddingPurchasesCycle } from '../test-support/wedding-purchases-migration-drill.mjs'
import { RENTAL_DEPOSITS_MIGRATION, runRentalDepositsCycle } from '../test-support/wedding-rental-deposits-migration-drill.mjs'
import { ITEM_SETS_MIGRATION, runItemSetsCycle } from '../test-support/wedding-item-sets-migration-drill.mjs'
import { SHUTTLE_TRIPS_MIGRATION, runShuttleTripsCycle } from '../test-support/shuttle-trips-migration-drill.mjs'
import { SHUTTLE_CHANGES_MIGRATION, runShuttleChangesCycle } from '../test-support/shuttle-changes-migration-drill.mjs'
import { ARRIVAL_BOARDING_MIGRATION, runArrivalBoardingCycle } from '../test-support/arrival-boarding-migration-drill.mjs'
import { PERSON_LODGING_MIGRATION, runPersonLodgingCycle } from '../test-support/person-lodging-migration-drill.mjs'
import { WEDDING_STAFF_MIGRATION, runWeddingStaffCycle } from '../test-support/wedding-staff-migration-drill.mjs'
import { PLANB_BATCH_MIGRATION, PLANB_SCENARIOS_MIGRATION, PLANB_SCENARIOS_LATEST, PLANB_GUEST_ADDRESS_MIGRATION,
  PLANB_GUEST_ADDRESS_LATEST, runPlanBBatchCycle, runPlanBBatchGuardedDown, runPlanBScenarioCycle,
  runPlanBGuestAddressCycle, DAYX_COORDINATION_MIGRATION, DAYX_COORDINATION_LATEST, runDayXCoordinationCycle,
  PLANB_URGENT_EVENT_LATEST, runPlanBUrgentEventCycle } from '../test-support/planb-notification-migration-drill.mjs'
import { snapshotPublic } from '../test-support/ecosystem-snapshot.mjs'
import {
  ACCOUNT_RECOVERY_MIGRATION, ACCOUNT_RECOVERY_QUEUE_MIGRATION,
  runAccountRecoveryCycle, runAccountRecoveryQueueCycle,
} from '../test-support/account-recovery-migration-drill.mjs'
import { runUndatedDayScopeCycle } from '../test-support/deal-day-scope-undated-drill.mjs'
import { runAtomicDayScopeCycle } from '../test-support/deal-day-scope-atomic-drill.mjs'
import { runAdditionalEventCycle } from '../test-support/additional-event-migration-drill.mjs'
import { runUndatedAdditionalEmptyCycle, runUndatedAdditionalPopulatedCycle } from '../test-support/additional-event-undated-migration-drill.mjs'
import { runCalendarBoundsEmptyCycle, runCalendarBoundsPopulatedCycle } from '../test-support/calendar-bounds-migration-drill.mjs'

// This is a local schema/fixture drill. Historical receipt fixtures are
// synthetic database history, never proof of real human consent or delivery.
// No fake migration mode, schema drops, database deletion or Redis access.
const DATABASES = [
  'tili_ecosystem_migration_drill10_20260930_test',
  'tili_ecosystem_migration_drill11_20260930_test',
  'tili_ecosystem_migration_drill12_20260930_test',
  'tili_ecosystem_migration_drill13_20260930_test',
  'tili_ecosystem_migration_drill14_20260930_test',
  'tili_ecosystem_migration_drill15_20260930_test',
  'tili_ecosystem_migration_drill16_20260930_test',
  'tili_ecosystem_migration_drill17_20260930_test',
  'tili_ecosystem_migration_drill18_20260930_test',
  'tili_ecosystem_migration_drill19_20260930_test',
  'tili_ecosystem_migration_drill20_20260930_test',
  'tili_ecosystem_migration_drill21_20261003_test',
  'tili_ecosystem_migration_drill22_20261007_test',
  'tili_ecosystem_migration_drill23_20261007_test',
  'tili_ecosystem_migration_drill24_20261007_test',
  'tili_ecosystem_migration_drill25_20261018_test',
  'tili_ecosystem_migration_drill28_20261019_test',
  'tili_ecosystem_migration_drill29_20261021_test',
  'tili_ecosystem_migration_drill30_20261021_test',
  'tili_ecosystem_migration_drill31_20261021_test',
  'tili_ecosystem_migration_drill32_20261021_test',
  'tili_ecosystem_migration_drill33_20261021_test',
  'tili_ecosystem_migration_drill34_20261023_test',
  'tili_ecosystem_migration_drill35_20261024_test',
  'tili_ecosystem_migration_drill36_20261025_test',
  'tili_ecosystem_migration_drill37_20261025_test',
  'tili_ecosystem_migration_drill38_20261025_test',
  'tili_ecosystem_migration_drill39_20261025_test',
  'tili_ecosystem_migration_drill40_20261026_test',
]
const selectedPort = process.env.TILI_DISPOSABLE_PG_PORT ?? '55432'
assert(['55432', '15432'].includes(selectedPort), 'Only the explicitly approved disposable cluster ports are allowed')
const FIRST = 1763000000000, PRE_IDENTITY = 1763510000000, PREPLAN = 1763550000000, PRECOMMITMENT = 1763610000000, PRE_INVENTORY = 1763700000000, PRE_RECOVERY = 1763800000000, RECOVERY = 1763810000000, PLANB_LATEST = 1763820000000, FR018_LATEST = 1763825000000, FR011_LATEST = 1763830000000, LATEST = 1763835000000
const SUPPORT_WEDDING_MIGRATION = '1765150000000_support_case_weddings'
const SUPPORT_WEDDING_LATEST = 1765150000000
const CONTRACT_AGREEMENT_MIGRATION = '1765160000000_contract_agreements'
const CONTRACT_AGREEMENT_LATEST = 1765160000000
const VENDOR_FREE_DATE_MIGRATION = '1765170000000_vendor_free_date_confirmations'
const VENDOR_FREE_DATE_LATEST = 1765170000000
const EXTERNAL_CALENDAR_MIGRATION = '1765180000000_vendor_external_calendar'
const EXTERNAL_CALENDAR_LATEST = 1765180000000
const WEDDING_DATE_TASK_MIGRATION = '1765190000000_complete_wedding_date_task'
const WEDDING_DATE_TASK_LATEST = 1765190000000
const SERVICE_PLAN_LATEST = 1765600000000
const SERVICE_PLAN_MIGRATION = '1765600000000_service_plan_prices'

const SERVICE_PLAN_MANUAL_LATEST = 1765610000000
const SERVICE_PLAN_MANUAL_MIGRATION = '1765610000000_service_plan_manual_orders'
const GUEST_NOTES_LATEST = 1765620000000
const GUEST_NOTES_MIGRATION = '1765620000000_guest_accommodation_notes'
const CALENDAR_FEED_LATEST = 1765630000000
const CALENDAR_FEED_MIGRATION = '1765630000000_vendor_calendar_feeds'
const MICROSITE_LATEST = 1765640000000
const MICROSITE_MIGRATION = '1765640000000_wedding_microsites'
const ARTIST_PROFILE_LATEST = 1765650000000
const ARTIST_PROFILE_MIGRATION = '1765650000000_vendor_artist_profile'
const RECEIVED_GIFT_LATEST = 1765660000000
const RECEIVED_GIFT_MIGRATION = '1765660000000_received_wedding_gifts'
const GUEST_ARRIVALS_LATEST = 1765730000000
const GUEST_ARRIVALS_MIGRATION = '1765730000000_guest_arrivals'
const PRE_PARTY_LATEST = 1765740000000
const PRE_PARTY_MIGRATION = '1765740000000_wedding_pre_party_plans'
const HALL_PLANS_LATEST = 1765750000000
const HALL_PLANS_MIGRATION = '1765750000000_vendor_hall_plans'
const HALL_PLACEMENT_LATEST = 1765760000000
const HALL_PLACEMENT_MIGRATION = '1765760000000_seating_hall_placement'
const RENTAL_RETURN_DETAILS_LATEST = 1765770000000
const RENTAL_RETURN_DETAILS_MIGRATION = '1765770000000_wedding_rental_return_details'
const EVENT_MENU_LATEST = 1765780000000
const EVENT_MENU_MIGRATION = '1765780000000_event_banquet_menus'
const VENUE_MENU_LATEST = 1765790000000
const VENUE_MENU_MIGRATION = '1765790000000_venue_banquet_menu_agreements'
const VENDOR_PROFILE_REVISION_LATEST = 1765800000000
const VENDOR_PROFILE_REVISION_MIGRATION = '1765800000000_vendor_profile_revision'
const EVENT_COORDINATION_LATEST = 1765810000000
const EVENT_COORDINATION_MIGRATION = '1765810000000_event_coordination_scope'
const EXTERNAL_CHAT_RETRY_LATEST = 1765820000000
const EXTERNAL_CHAT_RETRY_MIGRATION = '1765820000000_external_vendor_message_retries'
const FAMILY_SIDE_LATEST = 1765670000000
const FAMILY_SIDE_MIGRATION = '1765670000000_budget_family_contribution_sides'
const TELEGRAM_GUEST_LATEST = 1765680000000
const TELEGRAM_GUEST_MIGRATION = '1765680000000_telegram_guest_notices'
const RESCHEDULE_DATE_PREVIEW_LATEST = 1765910000000
const RESCHEDULE_DATE_PREVIEW_MIGRATION = '1765910000000_wedding_reschedule_date_preview'
const EVENT_ARRIVAL_PENDING_LATEST = 1765920000000
const EVENT_ARRIVAL_PENDING_MIGRATION = '1765920000000_event_arrival_pending'
const VENDOR_PACKAGE_COMPARISON_RATE_LATEST = 1765930000000
const VENDOR_PACKAGE_COMPARISON_RATE_MIGRATION = '1765930000000_vendor_package_comparison_rate'

async function runServicePlanManualCycle(fixture) {
  const before = await snapshot()
  await migrate('up', SERVICE_PLAN_MANUAL_LATEST)
  const after = await snapshot()
  assert.deepEqual(after.data.service_plan_manual_orders, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? after.data.pgmigrations.filter(row => row.name !== SERVICE_PLAN_MANUAL_MIGRATION)
      : after.data[table]
    assert.deepEqual(actual, rows, 'Manual service plans changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= SERVICE_PLAN_MANUAL_LATEST).map(row => row.name))
  await migrate('up', SERVICE_PLAN_MANUAL_LATEST)
  assert.deepEqual(await snapshot(), after)
  await migrate('down', SERVICE_PLAN_MANUAL_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', SERVICE_PLAN_MANUAL_LATEST)
  const id = randomUUID()
  await db.query(`
    insert into service_plan_orders
      (id, plan_code, target_id, customer_id, price_id, amount, terms_version, terms_text, quote_expires_at, provider)
    select $1, plan_code, $2, $3, id, amount, 1, 'Synthetic manual transfer', statement_timestamp() + interval '1 hour', 'sber_manual'
    from service_plan_prices where plan_code = 'wedding' and revision = 1
  `, [id, fixture.wedding, fixture.owner])
  await db.query(`insert into service_plan_manual_orders(order_id, save_receipt_copy, submitted_at)
    values ($1, false, statement_timestamp())`, [id])
  const reported = await snapshot()
  const down = await migrate('down', SERVICE_PLAN_MANUAL_MIGRATION, 'service_plan_manual_orders_preserve', true)
  assert(/code:\s*['"]23514['"]/.test(down.output))
  assert.deepEqual(await snapshot(), reported)
}

async function runGuestNotesCycle(guestId) {
  const before = await snapshot()
  await migrate('up', GUEST_NOTES_LATEST)
  const after = await snapshot()
  assert(after.data.guests.some(guest => guest.id === guestId))
  assert(after.data.guests.every(guest => guest.child_needs === null && guest.accessibility_needs === null))
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'guests'
      ? after.data.guests.map(({ child_needs: _child, accessibility_needs: _access, ...guest }) => guest)
      : table === 'pgmigrations'
        ? after.data.pgmigrations.filter(row => row.name !== GUEST_NOTES_MIGRATION)
        : after.data[table]
    assert.deepEqual(actual, rows, 'Guest notes changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= GUEST_NOTES_LATEST).map(row => row.name))
  await migrate('up', GUEST_NOTES_LATEST)
  assert.deepEqual(await snapshot(), after)
  await migrate('down', GUEST_NOTES_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', GUEST_NOTES_LATEST)
  for (const notes of [
    ['Синтетический детский стульчик', null],
    [null, 'Синтетический вход без ступеней'],
  ]) {
    await write('update guests set child_needs=$2, accessibility_needs=$3 where id=$1', [guestId, ...notes])
    const populated = await snapshot()
    const down = await migrate('down', GUEST_NOTES_MIGRATION, 'guest_accommodation_notes_preserve', true)
    assert(/code:\s*['"]23514['"]/.test(down.output))
    assert.deepEqual(await snapshot(), populated)
  }
}

async function runVendorCalendarFeedCycle(vendorId) {
  const before = await snapshot()
  await migrate('up', CALENDAR_FEED_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.vendor_calendar_feeds, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== CALENDAR_FEED_MIGRATION)
      : installed.data[table]
    assert.deepEqual(after, rows, 'Calendar feeds changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= CALENDAR_FEED_LATEST).map(row => row.name))
  await migrate('up', CALENDAR_FEED_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', CALENDAR_FEED_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', CALENDAR_FEED_LATEST)
  for (const digest of ['a'.repeat(64), null]) {
    await write(`insert into vendor_calendar_feeds(vendor_id,revision,token_digest) values($1,$2,$3)
      on conflict (vendor_id) do update set revision=excluded.revision,token_digest=excluded.token_digest`, [vendorId, randomUUID(), digest])
    const configured = await snapshot()
    await migrate('down', CALENDAR_FEED_MIGRATION, 'Calendar subscription settings exist', true)
    assert.deepEqual(await snapshot(), configured)
  }
}

async function runWeddingMicrositeCycle(fixture) {
  const before = await snapshot()
  await migrate('up', MICROSITE_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.wedding_microsites, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== MICROSITE_MIGRATION)
      : installed.data[table]
    assert.deepEqual(after, rows, 'Wedding microsites changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= MICROSITE_LATEST).map(row => row.name))
  await migrate('up', MICROSITE_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', MICROSITE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', MICROSITE_LATEST)
  await write(`insert into wedding_microsites(wedding_id,revision,page_token,published_by,title)
    values($1,$2,$3,$4,'Synthetic wedding website')`, [fixture.wedding, randomUUID(), 'a'.repeat(43), fixture.owner])
  const published = await snapshot()
  await migrate('down', MICROSITE_MIGRATION, 'Wedding site revisions exist', true)
  assert.deepEqual(await snapshot(), published)
  await write('select revoke_wedding_microsites($1,null)', [fixture.wedding])
  const revoked = await snapshot()
  assert(revoked.data.wedding_microsites.every(row => row.page_token === null && row.title === null))
  await migrate('down', MICROSITE_MIGRATION, 'Wedding site revisions exist', true)
  assert.deepEqual(await snapshot(), revoked)
}

async function runArtistProfileCycle() {
  const [userId, vendorId] = [randomUUID(), randomUUID()]
  await write("insert into users(id,phone,name) values($1,'+15550004510','Synthetic artist profile owner')", [userId])
  await write("insert into vendors(id,user_id,category_id,name) values($1,$2,'show','Synthetic migration artist')", [vendorId, userId])
  const before = await snapshot()
  await migrate('up', ARTIST_PROFILE_LATEST)
  const installed = await snapshot()
  for (const [table, oldRows] of Object.entries(before.data)) {
    const after = table === 'vendors'
      ? installed.data.vendors.map(({ artist_genre, artist_set_duration, artist_rider, ...vendor }) => {
        assert.equal(artist_genre, null)
        assert.equal(artist_set_duration, null)
        assert.equal(artist_rider, null)
        return vendor
      })
      : table === 'pgmigrations'
        ? installed.data.pgmigrations.filter(row => row.name !== ARTIST_PROFILE_MIGRATION)
        : installed.data[table]
    assert.deepEqual(after, oldRows, 'Artist profile changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= ARTIST_PROFILE_LATEST).map(row => row.name))
  await migrate('up', ARTIST_PROFILE_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', ARTIST_PROFILE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', ARTIST_PROFILE_LATEST)
  await write("update vendors set artist_genre='cover_band',artist_set_duration='2 × 30 мин' where id=$1", [vendorId])
  const populated = await snapshot()
  await migrate('down', ARTIST_PROFILE_MIGRATION, 'artist profile data exists', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runReceivedGiftCycle(fixture) {
  const before = await snapshot()
  await migrate('up', RECEIVED_GIFT_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.received_wedding_gift_versions, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== RECEIVED_GIFT_MIGRATION)
      : installed.data[table]
    assert.deepEqual(after, rows, 'Received gifts changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= RECEIVED_GIFT_LATEST).map(row => row.name))
  await migrate('up', RECEIVED_GIFT_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', RECEIVED_GIFT_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', RECEIVED_GIFT_LATEST)
  await write(`insert into received_wedding_gift_versions
    (wedding_id,id,version,operation_id,recorded_by,giver_name,cash_amount,thanked,archived)
    values($1,$2,1,$3,$4,'Synthetic gift giver',12345,false,false)`,
  [fixture.wedding, randomUUID(), randomUUID(), fixture.owner])
  const populated = await snapshot()
  await migrate('down', RECEIVED_GIFT_MIGRATION, 'received wedding gift history exists', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runFamilyContributionSideCycle(fixture) {
  const id = randomUUID()
  const oldWrite = `insert into budget_family_contribution_versions
    (wedding_id,id,version,label,promised_amount,received_amount,archived)
    values($1,$2,$3,'Synthetic family source',301,101,false)`
  const newWrite = `insert into budget_family_contribution_versions
    (wedding_id,id,version,label,promised_amount,received_amount,archived,side)
    values($1,$2,$3,'Synthetic family source',301,101,false,$4)`
  await write(oldWrite, [fixture.wedding, id, 1])
  const before = await snapshot()
  await migrate('up', FAMILY_SIDE_LATEST)
  const installed = await snapshot()
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations' ? installed.data.pgmigrations.filter(row => row.name !== FAMILY_SIDE_MIGRATION)
      : table === 'budget_family_contribution_versions' ? installed.data[table].map(({ side, ...row }) => {
        assert.equal(side, null)
        return row
      }) : installed.data[table]
    assert.deepEqual(after, rows, 'Family contribution sides changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= FAMILY_SIDE_LATEST).map(row => row.name))
  await migrate('up', FAMILY_SIDE_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', FAMILY_SIDE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', FAMILY_SIDE_LATEST)
  await write(newWrite, [fixture.wedding, id, 2, 'bride_family'])
  await write(oldWrite, [fixture.wedding, id, 3])
  await write(newWrite, [fixture.wedding, id, 4, null])
  const { rows } = await db.query(`select side from budget_family_contribution_versions
    where wedding_id=$1 and id=$2 order by version`, [fixture.wedding, id])
  assert.deepEqual(rows.map(row => row.side), [null, 'bride_family', 'bride_family', null])
  const populated = await snapshot()
  await migrate('down', FAMILY_SIDE_MIGRATION, 'family contribution sides exist', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runTelegramGuestCycle(fixture) {
  const before = await snapshot()
  await migrate('up', TELEGRAM_GUEST_LATEST)
  const installed = await snapshot()
  for (const table of ['telegram_guest_link_attempts', 'telegram_guest_subscriptions', 'telegram_guest_notifications', 'telegram_guest_hook_receipts']) {
    assert.deepEqual(installed.data[table], [])
  }
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations' ? installed.data.pgmigrations.filter(row => row.name !== TELEGRAM_GUEST_MIGRATION) : installed.data[table]
    assert.deepEqual(after, rows, 'Guest Telegram changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= TELEGRAM_GUEST_LATEST).map(row => row.name))
  await migrate('up', TELEGRAM_GUEST_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', TELEGRAM_GUEST_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', TELEGRAM_GUEST_LATEST)
  const { rows: [person] } = await db.query('select party_id from guests where id=$1', [fixture.guestYes])
  const subscription = randomUUID()
  await write(`insert into telegram_guest_subscriptions(id,party_id,invite_hash,chat_id)
    select $1,id,encode(sha256(convert_to(invite_token,'UTF8')),'hex'),123005 from guest_parties where id=$2`, [subscription, person.party_id])
  await write("insert into telegram_guest_notifications(subscription_id,kind,source_id) values($1,'planb',$2)", [subscription, randomUUID()])
  const populated = await snapshot()
  await migrate('down', TELEGRAM_GUEST_MIGRATION, 'telegram guest state exists', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runGuestArrivalsCycle(fixture) {
  const before = await snapshot()
  await migrate('up', GUEST_ARRIVALS_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.guest_arrivals, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== GUEST_ARRIVALS_MIGRATION) : installed.data[table]
    assert.deepEqual(actual, rows, 'Guest arrivals changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= GUEST_ARRIVALS_LATEST).map(row => row.name))
  await migrate('up', GUEST_ARRIVALS_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', GUEST_ARRIVALS_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', GUEST_ARRIVALS_LATEST)
  await write(`insert into guest_arrivals (id,wedding_id,party_id,arrives_at,transport)
    select $1,wedding_id,party_id,'2027-06-14T06:00:00Z','Synthetic train' from guests where id=$2`,
  [randomUUID(), fixture.guestYes])
  const populated = await snapshot()
  assert.equal(populated.data.guest_arrivals.length, 1)
  await migrate('down', GUEST_ARRIVALS_MIGRATION, 'Guest arrival records must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runPrePartyCycle(fixture) {
  const before = await snapshot()
  await migrate('up', PRE_PARTY_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.wedding_pre_party_plans, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== PRE_PARTY_MIGRATION) : installed.data[table]
    assert.deepEqual(actual, rows, 'Private party plans changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= PRE_PARTY_LATEST).map(row => row.name))
  await migrate('up', PRE_PARTY_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', PRE_PARTY_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', PRE_PARTY_LATEST)
  await write(`insert into wedding_pre_party_plans (wedding_id,user_id,revision,kind,budget_amount,participants)
    values ($1,$2,$3,'bachelorette',1000,3)`, [fixture.wedding, fixture.owner, randomUUID()])
  const populated = await snapshot()
  assert.equal(populated.data.wedding_pre_party_plans.length, 1)
  await migrate('down', PRE_PARTY_MIGRATION, 'Private pre-party plans must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runHallPlansCycle(vendorId) {
  const before = await snapshot()
  await migrate('up', HALL_PLANS_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data.vendor_hall_plans, [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== HALL_PLANS_MIGRATION) : installed.data[table]
    assert.deepEqual(actual, rows, 'Venue hall plans changed prior data in ' + table)
  }
  await migrate('up', HALL_PLANS_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', HALL_PLANS_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', HALL_PLANS_LATEST)
  await write(`insert into vendor_hall_plans (vendor_id,id,name,preset,tables,published,version)
    values($1,$2,'Synthetic hall','round','[{"x":360,"y":100,"seats":4,"shape":"long","head":true,"rotation":0}]',true,1)`,
  [vendorId, randomUUID()])
  const populated = await snapshot()
  assert.equal(populated.data.vendor_hall_plans.length, 1)
  await migrate('down', HALL_PLANS_MIGRATION, 'Venue hall plans must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runHallPlacementCycle(weddingId) {
  const tableId = randomUUID()
  await write("insert into tables(id,wedding_id,name,capacity,sort) values($1,$2,'Synthetic layout table',8,99)", [tableId, weddingId])
  const before = await snapshot()
  await migrate('up', HALL_PLACEMENT_LATEST)
  const installed = await snapshot()
  assert(installed.data.tables.every(row => row.floor_placement === null))
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== HALL_PLACEMENT_MIGRATION)
      : table === 'tables'
        ? installed.data.tables.map(({ floor_placement: _placement, ...row }) => row)
        : installed.data[table]
    assert.deepEqual(actual, rows, 'Initial placement changed prior data in ' + table)
  }
  await migrate('up', HALL_PLACEMENT_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', HALL_PLACEMENT_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', HALL_PLACEMENT_LATEST)
  await write(`update tables set floor_placement='{"x":240,"y":200,"shape":"long","rotation":90}' where id=$1`, [tableId])
  const populated = await snapshot()
  assert.deepEqual(populated.data.tables.find(row => row.id === tableId)?.floor_placement, { x: 240, y: 200, shape: 'long', rotation: 90 })
  await migrate('down', HALL_PLACEMENT_MIGRATION, 'Imported seating placements must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runRentalReturnDetailsCycle(fixture) {
  const id = randomUUID()
  await write(`insert into wedding_purchase_versions
    (wedding_id,id,version,title,quantity,unit,category_id,status,status_changed,actor_id,
      rental_pickup_on,rental_return_on,deposit_expected,deposit_paid,deposit_refunded,deposit_disputed,rental_changed)
    values ($1,$2,1,'Legacy rental',1,'item','b2','needed',true,$3,'2027-06-14','2027-06-16',1000,0,0,0,true)`,
  [fixture.wedding, id, fixture.owner])
  const before = await snapshot()
  await migrate('up', RENTAL_RETURN_DETAILS_LATEST)
  const installed = await snapshot()
  for (const [table, rows] of Object.entries(before.data)) {
    if (table === 'pgmigrations') {
      assert.deepEqual(installed.data.pgmigrations.filter(row => row.name !== RENTAL_RETURN_DETAILS_MIGRATION), rows)
    } else if (table === 'wedding_purchase_versions') {
      assert.deepEqual(installed.data[table], rows.map(row => ({ ...row, rental_return_time: null, rental_return_address: null })))
    } else {
      assert.deepEqual(installed.data[table], rows, 'Rental return details changed prior data in ' + table)
    }
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= RENTAL_RETURN_DETAILS_LATEST).map(row => row.name))
  await migrate('up', RENTAL_RETURN_DETAILS_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', RENTAL_RETURN_DETAILS_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', RENTAL_RETURN_DETAILS_LATEST)
  await write(`update wedding_purchase_versions set rental_return_time='09:15',
    rental_return_address='Synthetic return address' where wedding_id=$1 and id=$2 and version=1`, [fixture.wedding, id])
  await write(`insert into wedding_purchase_versions
    (wedding_id,id,version,title,quantity,unit,category_id,status,status_changed,actor_id,
      rental_pickup_on,rental_return_on,deposit_expected,deposit_paid,deposit_refunded,deposit_disputed,rental_changed)
    select wedding_id,id,2,title,quantity,unit,category_id,'ordered',true,actor_id,
      rental_pickup_on,rental_return_on,deposit_expected,deposit_paid,deposit_refunded,deposit_disputed,true
    from wedding_purchase_versions where wedding_id=$1 and id=$2 and version=1`, [fixture.wedding, id])
  const populated = await snapshot()
  const history = populated.data.wedding_purchase_versions.filter(row => row.id === id)
  const first = history.find(row => row.version === 1)
  const current = history.find(row => row.version === 2)
  assert.equal(first.rental_return_time, '09:15:00')
  assert.equal(first.rental_return_address, 'Synthetic return address')
  assert.equal(current.rental_return_time, null)
  assert.equal(current.rental_return_address, null)
  await migrate('down', RENTAL_RETURN_DETAILS_MIGRATION, 'wedding_rental_return_details_must_be_preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runEventMenuCycle(fixture) {
  const before = await snapshot()
  await migrate('up', EVENT_MENU_LATEST)
  const installed = await snapshot()
  const added = ['event_banquet_menus', 'event_banquet_options', 'event_banquet_choices']
  for (const table of added) assert.deepEqual(installed.data[table], [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== EVENT_MENU_MIGRATION) : installed.data[table]
    assert.deepEqual(actual, rows, 'Event menus changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= EVENT_MENU_LATEST).map(row => row.name))
  await migrate('up', EVENT_MENU_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', EVENT_MENU_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', EVENT_MENU_LATEST)

  const { wedding, guestYes } = fixture
  const event = randomUUID(), option = randomUUID()
  await write("insert into wedding_events(id,wedding_id,name,kind,date,time_zone,is_main) values($1,$2,'Synthetic banquet','banquet','2027-06-15','Europe/Moscow',false)", [event, wedding])
  await write('insert into guest_event_invitations(wedding_id,event_id,guest_id) values($1,$2,$3)', [wedding, event, guestYes])
  await write('insert into event_banquet_menus(wedding_id,event_id,revision) values($1,$2,$3)', [wedding, event, randomUUID()])
  await write("insert into event_banquet_options(id,wedding_id,event_id,name,position) values($1,$2,$3,'Synthetic dish',0)", [option, wedding, event])
  await write('insert into event_banquet_choices(wedding_id,event_id,guest_id,option_id,revision) values($1,$2,$3,$4,$5)',
    [wedding, event, guestYes, option, randomUUID()])
  const populated = await snapshot()
  for (const table of added) assert.equal(populated.data[table].length, 1)
  await migrate('down', EVENT_MENU_MIGRATION, 'Additional banquet menus and choices must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runVenueMenuCycle(fixture) {
  const before = await snapshot()
  await migrate('up', VENUE_MENU_LATEST)
  const installed = await snapshot()
  const added = ['venue_banquet_schedule_revisions', 'venue_banquet_menu_versions',
    'venue_banquet_menu_agreements', 'venue_banquet_menu_receipts']
  for (const table of added) assert.deepEqual(installed.data[table], [])
  for (const [table, rows] of Object.entries(before.data)) {
    const actual = table === 'pgmigrations'
      ? installed.data[table].filter(row => row.name !== VENUE_MENU_MIGRATION) : installed.data[table]
    assert.deepEqual(actual, rows, 'Venue menu agreement changed prior data in ' + table)
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= VENUE_MENU_LATEST).map(row => row.name))
  await migrate('up', VENUE_MENU_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', VENUE_MENU_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', VENUE_MENU_LATEST)

  const { wedding, deal, secondEvent } = fixture
  const scheduleEvent = randomUUID()
  await write("insert into wedding_events(id,wedding_id,name,kind,date,time_zone,is_main) values($1,$2,'Synthetic moved banquet','banquet','2027-06-15','Europe/Moscow',false)", [scheduleEvent, wedding])
  await write("update wedding_events set date='2027-06-16' where id=$1", [scheduleEvent])
  await write("update wedding_events set date='2027-06-15' where id=$1", [scheduleEvent])
  const revised = await snapshot()
  assert.deepEqual(revised.data.venue_banquet_menu_versions, [])
  assert.equal(revised.data.venue_banquet_schedule_revisions.length, 1)
  assert.equal(Number(revised.data.venue_banquet_schedule_revisions[0].revision), 3)
  await migrate('down', VENUE_MENU_MIGRATION, 'Banquet schedule revisions must be preserved', true)
  assert.deepEqual(await snapshot(), revised)
  await write('delete from wedding_events where id=$1', [scheduleEvent])

  const version = randomUUID()
  await write(`insert into venue_banquet_menu_versions(wedding_id,deal_id,event_id,id,binding,preview_revision,
      event_name,event_date,event_time_zone,schedule_revision,recipient_id,recipient_name,summary,sent_at,confirmed_at)
    values($1,$2,$3,$4,$5,$6,'Banquet','2027-06-15','Europe/Moscow',1,$7,'Synthetic venue','{"dishes":[]}',now(),now())`,
  [wedding, deal, secondEvent, version, '1'.repeat(64), '2'.repeat(64), randomUUID()])
  await write('insert into venue_banquet_menu_agreements(wedding_id,deal_id,event_id,confirmed_id) values($1,$2,$3,$4)',
    [wedding, deal, secondEvent, version])
  await write('insert into venue_banquet_menu_receipts(wedding_id,deal_id,event_id,key_digest,action_digest) values($1,$2,$3,$4,$5)',
    [wedding, deal, secondEvent, '3'.repeat(64), '4'.repeat(64)])
  const populated = await snapshot()
  assert.deepEqual(populated.data.venue_banquet_schedule_revisions, [])
  for (const table of added.slice(1)) assert.equal(populated.data[table].length, 1)
  await migrate('down', VENUE_MENU_MIGRATION, 'Approved banquet menu versions must be preserved', true)
  assert.deepEqual(await snapshot(), populated)
}

async function runVendorProfileRevisionCycle() {
  const before = await snapshot()
  assert(before.data.vendors.length > 0, 'Expected existing vendor profiles')
  await migrate('up', VENDOR_PROFILE_REVISION_LATEST)
  const after = await snapshot()
  const revisions = after.data.vendors.map(row => row.profile_revision)
  for (const revision of revisions) assert.match(revision, /^[a-f0-9]{64}$/)
  assert.equal(new Set(revisions).size, before.data.vendors.length)
  for (const [table, rows] of Object.entries(before.data)) {
    if (table === 'vendors') {
      assert.deepEqual(after.data.vendors.map(({ profile_revision: _profileRevision, ...row }) => row), rows)
    } else if (table === 'pgmigrations') {
      assert.deepEqual(after.data.pgmigrations.filter(row => row.name !== VENDOR_PROFILE_REVISION_MIGRATION), rows)
    } else {
      assert.deepEqual(after.data[table], rows, 'Vendor profile revision changed prior data in ' + table)
    }
  }
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= VENDOR_PROFILE_REVISION_LATEST).map(row => row.name))
  await migrate('up', VENDOR_PROFILE_REVISION_LATEST)
  assert.deepEqual(await snapshot(), after)
  await migrate('down', VENDOR_PROFILE_REVISION_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', VENDOR_PROFILE_REVISION_LATEST)
}

async function runEventCoordinationScopeCycle({ wedding, deal, owner }) {
  const table = 'wedding_event_coordination_scopes'
  const index = 'wedding_event_coordination_scopes_pkey'
  const trigger = 'wedding_event_coordination_scope'
  const procedure = 'record_event_coordination_scope'
  const scope = async (upgraded, eventSource = 'wedding_events') => (await db.query(`select e.id,e.location,
      encode(sha256(convert_to(jsonb_build_array(e.id,e.date,e.time_zone,
        extract(epoch from ${upgraded ? 'case when es.event_id is null then e.modified_at else es.scope_at end' : 'e.modified_at'}),
        h.current_version_id,d.vendor_id,d.external_name)::text,'UTF8')),'hex') as key
    from deals d join ${eventSource} e on e.wedding_id=d.wedding_id and e.is_main
    left join deal_day_scope_heads h on h.wedding_id=d.wedding_id and h.deal_id=d.id
    ${upgraded ? 'left join wedding_event_coordination_scopes es on es.event_id=e.id' : ''}
    where d.wedding_id=$1 and d.id=$2`, [wedding, deal])).rows[0]
  const legacy = await scope(false)
  assert.match(legacy.key, /^[a-f0-9]{64}$/)
  await write(`insert into dayx_vendor_status(wedding_id,deal_id,scope_key,revision,planned_arrival_at,arrived_at,arrived_by,ready_at,ready_by)
    values($1,$2,$3,$4,'2027-06-14T10:00:00Z',now(),$5,now(),$5)`, [wedding, deal, legacy.key, randomUUID(), owner])
  const before = await snapshot()
  const priorRows = data => {
    const previous = { ...data }
    delete previous.pgmigrations
    delete previous[table]
    return previous
  }
  await migrate('up', EVENT_COORDINATION_LATEST)
  const installed = await snapshot()
  assert.deepEqual(installed.data[table], [])
  assert.deepEqual(priorRows(installed.data), priorRows(before.data), 'Installing the scope preserves every existing data row')
  assert.deepEqual(installed.data.pgmigrations.filter(row => row.name !== EVENT_COORDINATION_MIGRATION), before.data.pgmigrations)
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= EVENT_COORDINATION_LATEST).map(row => row.name))

  const { schema } = installed
  assert.deepEqual(schema.relations.filter(row => row.relname === table || row.relname === index)
    .map(row => [row.relname, row.relkind]), [[table, 'r'], [index, 'i']])
  assert.deepEqual(schema.columns.filter(row => row.table_name === table)
    .map(row => [row.column_name, row.data_type, row.is_nullable]), [['event_id', 'uuid', 'NO'], ['scope_at', 'timestamp with time zone', 'YES']])
  assert.deepEqual(schema.constraints.filter(row => row.table_name === table).map(row => [row.contype, row.definition]), [
    ['f', 'FOREIGN KEY (event_id) REFERENCES wedding_events(id) ON DELETE CASCADE'],
    ['p', 'PRIMARY KEY (event_id)'],
  ])
  assert.deepEqual(schema.indexes.filter(row => row.tablename === table).map(row => row.indexname), [index])
  const triggers = schema.triggers.filter(row => row.tgname === trigger)
  assert.equal(triggers.length, 1)
  assert.equal(triggers[0].table_name, 'wedding_events')
  assert.equal(triggers[0].tgenabled, 'O')
  assert.match(triggers[0].definition, /AFTER UPDATE ON (?:public\.)?wedding_events FOR EACH ROW EXECUTE FUNCTION (?:public\.)?record_event_coordination_scope\(\)$/)
  const functions = schema.functions.filter(row => row.proname === procedure)
  assert.equal(functions.length, 1)
  assert.equal(functions[0].arguments, '')
  assert.match(functions[0].definition, /\bRETURNS trigger\b/)
  assert.deepEqual({
    ...schema,
    relations: schema.relations.filter(row => row.relname !== table && row.relname !== index),
    columns: schema.columns.filter(row => row.table_name !== table),
    columnMetadata: schema.columnMetadata.filter(row => row.relname !== table && row.relname !== index),
    constraints: schema.constraints.filter(row => row.table_name !== table),
    indexes: schema.indexes.filter(row => row.tablename !== table),
    triggers: schema.triggers.filter(row => row.tgname !== trigger),
    functions: schema.functions.filter(row => row.proname !== procedure),
    types: schema.types.filter(row => row.typname !== table && row.typname !== '_' + table),
  }, before.schema, 'No schema definitions outside the new scope objects change')
  assert.deepEqual(await scope(true), legacy, 'The original confirmation key still resolves after install')
  await migrate('up', EVENT_COORDINATION_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', EVENT_COORDINATION_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before, 'An empty scope can roll back with existing arrival observations intact')
  await migrate('up', EVENT_COORDINATION_LATEST)
  const reinstalled = await snapshot()
  assert.deepEqual(reinstalled.schema, installed.schema)
  assert.deepEqual(priorRows(reinstalled.data), priorRows(before.data))
  assert.deepEqual(reinstalled.data[table], [])
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= EVENT_COORDINATION_LATEST).map(row => row.name))

  // The historical backfill can leave modified_at null. Exercise the installed
  // trigger with that input in a temporary row without disabling event guards.
  await write('begin')
  try {
    const eventSource = 'pg_temp.legacy_dayx_event_input'
    await write(`create temporary table legacy_dayx_event_input (
      id uuid, wedding_id uuid, is_main boolean, name text, date date, time_zone text, location text, modified_at timestamptz
    ) on commit drop`)
    await write(`insert into pg_temp.legacy_dayx_event_input
      select id,wedding_id,is_main,name,date,time_zone,location,null from wedding_events where id=$1`, [legacy.id])
    const beforeNullEdit = await scope(false, eventSource)
    await write(`create trigger legacy_dayx_event_editorial after update on pg_temp.legacy_dayx_event_input
      for each row execute function public.record_event_coordination_scope()`)
    await write(`update pg_temp.legacy_dayx_event_input
      set name='Synthetic legacy editorial edit',modified_at=clock_timestamp()`)
    assert.deepEqual(await rows(table), [{ event_id: legacy.id, scope_at: null }])
    assert.deepEqual(await scope(true, eventSource), beforeNullEdit, 'A recorded null retains the backfilled observation key')
  } finally {
    await db.query('rollback')
  }
  assert.deepEqual(await rows(table), [])

  await write("update wedding_events set name='Synthetic coordination editorial edit' where id=$1", [legacy.id])
  assert.deepEqual(await scope(true), legacy, 'The first editorial change retains the original confirmation key')
  await write("update wedding_events set name='Synthetic coordination second edit' where id=$1", [legacy.id])
  assert.deepEqual(await scope(true), legacy, 'A later editorial change retains the same confirmation key')
  const location = 'Synthetic moved coordination venue'
  assert.notEqual(location, legacy.location)
  await write('update weddings set venue=$2 where id=$1', [wedding, location])
  const moved = await scope(true)
  assert.equal(moved.location, location)
  assert.notEqual(moved.key, legacy.key)
  await write('update weddings set venue=$2 where id=$1', [wedding, legacy.location])
  const returned = await scope(true)
  assert.equal(returned.location, legacy.location)
  assert.notEqual(returned.key, legacy.key)
  assert.notEqual(returned.key, moved.key, 'Returning to the original venue still starts a new coordination scope')
  const populated = await snapshot()
  assert.deepEqual(populated.data.dayx_vendor_status, before.data.dayx_vendor_status, 'Previously recorded observations remain in history')
  await migrate('up', EVENT_COORDINATION_LATEST)
  assert.deepEqual(await snapshot(), populated)
  await expectAtomicRefusal('event_coordination_scope_preserving_down', EVENT_COORDINATION_MIGRATION, true)
}

async function runEventArrivalPendingCycle(weddingId) {
  const table = 'wedding_event_arrival_pending'
  const before = await snapshot()
  await migrate('up', EVENT_ARRIVAL_PENDING_LATEST)
  const installed = await snapshot()
  const { pgmigrations, [table]: pending, ...priorRows } = installed.data
  const { pgmigrations: beforeJournal, ...beforeRows } = before.data
  assert.deepEqual(pending, [], 'No earlier move qualifies for recovery in these fixtures')
  assert.deepEqual(priorRows, beforeRows, 'Install preserves all prior rows and signed move snapshots')
  assert.deepEqual(pgmigrations.filter(row => row.name !== EVENT_ARRIVAL_PENDING_MIGRATION), beforeJournal)
  assert.deepEqual(installed.schema.columns.filter(row => row.table_name === 'wedding_events'),
    before.schema.columns.filter(row => row.table_name === 'wedding_events'), 'Signed whole-row event shape stays stable')
  assert.deepEqual(installed.schema.constraints.filter(row => row.table_name === table)
    .map(row => [row.contype, row.definition]), [
    ['f', 'FOREIGN KEY (event_id) REFERENCES wedding_events(id) ON DELETE CASCADE'],
    ['p', 'PRIMARY KEY (event_id)'],
  ])
  await migrate('up', EVENT_ARRIVAL_PENDING_LATEST)
  assert.deepEqual(await snapshot(), installed, 'Repeated up leaves rows, schema and journal untouched')

  await migrate('down', EVENT_ARRIVAL_PENDING_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before, 'Empty down restores the exact schema165 and historical data')
  await migrate('up', EVENT_ARRIVAL_PENDING_LATEST)

  const eventId = randomUUID()
  const oldDirections = { entrance: 'Synthetic north door', parking: 'Synthetic lot A', accessibleRoute: null }
  const newDirections = { ...oldDirections, entrance: 'Synthetic east door', parking: 'Synthetic lot B' }
  const pendingForEvent = () => db.query('select event_id from wedding_event_arrival_pending where event_id=$1', [eventId])
  await write(`insert into wedding_events(id,wedding_id,name,kind,date,time_zone,location,arrival)
    values($1,$2,'Synthetic arrival instructions','other','2027-06-16','Europe/Moscow','Synthetic venue A',$3::jsonb)`,
    [eventId, weddingId, JSON.stringify(oldDirections)])
  assert.equal((await pendingForEvent()).rowCount, 0)
  await write("update wedding_events set location='Synthetic venue B' where id=$1", [eventId])
  assert.deepEqual((await pendingForEvent()).rows, [{ event_id: eventId }])
  assert.deepEqual((await db.query('select arrival from wedding_events where id=$1', [eventId])).rows, [{ arrival: oldDirections }])
  await write("update wedding_events set name='Synthetic renamed event' where id=$1", [eventId])
  assert.equal((await pendingForEvent()).rowCount, 1, 'An unrelated edit cannot confirm old directions')
  await expectAtomicRefusal('refusing rollback with unconfirmed arrival directions', EVENT_ARRIVAL_PENDING_MIGRATION, true)
  await write('update wedding_events set arrival=$2::jsonb where id=$1', [eventId, JSON.stringify(newDirections)])
  assert.equal((await pendingForEvent()).rowCount, 0, 'New directions clear the pending marker')
  await write("update wedding_events set location='Synthetic venue C' where id=$1", [eventId])
  assert.equal((await pendingForEvent()).rowCount, 1)
  await write('update wedding_events set arrival=null where id=$1', [eventId])
  assert.equal((await pendingForEvent()).rowCount, 0, 'Removing directions clears the pending marker')
}

async function runVendorPackageComparisonRateCycle(vendorId) {
  await write("insert into vendor_packages(id,vendor_id,name,price,items) values($1,$2,'Synthetic legacy package',15000,'[]'::jsonb)", [
    randomUUID(), vendorId,
  ])
  const previousColumns = await columns('vendor_packages')
  const before = await snapshot()

  await migrate('up', VENDOR_PACKAGE_COMPARISON_RATE_LATEST)
  const installed = await snapshot()
  const addedColumn = installed.schema.columns.find(row => row.table_name === 'vendor_packages' && row.column_name === 'comparison_rate')
  assert(addedColumn, 'Comparison rate column must exist')
  assert.deepEqual([addedColumn.data_type, addedColumn.is_nullable, addedColumn.column_default], ['jsonb', 'YES', null])
  assert(installed.data.vendor_packages.every(row => row.comparison_rate === null), 'Legacy packages must not acquire an inferred comparison rate')
  assert.deepEqual({
    ...installed.data,
    vendor_packages: await rows('vendor_packages', previousColumns),
    pgmigrations: installed.data.pgmigrations.filter(row => row.name !== VENDOR_PACKAGE_COMPARISON_RATE_MIGRATION),
  }, before.data)
  await assertJournal(manifest.map(row => row.name))

  await migrate('up', VENDOR_PACKAGE_COMPARISON_RATE_LATEST)
  assert.deepEqual(await snapshot(), installed, 'Repeated up must preserve the complete snapshot')
  await migrate('down', VENDOR_PACKAGE_COMPARISON_RATE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before, 'Reverting the unused column must preserve the legacy package and schema')
  await migrate('up', VENDOR_PACKAGE_COMPARISON_RATE_LATEST)
  assert.deepEqual(await rows('vendor_packages', previousColumns), before.data.vendor_packages)
  await assertJournal(manifest.map(row => row.name))
}

async function runExternalChatRetryCycle({ wedding, vendor }) {
  const chat = randomUUID()
  await write("insert into chats(id,wedding_id,kind,vendor_id) values($1,$2,'vendor',$3)", [chat, wedding, vendor])
  await write("insert into messages(id,chat_id,text) values($1,$3,'Synthetic legacy message'),($2,$3,'Synthetic legacy message')",
    [randomUUID(), randomUUID(), chat])
  const previousColumns = await columns('messages')
  const before = await snapshot()
  await migrate('up', EXTERNAL_CHAT_RETRY_LATEST)
  const installed = await snapshot()
  assert.deepEqual({ ...installed.data, messages: await rows('messages', previousColumns),
    pgmigrations: installed.data.pgmigrations.filter(row => row.name !== EXTERNAL_CHAT_RETRY_MIGRATION) }, before.data)
  assert(installed.data.messages.every(row => row.external_send_digest === null), 'Inherited messages must have no retry digest')
  await assertJournal(manifest.filter(row => Number(row.name.slice(0, 13)) <= EXTERNAL_CHAT_RETRY_LATEST).map(row => row.name))
  await migrate('up', EXTERNAL_CHAT_RETRY_LATEST)
  assert.deepEqual(await snapshot(), installed)

  const keyedMessage = "insert into messages(id,chat_id,text,external_send_digest) values($1,$2,'Synthetic keyed message',$3)"
  const digest = 'a'.repeat(64)
  await write(keyedMessage, [randomUUID(), chat, digest])
  await assert.rejects(() => write(keyedMessage, [randomUUID(), chat, digest]),
    { code: '23505', constraint: 'messages_external_send_digest_idx' })
  const retainedMessages = await rows('messages', previousColumns)
  await migrate('down', EXTERNAL_CHAT_RETRY_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), { ...before, data: { ...before.data, messages: retainedMessages } },
    'Rollback must preserve legacy and newly sent messages')
  await migrate('up', EXTERNAL_CHAT_RETRY_LATEST)
  assert.deepEqual(await rows('messages', previousColumns), retainedMessages)
}

async function runServicePlanPriceCycle(checkPublishedGuard) {
  const before = await snapshot()
  await migrate('up', SERVICE_PLAN_LATEST)
  const installed = await snapshot()
  assert.equal(installed.data.pgmigrations.filter(row => row.name === SERVICE_PLAN_MIGRATION).length, 1)
  for (const [table, rows] of Object.entries(before.data)) {
    const after = table === 'pgmigrations'
      ? installed.data.pgmigrations.filter(row => row.name !== SERVICE_PLAN_MIGRATION)
      : installed.data[table]
    assert.deepEqual(after, rows, 'Service plans changed prior data in ' + table)
  }
  assert.deepEqual(installed.data.service_plans.map(row => row.code).sort(), ['vendor_month', 'wedding'])
  assert.deepEqual(installed.data.service_plan_prices, [])
  assert.deepEqual(installed.data.service_plan_orders, [])
  await migrate('up', SERVICE_PLAN_LATEST)
  assert.deepEqual(await snapshot(), installed)
  await migrate('down', SERVICE_PLAN_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before)
  await migrate('up', SERVICE_PLAN_LATEST)
  if (checkPublishedGuard) {
    await db.query(`insert into service_plan_prices (plan_code, revision, amount, effective_at, published_at)
      values ('wedding', 1, 29900, statement_timestamp(), statement_timestamp())`)
    const published = await snapshot()
    await migrate('down', SERVICE_PLAN_MIGRATION, 'service_plan_prices_preserve', true)
    assert.deepEqual(await snapshot(), published)
  }
}
const SOURCE_ERASURE_LATEST = 1763840000000
const DAY_SCOPE_LATEST = 1763850000000
const UNDATED_SCOPE_LATEST = 1763860000000
const ATOMIC_SCOPE_LATEST = 1763870000000
const EVENT_MOVE_LATEST = 1763900000000
const UNDATED_ADDITIONAL_LATEST = 1763910000000
const CALENDAR_BOUNDS_LATEST = 1763920000000
const ADOPTION_LATEST = 1763930000000
const OSS_PRODUCT_LATEST = 1764810000000
const AUDIT_LATEST = 1764820000000
const backend = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Local disposable runs: the original isolated clone and, after the 030 merge, the main checkout.
const localCheckout = ['C:/Тили-тили/ecosystem-local-20260930/Тили-тили/backend', 'C:/Тили-тили/Тили-тили_код_и_документация/Тили-тили/backend', 'C:/Тили-тили/tili-orchestrate-publish-20261003/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-legacy-20261016/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-day-foundation-20261018/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-undated-terminal-20261019/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-atomic-day-20261021/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-additional-20261021/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-continuation-20261024/Тили-тили/backend', 'C:/Тили-тили/wp04-calendar-consents-20261025/Тили-тили/backend', 'C:/Тили-тили/wp04-t009-open-20261031/Тили-тили/backend', 'C:/Users/Bayra/Yuldash/test-results/oss-product-merge-20261104/tili/Тили-тили/backend']
  .concat(['C:/Тили-тили/wp04-t009-adoption-20261031/Тили-тили/backend', 'C:/Тили-тили/wp04-pr81-83-audit-fixes-20261104/Тили-тили/backend', 'C:/Тили-тили/wp04-full-audit22-fixes-20261104/Тили-тили/backend'])
  .concat(['C:/Тили-тили/wt/wp11-manual-20261120/Тили-тили/backend'])
  .includes(backend.replaceAll('\\', '/'))
const repositoryCi = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === 'bairasbai/tili-tili'
  && process.env.GITHUB_WORKSPACE && backend === resolve(process.env.GITHUB_WORKSPACE, 'Тили-тили/backend')
assert(localCheckout || repositoryCi, 'Only the isolated checkout or this repository CI checkout is allowed')
assert.equal(resolve(process.cwd()), backend, 'Run from the isolated backend')
const migrationsDir = resolve(backend, 'migrations')
const cli = resolve(backend, 'node_modules/node-pg-migrate/bin/node-pg-migrate.js')
const expectedOwn = [
  '1763000000000_notification_deliveries', '1763100000000_wedding_attention',
  '1763200000000_notification_push_disposition', '1763250000000_notification_timezone',
  '1763260000000_attention_selection_invalidation', '1763300000000_order_structure',
  '1763310000000_order_erase_deferred',
  '1763320000000_notification_comment_rollback',
  '1763400000000_order_terms', '1763410000000_terms_receipt_digest',
  '1763450000000_vendor_staff', '1763500000000_vendor_resources',
  '1763510000000_staff_duty_event_scope',
  '1763550000000_staff_invitation_identity',
  '1763600000000_order_resource_plan', '1763610000000_resource_plan_head_integrity',
  '1763650000000_resource_commitments', '1763660000000_commitment_proof_guard',
  '1763670000000_commitment_trigger_records', '1763680000000_commitment_history_cascade',
  '1763690000000_allocation_release_proof',
  '1763700000000_event_rsvp_deadlines',
  '1763800000000_legacy_calendar_sources',
  '1763810000000_legacy_calendar_day_recovery',
  '1763820000000_planb_system_template_keys',
  '1763825000000_offer_comparison_terms',
  '1763830000000_payment_amendment_history',
  '1763835000000_payment_amendment_currency_names',
  '1763840000000_resource_source_erasure',
  '1763850000000_deal_day_scope_foundation',
  '1763860000000_deal_day_scope_undated_terminal',
  '1763870000000_deal_day_scope_atomic',
  '1763880000000_offer_event_context',
  '1763890000000_event_move_agreements',
  '1763900000000_event_move_snapshot_operators',
  '1763910000000_additional_event_undated',
  '1763920000000_legacy_calendar_bounds',
  '1763930000000_legacy_calendar_adoption',
  '1764800000000_invitation_designs', '1764810000000_tilly_task_actions',
  '1764820000000_calendar_adoption_audit_fixes',
  '1764830000000_managed_portfolio_media',
  '1764840000000_managed_guest_album',
  '1764850000000_managed_contract_attachment',
  '1764860000000_planb_notification_batches',
  '1764870000000_planb_scenarios',
  '1764880000000_planb_guest_address',
  '1764890000000_dayx_coordination',
  '1764900000000_planb_urgent_event',
  '1764910000000_order_deliveries',
  '1764920000000_order_delivery_files',
  '1764930000000_guest_thanks',
  '1764940000000_support_cases',
  '1764950000000_complaint_public_reason',
  '1764960000000_complaint_appeals',
  HOME_TIP_DECISIONS_MIGRATION,
  TASK_APPLICABILITY_MIGRATION,
  CHECKLIST_STAGES_MIGRATION,
  FINAL_MENU_MIGRATION,
  COUPLE_DECISIONS_MIGRATION,
  TASK_DELEGATIONS_MIGRATION,
  OFFER_PRICING_MIGRATION,
  OFFER_FORMULA_MIGRATION,
  FAMILY_CONTRIBUTION_MIGRATION,
  BUDGET_DEAL_LINK_MIGRATION,
  WEDDING_PURCHASES_MIGRATION,
  RENTAL_DEPOSITS_MIGRATION,
  ITEM_SETS_MIGRATION,
  SHUTTLE_TRIPS_MIGRATION,
  SHUTTLE_CHANGES_MIGRATION,
  ARRIVAL_BOARDING_MIGRATION,
  PERSON_LODGING_MIGRATION,
  WEDDING_STAFF_MIGRATION,
  SUPPORT_WEDDING_MIGRATION,
  CONTRACT_AGREEMENT_MIGRATION,
  VENDOR_FREE_DATE_MIGRATION,
  EXTERNAL_CALENDAR_MIGRATION,
  WEDDING_DATE_TASK_MIGRATION,
  SERVICE_PLAN_MIGRATION,
  SERVICE_PLAN_MANUAL_MIGRATION,
  GUEST_NOTES_MIGRATION,
  CALENDAR_FEED_MIGRATION,
  MICROSITE_MIGRATION,
  ARTIST_PROFILE_MIGRATION,
  RECEIVED_GIFT_MIGRATION,
  FAMILY_SIDE_MIGRATION,
  TELEGRAM_GUEST_MIGRATION,
  ACCOUNT_RECOVERY_MIGRATION,
  ACCOUNT_RECOVERY_QUEUE_MIGRATION,
  GUEST_ARRIVALS_MIGRATION,
  PRE_PARTY_MIGRATION,
  HALL_PLANS_MIGRATION,
  HALL_PLACEMENT_MIGRATION,
  RENTAL_RETURN_DETAILS_MIGRATION,
  EVENT_MENU_MIGRATION,
  VENUE_MENU_MIGRATION,
  VENDOR_PROFILE_REVISION_MIGRATION,
  EVENT_COORDINATION_MIGRATION,
  EXTERNAL_CHAT_RETRY_MIGRATION,
  COMPLAINT_REASON_DETAIL_MIGRATION,
  VENDOR_VERIFICATION_DECLARATIONS_MIGRATION,
  VENDOR_SAFE_DEAL_MIGRATION,
  VENDOR_VERIFICATION_UPLOAD_MIGRATION,
  ALBUM_PHOTO_MODERATION_MIGRATION,
  OFFER_RESOURCE_AGREEMENT_MIGRATION,
  RESOURCE_VENDOR_REPLACEMENT_MIGRATION,
  CHAT_MESSAGE_REVISIONS_MIGRATION,
  RESCHEDULE_DATE_PREVIEW_MIGRATION,
  EVENT_ARRIVAL_PENDING_MIGRATION,
  VENDOR_PACKAGE_COMPARISON_RATE_MIGRATION,
]
function validateUrl(raw) {
  assert(raw, 'Both explicit database URLs are required')
  const url = new URL(raw)
  assert(['postgres:', 'postgresql:'].includes(url.protocol), 'PostgreSQL URL required')
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Only loopback is allowed')
  assert.equal(url.port, selectedPort, 'URL must target the explicitly selected local test cluster port')
  assert.equal(url.username, 'codex_test', 'Only the local test principal is allowed')
  assert.equal(url.password, '', 'No password-bearing connection is permitted')
  assert(DATABASES.includes(decodeURIComponent(url.pathname.slice(1))), 'An explicitly approved exact disposable database name is required')
  assert.equal(url.search, '', 'Connection overrides are forbidden')
  assert.equal(url.hash, '', 'URL fragments are forbidden')
  return url.href
}
const databaseUrl = validateUrl(process.env.DATABASE_URL)
assert.equal(validateUrl(process.env.TEST_DATABASE_URL), databaseUrl, 'Do not mix application and test databases')
const DATABASE = decodeURIComponent(new URL(databaseUrl).pathname.slice(1))
const APPROVED_NATIVE_CLI_SHA = "bc29ecfd409c134285649dd094450b46e2c67de26bf837233571947346bd9739"
const APPROVED_MIGRATION_INPUTS = [
  {
    "name": "1757000000000_bootstrap.cjs",
    "kind": "migration",
    "sha256": "d6b362095372f834b441f6aefcf435b0e91fd850d7b844572e93d27cfdd548d3"
  },
  {
    "name": "1757100000000_auth_and_geo.cjs",
    "kind": "migration",
    "sha256": "e2180de98a15b981b54f23a693b12401dc3d121a19aef0383e73de34ece92de8"
  },
  {
    "name": "1757200000000_weddings_and_team.cjs",
    "kind": "migration",
    "sha256": "96a4b9614d492924f01ab54274d1b8122b8b0ebeb32e4a28585b1ddeceb40cce"
  },
  {
    "name": "1757300000000_session_rotation.cjs",
    "kind": "migration",
    "sha256": "ae0914b1414a0950f3e94fc73e8db2a9e58471ff30fff9a6a618360c2c4b8fc6"
  },
  {
    "name": "1757400000000_catalog.cjs",
    "kind": "migration",
    "sha256": "387f8cf323d258cfbe5218343fefad35c276a16346b90b185c85885d9fae9934"
  },
  {
    "name": "1757500000000_deals_and_money.cjs",
    "kind": "migration",
    "sha256": "8cc3778777260469739363383da6809168aa65d697cf8b8bc2d853e4a8985060"
  },
  {
    "name": "1757600000000_guests_and_day.cjs",
    "kind": "migration",
    "sha256": "fd9e62b88ab7383b71b78212ed15a0897548be782a34704c6ccf3ff06fe2a932"
  },
  {
    "name": "1757700000000_seat_counters.cjs",
    "kind": "migration",
    "sha256": "f71f597d1b3ff43efec4c9ea72e03135eec25fbf912c0f5255a91652716221e8"
  },
  {
    "name": "1757800000000_gifts_and_funds.cjs",
    "kind": "migration",
    "sha256": "05b209ff58308885f43e857a47f122019db816605dc0c46791b1f5abe8828304"
  },
  {
    "name": "1757900000000_chats_and_notifications.cjs",
    "kind": "migration",
    "sha256": "55fc1a5f9fa6789ea4595101104c1c3f4b0b05b7543ffda97ba185fb1a55f468"
  },
  {
    "name": "1758000000000_dayx_and_reminders.cjs",
    "kind": "migration",
    "sha256": "5e576f1840752410e971307a5b511c836ca43124ccb4ae06028f3469f940c45e"
  },
  {
    "name": "1758100000000_notification_matrix.cjs",
    "kind": "migration",
    "sha256": "6239f51aea46f0d694f0a27609c48ed5356b760318815552d9becac5844d73a3"
  },
  {
    "name": "1758200000000_leads_reviews_moderation.cjs",
    "kind": "migration",
    "sha256": "3dd6073ad47493f3d52958c3bae7ac38409d75e9804f687bd1d841b15194284d"
  },
  {
    "name": "1758300000000_city_timezones.cjs",
    "kind": "migration",
    "sha256": "1bea0d869dc96e2cc0f0a6652737d7d2781367d2235aa83992e268c40c0cbab3"
  },
  {
    "name": "1758400000000_external_vendor_chat.cjs",
    "kind": "migration",
    "sha256": "31d64fae976c5d7af4a356d6bdcdaa179405883fe8908725d2f7c9043fa4f268"
  },
  {
    "name": "1758500000000_planb_checklist.cjs",
    "kind": "migration",
    "sha256": "4825446eb736d07e53d87c260661aef40bde2798556b18fcd767fef0e2742efb"
  },
  {
    "name": "1758600000000_deal_price_and_inspiration.cjs",
    "kind": "migration",
    "sha256": "f48a96646513ca0fd88c839ae46dc417838e22c3457ac7672c92d9faa61d1777"
  },
  {
    "name": "1758700000000_vendor_updates.cjs",
    "kind": "migration",
    "sha256": "9363b34419d6e9ae3337f0ea707a0311ceb24c0b6444e1b70e5f195cf94dadcd"
  },
  {
    "name": "1758800000000_crew_chat.cjs",
    "kind": "migration",
    "sha256": "5c63bc5f61a3ea62762cd95a70b0f61369e8d4441e8f25c6ca7e6d21bed8f911"
  },
  {
    "name": "1758900000000_vendor_phone.cjs",
    "kind": "migration",
    "sha256": "8d6ccd25a34b8bfb9e778ff682a19cfe1079985eebdb7c8b9cd0dcdb05f5b4d2"
  },
  {
    "name": "1759000000000_dress_code.cjs",
    "kind": "migration",
    "sha256": "bcddaf7b574deb03887cd590911b006e196eb178fc9c826a7900622d3db43e85"
  },
  {
    "name": "1759100000000_guest_reminders.cjs",
    "kind": "migration",
    "sha256": "e6444e6230b0bbbee420f29914040c2492b53bd446ecc25821f49901d9b480b8"
  },
  {
    "name": "1759200000000_chat_by_deal.cjs",
    "kind": "migration",
    "sha256": "499669c09b2089444ca2f5417cd029fc94ce84dbc4c11fb8707ed411146ffb25"
  },
  {
    "name": "1759300000000_bus_seats_by_persons.cjs",
    "kind": "migration",
    "sha256": "19a8893e2886a557db61b157eeccf13889e3666afc7c433a07099572d9245f04"
  },
  {
    "name": "1759400000000_review_by_guest.cjs",
    "kind": "migration",
    "sha256": "8d554c72105300159f088cf702939719dd68168eb54007bc090a2f37eee347d1"
  },
  {
    "name": "1759500000000_deal_package.cjs",
    "kind": "migration",
    "sha256": "2cdf552b04a53304e61dc5693bf7fad80510be142f52282dca544d4303653da1"
  },
  {
    "name": "1759600000000_complaint_resolution_by_target.cjs",
    "kind": "migration",
    "sha256": "2bdda764cefbd19be658c17cdfbb7154dae076c1157ba165a6e459838397258a"
  },
  {
    "name": "1759700000000_verification_constraints.cjs",
    "kind": "migration",
    "sha256": "9380ac3492ceb9c5ba40c47165b9292eedc29084679acfd4ecb5281150517519"
  },
  {
    "name": "1759800000000_couple_reviews_count.cjs",
    "kind": "migration",
    "sha256": "b00ac38a6fa16835555a840627ab43ce0b78f021b7ccacdc1e33bfa600a6fcd3"
  },
  {
    "name": "1759900000000_bus_route_deal.cjs",
    "kind": "migration",
    "sha256": "f27668461cff9f4bf51569f32d488dec4f85bcb76ef278769bfbf5b149771e1e"
  },
  {
    "name": "1760000000000_timeline_for_guests.cjs",
    "kind": "migration",
    "sha256": "5c74d79c884a41b3510ab0864c84cda3f564981818f675eca43e7b94ef66e7e5"
  },
  {
    "name": "1760100000000_message_guest.cjs",
    "kind": "migration",
    "sha256": "d2ab85b6ef2978a56cccb1c32048ac1b8b7f0c5a545006423e999f44e55854a6"
  },
  {
    "name": "1760200000000_tilly_usage.cjs",
    "kind": "migration",
    "sha256": "1de008c3a030077c8d9902dafaff3c2bb167d060a2d63a9c9821f7a1ee5c9c03"
  },
  {
    "name": "1760300000000_notes.cjs",
    "kind": "migration",
    "sha256": "6778c2565db922ef58545c6b7ec99eef6e94f03da946c061293dd89fc15dcb2d"
  },
  {
    "name": "1760400000000_vendor_update_transport.cjs",
    "kind": "migration",
    "sha256": "62931d82f6ec046046bfa63eb23edae63b562b0915f50ff08c88eb9e45f0f94b"
  },
  {
    "name": "1760500000000_review_keeps_after_purge.cjs",
    "kind": "migration",
    "sha256": "9ac987439c599995267c24d1c026e94aa05587129bbc15ade893f172d3217a24"
  },
  {
    "name": "1760600000000_validate_checks.cjs",
    "kind": "migration",
    "sha256": "a0e9ab95a1e9ae5a3cd5da2534f417d95f12574923bde1b1a94d013ffa5e0b84"
  },
  {
    "name": "1760700000000_consent_adult_media_rights_job_marks.cjs",
    "kind": "migration",
    "sha256": "80ab7294d7728e230a99426816ec4012f3c8a429b71a7402e0d8bd6fadeced39"
  },
  {
    "name": "1760800000000_category_descriptions.cjs",
    "kind": "migration",
    "sha256": "926e1721ca12b60ad9542aac043fd31ce944bff78304592ee54fc0e6fa45f95d"
  },
  {
    "name": "1760900000000_currency_rub_everywhere.cjs",
    "kind": "migration",
    "sha256": "8be67b230769b06aff50026ffc3fb98f6919ba6100396a9403ab47d35b9ad1e6"
  },
  {
    "name": "1761000000000_task_ownership_and_deadlines.cjs",
    "kind": "migration",
    "sha256": "ef38659ff00bbd95c9ab49a7761182e0bb7a8b2d4c87c980a2c938340067e9ac"
  },
  {
    "name": "1761100000000_task_assignment_lifecycle.cjs",
    "kind": "migration",
    "sha256": "37cf6e2a925bcba97114caa487fc79449e43ef52dc2c0134ecf6d040ee83af9c"
  },
  {
    "name": "1761200000000_task_reminders.cjs",
    "kind": "migration",
    "sha256": "5a1aa6bb06feb84fffd8e01b5260ca4c97114382d6978a2791264103c331d6b3"
  },
  {
    "name": "1761300000000_quiz_answers_matter.cjs",
    "kind": "migration",
    "sha256": "0810283c5d40b631c35cdab322c9d645a42463e594eef904e1f46577c8fe19a5"
  },
  {
    "name": "1761310000000_payment_schedule.cjs",
    "kind": "migration",
    "sha256": "c319da3cfe7966be8d05462d1db0335065b84bb02fe79c925869a4c2fddf69ba"
  },
  {
    "name": "1761400000000_budget_controls_receipts.cjs",
    "kind": "migration",
    "sha256": "9c653f18d17105837518ea8d298853c57d46a21a2a00f77111ad6f9bd03535ec"
  },
  {
    "name": "1761500000000_shortlist_offers.cjs",
    "kind": "migration",
    "sha256": "85bb17dc5595d5c37758410918cab52522f089f927fe5bd18d1f0dcfa059b69e"
  },
  {
    "name": "1761600000000_family_guest_parties.cjs",
    "kind": "migration",
    "sha256": "15623e70ca31b8410325ed54b7ed508b1879d4f55dc57940fd8d1d5a18f9a44a"
  },
  {
    "name": "1761700000000_payment_methods_privacy.cjs",
    "kind": "migration",
    "sha256": "b5d8ad1a9a31a8178ab8f30d065ee2840cb283d7f19f75cbf191e9baf4e4f01a"
  },
  {
    "name": "1761800000000_timeline_versions.cjs",
    "kind": "migration",
    "sha256": "5554d155305e088941aebe34e3fe172212f6da1e6e5accc53ce59312186d0220"
  },
  {
    "name": "1761900000000_timeline_planning.cjs",
    "kind": "migration",
    "sha256": "646cd0d40665647bccb75b2f726e12a9e80e7f41ed18fc4ef1f91dda0edf3d7a"
  },
  {
    "name": "1762000000000_timeline_origins.cjs",
    "kind": "migration",
    "sha256": "ba120611656494d2732a9f46a7a43f82a31a360116b9ba12d4c199a013c91db9"
  },
  {
    "name": "1762100000000_wedding_events.cjs",
    "kind": "migration",
    "sha256": "392f41e35d9fd537f9396d4461b3bc953df35a2670a664a781fa910af064faa8"
  },
  {
    "name": "1762200000000_vendor_program_ack.cjs",
    "kind": "migration",
    "sha256": "0b36143cf313aa1f412947e2e665a992f1d73415be9a52c33a34d5f4d795d37a"
  },
  {
    "name": "1762300000000_external_program_ack.cjs",
    "kind": "migration",
    "sha256": "0f9a6883d1c1e34e0e23a7866f7ea87a01359a0fbbde4b8df9788fcca0658ff3"
  },
  {
    "name": "1762400000000_external_program_current.cjs",
    "kind": "migration",
    "sha256": "a9b4ecbbdca03e39586fb9b9275f7ae5e7d5b9c97f20a0aac80dd7ade947466e"
  },
  {
    "name": "1762500000000_event_invitations.cjs",
    "kind": "migration",
    "sha256": "f6e9fab9065422ed7fa7f10a3b41eca4eaf90a909f3dec9dd702337ea039f2af"
  },
  {
    "name": "1763000000000_notification_deliveries.cjs",
    "kind": "migration",
    "sha256": "ac7a57db91ef7b7b8f29d1179950f6d72fdf0257fef918d06cfbd972adf701b6"
  },
  {
    "name": "1763100000000_wedding_attention.cjs",
    "kind": "migration",
    "sha256": "52119119196ff2a97725f26c9f7cf51369daaadbc5105b0edfdc60c85c18747b"
  },
  {
    "name": "1763200000000_notification_push_disposition.cjs",
    "kind": "migration",
    "sha256": "fee541ea078f9e6a7ba5f3c3da9727524986053e664e0cffb4fd396b3902be7f"
  },
  {
    "name": "1763250000000_notification_timezone.cjs",
    "kind": "migration",
    "sha256": "d96f176fef3ed773cf14995c48293008ad6313508b8f1345aa369eccd250cd0e"
  },
  {
    "name": "1763260000000_attention_selection_invalidation.cjs",
    "kind": "migration",
    "sha256": "48391f15bf9aafb0b11d389cd266fee0f90f83c8f322c5e07ab1489e4fec8deb"
  },
  {
    "name": "1763300000000_order_structure.cjs",
    "kind": "migration",
    "sha256": "ccda9c7705d7c89aaaba2a00eaa19dc56109cb7f75363e17ddc842091d1b6aa3"
  },
  {
    "name": "1763310000000_order_erase_deferred.cjs",
    "kind": "migration",
    "sha256": "8d6d130d3c844ad8c8f7e57bb898b5bbd223ba894299bc5c84c13db243ff9571"
  },
  {
    "name": "1763320000000_notification_comment_rollback.cjs",
    "kind": "migration",
    "sha256": "c99639fe27c511321102ee3c2230960e123580dd680d14974296bd2128168ec0"
  },
  {
    "name": "1763400000000_order_terms.cjs",
    "kind": "migration",
    "sha256": "de9257c1fe1f8d1c652568b0274ebfda981fe045dd946457b0da4dcf2140aad2"
  },
  {
    "name": "1763410000000_terms_receipt_digest.cjs",
    "kind": "migration",
    "sha256": "d04e060f9c605c33d8dec873e12066c33b11009de4b150adc84753506ea7841f"
  },
  {
    "name": "1763450000000_vendor_staff.cjs",
    "kind": "migration",
    "sha256": "a94adc973a8c6b1c281ddb78732ff8b6e4e3da002e6199b0033fd23e47316bb5"
  },
  {
    "name": "1763500000000_vendor_resources.cjs",
    "kind": "migration",
    "sha256": "8ddc2fcfec2a76ff8f5ca0de2a5e8d962b2ed4c23516d0b69e9230947e28c14d"
  },
  {
    "name": "1763510000000_staff_duty_event_scope.cjs",
    "kind": "migration",
    "sha256": "a8e1d7474673544e42fa44c01bf9cd6c4549770794b4a5f26747e67d684d7c74"
  },
  {
    "name": "1763550000000_staff_invitation_identity.cjs",
    "kind": "migration",
    "sha256": "02c6b5fc8360e88c1dad66d32b02e3843e3353ed1f5323c1344442d228f8110a"
  },
  {
    "name": "1763600000000_order_resource_plan.cjs",
    "kind": "migration",
    "sha256": "b7316709240d27d2191ebc3c61e783f53da2afbb27523617748655c3f3ae6670"
  },
  {
    "name": "1763610000000_resource_plan_head_integrity.cjs",
    "kind": "migration",
    "sha256": "4fc19da1172fa6ecbc92b6ad5dea109dec5b3d397388d81ad72ed8ed320eddf2"
  },
  {
    "name": "1763650000000_resource_commitments.cjs",
    "kind": "migration",
    "sha256": "d8ac93b539c1037504749f3f56ad75ae832a46a757fadc3e3ca7497845ef8409"
  },
  {
    "name": "1763660000000_commitment_proof_guard.cjs",
    "kind": "migration",
    "sha256": "34dbf7821d3937a09cbce9b59e019abb27cc89361b6c16d0eb37187a103fb494"
  },
  {
    "name": "1763670000000_commitment_trigger_records.cjs",
    "kind": "migration",
    "sha256": "a95b7fe076d4444e7c07e6001b126dc209ecd1e355debf471bf9ff5fcdceb1e7"
  },
  {
    "name": "1763680000000_commitment_history_cascade.cjs",
    "kind": "migration",
    "sha256": "92bf0f71d930ca8f7bb9000bf95cc65c0adac47443ea7b1f59e042da95d2c29f"
  },
  {
    "name": "1763690000000_allocation_release_proof.cjs",
    "kind": "migration",
    "sha256": "4874875a032b7a3cf6bfed950f7d2af09e57a40cde1eeadddc5db20f265c9899"
  },
  {
    "name": "1763700000000_event_rsvp_deadlines.cjs",
    "kind": "migration",
    "sha256": "547f6faa6f1e229a73cac488423d1cb005946378bdab1501f4fd4c26160f3b65"
  },
  {
    "name": "1763800000000_legacy_calendar_sources.cjs",
    "kind": "migration",
    "sha256": "e05f80b9fa0719506e7011b81619c9b79b93d66621559a99eae2b6879624ea0c"
  },
  {
    "name": "1763810000000_legacy_calendar_day_recovery.cjs",
    "kind": "migration",
    "sha256": "26afcd80459df1e115bb1e32a719a34a2d81694a892def889f9e4f7ece633e44"
  },
  {
    "name": "1763820000000_planb_system_template_keys.cjs",
    "kind": "migration",
    "sha256": "f7813c7cdc89672156e5414139ce5560a2ad4227b985d786b9505b2fcda3b8eb"
  },
  {
    "name": "1763825000000_offer_comparison_terms.cjs",
    "kind": "migration",
    "sha256": "f682b9156c28792a70f4539bbcf1799e39fed0be71d7cfa741bab53d2a9275ba"
  },
  {
    "name": "1763830000000_payment_amendment_history.cjs",
    "kind": "migration",
    "sha256": "ccae6362830da438d3a724e4f51dc18601b453cac1d381747f26d70b0eea5696"
  },
  {
    "name": "1763835000000_payment_amendment_currency_names.cjs",
    "kind": "migration",
    "sha256": "c879ba7da3a2667014640ef792aee059e7001d2499b3b9fdc5cd25a5aa447e38"
  },
  {
    "name": "1763840000000_resource_source_erasure.cjs",
    "kind": "migration",
    "sha256": "7ad0e2bcb420ba2350b587282e62ee6e95dd1ca4f59b59bdc20077b5573490d4"
  },
  {
    "name": "1763850000000_deal_day_scope_foundation.cjs",
    "kind": "migration",
    "sha256": "8bab0d541d4f545ec87a63b36b35eaf6bc8c3d5c6f8b7d6d84b3e20ace5069bb"
  },
  {
    "name": "1763860000000_deal_day_scope_undated_terminal.cjs",
    "kind": "migration",
    "sha256": "91633bbdc3bc20e15573a0bc7304115c386cb9baacce7f907f4137164a54bbcc"
  },
  {
    "name": "1763870000000_deal_day_scope_atomic.cjs",
    "kind": "migration",
    "sha256": "fc8e1ae6e6d62debffe622d36e17defbb4c50120db44c161ab6228264c6644df"
  },
  {
    "name": "1763880000000_offer_event_context.cjs",
    "kind": "migration",
    "sha256": "24b8b831f370e74567b409ab6943236776807ab40d37b46a21faa2abc72af036"
  },
  {
    "name": "1763890000000_event_move_agreements.cjs",
    "kind": "migration",
    "sha256": "c3a1019f88a798b4df8802d9c5212eef01f6f54194a98ba615dce0c9ac613afa"
  },
  {
    "name": "1763900000000_event_move_snapshot_operators.cjs",
    "kind": "migration",
    "sha256": "ec1635c3e1638b18b9330b889c2e456c4009c6e4928e7d9307f95c7c746476cb"
  },
  {
    "name": "1763910000000_additional_event_undated.cjs",
    "kind": "migration",
    "sha256": "4ff66e47b92954a8dca6d430925143727b99fc3fd54376feb24a4b96e6cc59d4"
  },
  {
    "name": "1763920000000_legacy_calendar_bounds.cjs",
    "kind": "migration",
    "sha256": "29a7f1a69e69fe36013707db036418159b8d69973bd626017bb5a6926cbc9a6c"
  },
  {
    "name": "1763930000000_legacy_calendar_adoption.cjs",
    "kind": "migration",
    "sha256": "c957ecb47e8bcbd711fccd9fa9698e161efe01d7a9982245ee5676555ac89099"
  },
  {
    "name": "1764800000000_invitation_designs.cjs",
    "kind": "migration",
    "sha256": "751f70916da4e31284cd6d456d4ddf1bc2d0743c95613054f13cc78829e5327b"
  },
  {
    "name": "1764810000000_tilly_task_actions.cjs",
    "kind": "migration",
    "sha256": "25e3ad028d498e1c3c76c256a44b4fffae05f51421fc66875146f66fe6161383"
  },
  {
    "name": "1764820000000_calendar_adoption_audit_fixes.cjs",
    "kind": "migration",
    "sha256": "22f15d21c3fc04ab15fb4c1d55a6f8f16bcc4cad1a93b6c5e3fc7d8c174c8f45"
  },
  {"name":"1764830000000_managed_portfolio_media.cjs","kind":"migration","sha256":"2fcdaa78a7350e8a2c01649b6f500c1fc8a727a3616e440b62bed9c2522f059c"},
  {"name":"1764840000000_managed_guest_album.cjs","kind":"migration","sha256":"7c6bc9569effa42992d23f3ef680d5fdfab17f56dae9b954a26b9dc8f8e89700"},
  {"name":"1764850000000_managed_contract_attachment.cjs","kind":"migration","sha256":"870f039c20cfb231536be7f6a51c2afb431f419a58317144956e7646474ee2c3"},
  {"name":"1764860000000_planb_notification_batches.cjs","kind":"migration","sha256":"a741850b56df5a289675c5f1b57544cf253747f426c96faae1abcea3024366aa"},
  {"name":"1764870000000_planb_scenarios.cjs","kind":"migration","sha256":"a5298a9bbcce0c7f7b366145c05ad5e1adaf88c15183cdc29569b4eb803db61a"},
  {"name":"1764880000000_planb_guest_address.cjs","kind":"migration","sha256":"56fa4123ce019c65fd6c13c347ce319fc0b066d490451532045ff268fea4f4cc"},
  {"name":"1764890000000_dayx_coordination.cjs","kind":"migration","sha256":"6491a36ff2d04a8d5fe86013df49c002146cc1cb3a92386a9696e6e97673fe27"},
  {"name":"1764900000000_planb_urgent_event.cjs","kind":"migration","sha256":"6a2527f1e817eccb6578d1d02252436c654c66a164d27d425e757255edf9477a"},
  {"name":"1764910000000_order_deliveries.cjs","kind":"migration","sha256":"e6780126e53d415e34d4e5c35e6158354e3b1e1e8d8e720ffd95d2bb78265e47"},
  {"name":"1764920000000_order_delivery_files.cjs","kind":"migration","sha256":"b5704764cfb03e151c452082554dbdeafee16cc43689d01e36184ab2aad50997"},
  {"name":"1764930000000_guest_thanks.cjs","kind":"migration","sha256":"4b19af0d9f54f669aacb4c848c4c8602631eb358ad15af8aee6b69d5bc97a9fd"},
  {"name":"1764940000000_support_cases.cjs","kind":"migration","sha256":"213e633952717f0f2039b0fed98adfc5dd7c4a984e1749d4741bc33f786e6be3"},
  {"name":"1764950000000_complaint_public_reason.cjs","kind":"migration","sha256":"21af35487161f8d8c879ed601671203d520bd7c11b66269bf9e54e9f659b453f"},
  {"name":"1764960000000_complaint_appeals.cjs","kind":"migration","sha256":"21fcf9b7024e003926411f8818a42d94f167076de5042f6977444c0c8c0b1e63"},
  {"name":"1764970000000_home_tip_decisions.cjs","kind":"migration","sha256":"3c4e454a94afc1e6f378db99d9788a367fa15a29ef8986f8ad1e02d6b503ef70"},
  {"name":"1764980000000_task_applicability.cjs","kind":"migration","sha256":"3ae1bbc8a1671070cc7f24538c25bc67d23eedacd12c37c7f83a628509c181ad"},
  {"name":"1764990000000_checklist_plan_stages.cjs","kind":"migration","sha256":"85ec470f1b13a493f955856f38677c552f1693b5fd7e11b9489aac668ccdd346"},
  {"name":"1765000000000_checklist_final_menu.cjs","kind":"migration","sha256":"754439af02b4f9a6a0d45f74dc0fe5663ca930f28af0b671266df7a7a03154bd"},
  {"name":"1765010000000_couple_decisions.cjs","kind":"migration","sha256":"8c47c82216ed8309b07e18e98fccc1ce1ef8d9c6169c4878dede9efca41608bc"},
  {"name":"1765020000000_wedding_task_delegations.cjs","kind":"migration","sha256":"8c0553faa4197e65f028d7fe6f6cd193443d2380c9b8598215cc17539d48132d"},
  {"name":"1765030000000_offer_price_breakdowns.cjs","kind":"migration","sha256":"1183f6515cb3d8196a74d2b558641016d9d6a80d7c39c4d80bc5e122c77ab783"},
  {"name":"1765040000000_offer_price_formula.cjs","kind":"migration","sha256":"6120f961d755812781f4c18f45299c58e01f64ca0e4d6faea57847188fadca51"},
  {"name":"1765050000000_budget_family_contributions.cjs","kind":"migration","sha256":"2a69bf230d9cb3bec148f18f6ab41208a4ae49b8e45896e97a6046923fd5edea"},
  {"name":"1765060000000_budget_deal_links.cjs","kind":"migration","sha256":"495ae992b7b6b5a5b9e4ecb598e7864fc711a047bd7fda0c15c844866c34fbf5"},
  {"name":"1765070000000_wedding_purchases.cjs","kind":"migration","sha256":"fd20d550f8e597ab6dd0315b6628e480d34070bcc033ffaad86b82afe37b5b15"},
  {"name":"1765080000000_wedding_rental_deposits.cjs","kind":"migration","sha256":"b6e51acc7cce069d0c48975ccb951fe3c5931c2aac20d7bf92715edc1ac9d804"},
  {"name":"1765090000000_wedding_item_sets.cjs","kind":"migration","sha256":"303b3dcf14c9f2df11edab575e74b7d8702eee8a51ea6113d082f6140f5db832"},
  {"name":"1765100000000_shuttle_trips.cjs","kind":"migration","sha256":"8256e88ae9056f6c961c1ecb33beed209a83effe6838be179abdea29512e63f8"},
  {"name":"1765110000000_shuttle_changes.cjs","kind":"migration","sha256":"51b3489482a2153f90a3dec91e056d0cbd89a284a8e837ff68445fae86a3fc5e"},
  {"name":"1765120000000_arrival_boarding.cjs","kind":"migration","sha256":"8f360149f3f0a4c9479f0b6628052d5b1c42d10536c3d2af3e893e8383a646ea"},
  {"name":"1765130000000_person_lodging.cjs","kind":"migration","sha256":"c553f1e9e37c65fcf0e8de0798201ad0179a8242a6a7f398301906b58a7bdc2f"},
  {"name":"1765140000000_wedding_staff_delegations.cjs","kind":"migration","sha256":"bfa5bd3327077122a42d1b06f6e90d7bb6dabc6095c72ab2b10f8e8dbb6b76ca"},
  {"name":"1765150000000_support_case_weddings.cjs","kind":"migration","sha256":"d563fcf1e7b8713c162f28ee7aa265f2d266b133b8446b68ccb87bf4259d0e0d"},
  {"name":"1765160000000_contract_agreements.cjs","kind":"migration","sha256":"a6be794b6bed98777cbae9679dfb3dc5321ccfc5e434cefa87542f853d63b5e3"},
  {"name":"1765170000000_vendor_free_date_confirmations.cjs","kind":"migration","sha256":"278dead5854b00f2e21814a3cb1a5a3db49585fab7b607063740a81c398f2368"},
  {"name":"1765180000000_vendor_external_calendar.cjs","kind":"migration","sha256":"e403ef6c3619ec842bf9f7a3c707ab43fedcfd98962548c148819d9022984bf1"},
  {"name":"1765190000000_complete_wedding_date_task.cjs","kind":"migration","sha256":"c9b99ddc88307b31b7b98f9d9a1d55f96f3fc93adfe3e28c723723d0fdaccdbc"},
  {"name":"1765600000000_service_plan_prices.cjs","kind":"migration","sha256":"4954f6b3e034effc86a0501bef982796042172688123cae0a406c2b5a097abbb"},
  {"name":"1765610000000_service_plan_manual_orders.cjs","kind":"migration","sha256":"870f222dcb889edfb16d929bba425b551dfab011a5676acfc30ec3762155f1ff"},
  {"name":"1765620000000_guest_accommodation_notes.cjs","kind":"migration","sha256":"a8da1d24ceca8369a1cf0ab0a8fae3212abbf414fbcdd64048000d4ce3e37375"},
  {"name":"1765630000000_vendor_calendar_feeds.cjs","kind":"migration","sha256":"c480a3a21a5af3aa798396d41abfbec538c6e46f62c421efd39eeb2dfee448c4"},
  {"name":"1765640000000_wedding_microsites.cjs","kind":"migration","sha256":"cfa89bdfc64d16dc885fcb051137b7f18d1baeb68c12f864031909c03b4578ca"},
  {"name":"1765650000000_vendor_artist_profile.cjs","kind":"migration","sha256":"28327468756bc3f35673ac7a72edc31f4bcd87baee7550d511c045a389a8cf6c"},
  {"name":"1765660000000_received_wedding_gifts.cjs","kind":"migration","sha256":"78c466e38d2f02035159b82c339847fe8ee4e6c5b77a7b9924f7b72b9e22cc68"},
  {"name":"1765670000000_budget_family_contribution_sides.cjs","kind":"migration","sha256":"6027be9662740f8c2fec1f21987ec7019c7ad59bb710d5c6af5eb514cc88ccee"},
  {"name":"1765680000000_telegram_guest_notices.cjs","kind":"migration","sha256":"e5ad82e29d604e00bc8f80dda402f180a84b8bdb44d2e33508cfe537bf207b80"},
  {"name":"1765690000000_account_recovery.cjs","kind":"migration","sha256":"2e583a1c06eaef25fe171dafc7f09fcc103bf5d5d0e003f9aa0de8106be1660f"},
  {"name":"1765720000000_account_recovery_request_queue.cjs","kind":"migration","sha256":"804f6e7cec51de67bd15c5f6654e515cc187a734e72a84c59c01045a6ebedac8"},
  {"name":"1765730000000_guest_arrivals.cjs","kind":"migration","sha256":"693ee4ff3e39669c79c10729ad2f51509920a77698fc8287787905cfb3545ff7"},
  {"name":"1765740000000_wedding_pre_party_plans.cjs","kind":"migration","sha256":"cdbe85878863514aaf095ee52069b1e302ba75cf8341c7b3f3ae8cc4f16e7cb5"},
  {"name":"1765750000000_vendor_hall_plans.cjs","kind":"migration","sha256":"8507225c7f8be092c45734088f5e047513c63fb887cee3d02513abc383c03e19"},
  {"name":"1765760000000_seating_hall_placement.cjs","kind":"migration","sha256":"4e9fce6d10dccbaf8138bdea2fafbe908f40a926bc3021dd4bcf84af07e493aa"},
  {"name":"1765770000000_wedding_rental_return_details.cjs","kind":"migration","sha256":"0c5f284ce1e6e79061c2c91ac5aa337ba1f950c3dcdf75aa450d6549e09eb62f"},
  {"name":"1765780000000_event_banquet_menus.cjs","kind":"migration","sha256":"3fc290fbaab43982a52efea47aa3faea66f89e3cf9c5bf3f19f95708658307c9"},
  {"name":"1765790000000_venue_banquet_menu_agreements.cjs","kind":"migration","sha256":"5a1245c2d095bc8d88899952890ca3231cd8b21c1bd3be5e0a35e73952c603aa"},
  {"name":"1765800000000_vendor_profile_revision.cjs","kind":"migration","sha256":"3785a59d7ef730d75842d7f5b363248096699a3df1d3e7a3a5f19d258d5106ef"},
  {"name":"1765810000000_event_coordination_scope.cjs","kind":"migration","sha256":"5447fcbce43ba579078a225266d0e59e1ce6e2a9b08c218e054dfa735dfd8d19"},
  {"name":"1765820000000_external_vendor_message_retries.cjs","kind":"migration","sha256":"e28c0a1b8fcecebadb990d7d42502e3aa0a146af762b38fe845f73357e10bfe4"},
  {"name":"1765830000000_complaint_reason_detail.cjs","kind":"migration","sha256":"d47ed582d42dc8ce44366072866fc39213376c9783a3cc273bb71d2624109796"},
  {"name":"1765840000000_vendor_verification_declarations.cjs","kind":"migration","sha256":"5b6c3cee40701da58c34e8d307b0fb964770d922b88fcc4cbfa40c3e0208316b"},
  {"name":"1765850000000_vendor_safe_deal.cjs","kind":"migration","sha256":"f754d7383717887bf265c66e55bcb1510e6069b69db390bf879e6b19b9c987dc"},
  {"name":"1765860000000_vendor_verification_private_upload.cjs","kind":"migration","sha256":"9d765b1a0cc67a94cc37b10956009e24efee0967ce457920e0d43f720e9df601"},
  {"name":"1765870000000_album_photo_moderation_receipt.cjs","kind":"migration","sha256":"d5f7804feb53806c4b56e2f5b78b28bf494e3ab7d28229163098e0e2fd42d104"},
  {"name":"1765880000000_offer_resource_agreement.cjs","kind":"migration","sha256":"948193820b63865f644d225f431fc6a5eaa2ac8fb5e4c15b1e483b99149a2322"},
  {"name":"1765890000000_resource_vendor_replacement.cjs","kind":"migration","sha256":"52d0336cecf39eb710a23f3a5f7909bacc3b7c9fc6f956c168c234a7371de2e5"},
  {"name":"1765900000000_chat_message_revisions.cjs","kind":"migration","sha256":"d7105b0d5a559f26425c688e616e4d3d720d9e4a0dea9c545af088cf8bb93dd3"},
  {"name":"1765910000000_wedding_reschedule_date_preview.cjs","kind":"migration","sha256":"5af3328a22779f2d822438b9b05761e4978a4f203e99e037845896e9d8776a87"},
  {"name":"1765920000000_event_arrival_pending.cjs","kind":"migration","sha256":"db390ab93985f53f9b7fc0ee6ae9a4e2de3fdb7389c2686c0b79a3a1e665719b"},
  {"name":"1765930000000_vendor_package_comparison_rate.cjs","kind":"migration","sha256":"63466c90a6a1d1dd98bab15223d9e074e76404caca7d9cc588a01b511095ffa1"},
  {
    "name": "data/categories.json",
    "kind": "data",
    "sha256": "9ff447728ce1a2c00b681e73407f216c5d4258bc297d8261ec6f81af776e9212"
  },
  {
    "name": "data/cities.json",
    "kind": "data",
    "sha256": "3646863df60bcfb89eb119e5855af02506c2bfe4ebfc7c5238fa895f43f7f332"
  }
]
function assertMigrationInventory(entries, approved) {
  assert.deepEqual(entries, approved, 'Migration directory must have the exact reviewed 167 regular CJS files and data/ with exactly two pinned regular JSON inputs')
  assert.equal(entries.filter(row => row.kind === 'migration').length, 167)
  assert.equal(entries.filter(row => row.kind === 'data').length, 2)
  const files = entries.filter(row => row.kind === 'migration')
  assert.equal(files.at(-3).name, `${RESCHEDULE_DATE_PREVIEW_MIGRATION}.cjs`)
  assert.equal(files.at(-2).name, `${EVENT_ARRIVAL_PENDING_MIGRATION}.cjs`)
  assert.equal(files.at(-1).name, `${VENDOR_PACKAGE_COMPARISON_RATE_MIGRATION}.cjs`)
  assert(files.every(row => /^\d{13}_.+\.cjs$/.test(row.name) && Number(row.name.slice(0, 13)) <= VENDOR_PACKAGE_COMPARISON_RATE_LATEST))
}
function migrationManifest() {
  assert(lstatSync(migrationsDir).isDirectory() && !lstatSync(migrationsDir).isSymbolicLink())
  const entries = []
  for (const name of readdirSync(migrationsDir).sort()) {
    const location = resolve(migrationsDir, name), stat = lstatSync(location)
    assert(!stat.isSymbolicLink(), 'Symlink/reparse migration input is forbidden')
    if (name === 'data') {
      assert(stat.isDirectory(), 'The sole reviewed migration data directory must be a directory')
      for (const dataName of readdirSync(location).sort()) {
        const dataFile = resolve(location, dataName), dataStat = lstatSync(dataFile)
        assert(dataStat.isFile() && !dataStat.isSymbolicLink(), 'Nested directories, symlinks or executable migration data are forbidden')
        entries.push({ name: `data/${dataName}`, kind: 'data', sha256: createHash('sha256').update(readFileSync(dataFile)).digest('hex') })
      }
    } else {
      assert(stat.isFile(), 'Unknown directories or non-regular migration files are forbidden')
      entries.push({ name, kind: 'migration', sha256: createHash('sha256').update(readFileSync(location)).digest('hex') })
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  assertMigrationInventory(entries, APPROVED_MIGRATION_INPUTS)
  const files = entries.filter(row => row.kind === 'migration')
  const own = files.filter(row => Number(row.name.slice(0, 13)) >= FIRST).map(row => row.name.slice(0, -4))
  assert.deepEqual(own, expectedOwn, 'Unknown or missing migration in the approved range')
  return files.map(row => ({ name: row.name.slice(0, -4), digest: row.sha256 }))
}
const manifest = migrationManifest()
// Source-only qualification is read-only: no database client, capsule or rehearsal is started.
if (process.argv.length > 2) {
  assert.deepEqual(process.argv.slice(2), ['--source-admission-only'], 'Unknown drill arguments are forbidden')
  await withHistoricalMoveCancelRuntime(undefined, { sourceAdmissionOnly: true })
  console.log('HISTORICAL_MOVE_CANCEL_SOURCE_ADMISSION_ONLY_OK')
  process.exit(0)
}
const db = new pg.Client({ connectionString: databaseUrl, statement_timeout: 20_000, connectionTimeoutMillis: 5000 })
await db.connect()
let drillIdentity
const ownedPids = new Set()
function assertNativeDrillIdentity(identity, previous, expectedName, port, sessions, allowedPids) {
  assert.equal(identity.name, expectedName); assert.equal(identity.principal, 'codex_test'); assert.equal(identity.owner, 'codex_test')
  assert(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(identity.address)); assert.equal(identity.port, Number(port))
  assert.equal(identity.encoding, 'UTF8'); assert(/^16\./.test(identity.version))
  assert(/^[1-9]\d*$/.test(identity.oid)); assert(Number.isSafeInteger(identity.pid) && identity.pid > 0)
  if (previous) assert.deepEqual(identity, previous, 'The live native target identity cannot change during the drill')
  assert.equal(sessions.filter(row => !allowedPids.has(row.pid)).length, 0, 'Unexpected database session; refuse without terminating it')
}
async function nativeIdentity(client) {
  return (await client.query(`select current_database() name,current_user principal,host(inet_server_addr()) address,inet_server_port() port,pg_backend_pid() pid,
    d.oid::text oid,pg_get_userbyid(d.datdba) owner,current_setting('server_encoding') encoding,current_setting('server_version') version
    from pg_database d where d.datname=current_database()`)).rows[0]
}
async function registerOwnedConnection(client) {
  const identity = await nativeIdentity(client)
  assertNativeDrillIdentity(identity, undefined, DATABASE, selectedPort, [], new Set())
  assert(drillIdentity); assert.equal(identity.oid, drillIdentity.oid)
  assert(!ownedPids.has(identity.pid)); ownedPids.add(identity.pid)
  return identity.pid
}
function assertReadOnlyDrillInputs() {
  assert.equal(process.env.TILI_DISPOSABLE_PG_PORT ?? '55432', selectedPort, 'Selected disposable port changed during the drill')
  assert.equal(validateUrl(process.env.DATABASE_URL), databaseUrl)
  assert.equal(validateUrl(process.env.TEST_DATABASE_URL), databaseUrl)
  assert(!process.env.NODE_OPTIONS && !process.env.PGOPTIONS, 'Child-loader or PostgreSQL session overrides are forbidden')
  assert.deepEqual(migrationManifest(), manifest, 'Migration source changed during the drill')
  assert.equal(JSON.parse(readFileSync(resolve(backend, 'node_modules/node-pg-migrate/package.json'), 'utf8')).version, '7.9.1')
  assert.equal(createHash('sha256').update(readFileSync(cli)).digest('hex'), APPROVED_NATIVE_CLI_SHA)
}
// Pure admission decision over one genuine read sample. No PID, backend type,
// application label or state can make an unowned session acceptable.
function sessionQuiescenceDecision(identity, previous, expectedName, port, sessions, allowedPids, elapsedMs) {
  assert.equal(identity.name, expectedName); assert.equal(identity.principal, 'codex_test'); assert.equal(identity.owner, 'codex_test')
  assert(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(identity.address)); assert.equal(identity.port, Number(port))
  assert.equal(identity.encoding, 'UTF8'); assert(/^16\./.test(identity.version))
  assert(/^[1-9]\d*$/.test(identity.oid)); assert(Number.isSafeInteger(identity.pid) && identity.pid > 0)
  if (previous) assert.deepEqual(identity, previous, 'The live native target identity cannot change during quiescence')
  assert(Array.isArray(sessions)); assert(allowedPids instanceof Set)
  assert([...allowedPids].every(pid => Number.isSafeInteger(pid) && pid > 0))
  assert(sessions.every(row => row && Number.isSafeInteger(row.pid) && row.pid > 0 && row.pid !== identity.pid))
  assert.equal(new Set(sessions.map(row => row.pid)).size, sessions.length)
  assert(Number.isFinite(elapsedMs) && elapsedMs >= 0)
  const unowned = sessions.filter(row => !allowedPids.has(row.pid))
  return { unowned, ready: unowned.length === 0 && elapsedMs < 3000, expired: elapsedMs >= 3000 }
}
async function safety() {
  const started = performance.now(), limitMs = 3000
  let stopped = false, timer, firstIdentity = drillIdentity, lastObservation, hadUnowned = false
  const deadline = new Promise((resolveDeadline, rejectDeadline) => {
    timer = setTimeout(() => {
      stopped = true
      const error = new Error('Read-only session quiescence reached its fixed 3000ms deadline')
      error.code = 'DRILL_SESSION_QUIESCENCE_DEADLINE'
      console.error('DRILL_SESSION_QUIESCENCE_DEADLINE ' + JSON.stringify({ at: new Date().toISOString(), elapsedMs: performance.now() - started, limitMs, lastObservation: lastObservation ?? null }))
      rejectDeadline(error)
    }, limitMs)
  })
  // The losing read-only branch is always observed by Promise.race; no query
  // error becomes a zero-session result and no late branch may start a write.
  const withinDeadline = () => {
    assert(!stopped && performance.now() - started < limitMs, 'Read-only session quiescence deadline expired; refuse before mutation')
  }
  const observe = async () => {
    for (let sample = 1; ; sample++) {
      withinDeadline(); assertReadOnlyDrillInputs(); withinDeadline()
      const identity = await nativeIdentity(db)
      withinDeadline()
      // Metadata snapshot invalidation only, never shared-statistics reset.
      await db.query('select pg_catalog.pg_stat_clear_snapshot()')
      withinDeadline()
      const sessions = (await db.query(`select pid,backend_type,usename,application_name,state,backend_start,xact_start,query_start,state_change,
        wait_event_type,wait_event,host(client_addr) client_address,client_port
        from pg_catalog.pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() order by pid`)).rows
      const elapsedMs = performance.now() - started
      lastObservation = { at: new Date().toISOString(), sample, elapsedMs, identity, sessions, allowedPids: [...ownedPids].sort((a, b) => a - b) }
      const decision = sessionQuiescenceDecision(identity, firstIdentity, DATABASE, selectedPort, sessions, ownedPids, elapsedMs)
      firstIdentity ??= identity
      if (decision.unowned.length) hadUnowned = true
      if (hadUnowned) console.error('DRILL_SESSION_QUIESCENCE_SAMPLE ' + JSON.stringify({ ...lastObservation, unowned: decision.unowned, ready: decision.ready, expired: decision.expired }))
      withinDeadline()
      assert(!decision.expired, 'Read-only session quiescence deadline expired; refuse before mutation')
      if (decision.ready) {
        // The unchanged strict assertion receives all actual rows, not a
        // fabricated empty list or a backend-type-filtered subset.
        assertNativeDrillIdentity(identity, drillIdentity, DATABASE, selectedPort, sessions, ownedPids)
        assertReadOnlyDrillInputs(); withinDeadline()
        drillIdentity ??= identity
        return
      }
      await new Promise(resolvePoll => setTimeout(resolvePoll, Math.min(100, Math.max(1, limitMs - (performance.now() - started)))))
      withinDeadline()
    }
  }
  try { await Promise.race([observe(), deadline]) }
  catch (error) {
    console.error('DRILL_SESSION_QUIESCENCE_FAILED ' + JSON.stringify({ at: new Date().toISOString(), elapsedMs: performance.now() - started, limitMs, error: { name: error.name, message: error.message, code: error.code ?? null }, lastObservation: lastObservation ?? null }))
    throw error
  } finally { stopped = true; clearTimeout(timer) }
}
async function write(sql, values = []) {
  await safety()
  return db.query(sql, values)
}
async function migrate(direction, target, failureMessage, exactFile = false) {
  await safety()
  // --timestamp down includes the target: >=176300 rolls back all approved own files.
  // -t would select a migration-table NAME, not a timestamp or target.
  // The installed CLI also accepts an exact migration NAME as its positional
  // argument (runner options.file). This tests each populated down independently
  // without a newer guard masking it, changing the journal, or bypassing order checks.
  if (exactFile) assert(direction === 'down' && expectedOwn.includes(target), 'Exact-file down must name an approved migration')
  const result = spawnSync(process.execPath, [cli, direction, String(target), ...(exactFile ? [] : ['--timestamp']), '-m', migrationsDir,
    '--schema', 'public', '--migrations-table', 'pgmigrations', '--single-transaction', '--verbose', 'false'],
  { cwd: backend, env: { ...process.env, TILI_DISPOSABLE_PG_PORT: selectedPort, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl }, encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  if (exactFile) {
    assert.deepEqual([...output.matchAll(/^> - (.+)$/gm)].map(match => match[1].trim()), [target],
      'Actual native runner must announce only the exact requested down file; a later guard cannot mask this witness')
  }
  if (failureMessage) {
    assert.notEqual(result.status, 0, 'A destructive rollback unexpectedly succeeded')
    assert(!result.error, 'A subprocess error is not evidence of a migration guard')
    assert(output.includes(failureMessage), `Rollback failed for another reason:\n${output}`)
    console.log(`Expected guarded rollback${exactFile ? ` of exact file ${target}` : ''}: ${failureMessage}`)
  } else {
    assert.equal(result.status, 0, `Actual migration command failed:\n${output}`)
    console.log(`Actual migration ${direction} ${target} complete`)
  }
  return { status: result.status, output }
}
const quote = value => `"${value.replaceAll('"', '""')}"`
async function columns(table) {
  return (await db.query(`select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position`, [table])).rows.map(row => row.column_name)
}
async function rows(table, columnNames) {
  const select = columnNames ? columnNames.map(quote).join(',') : '*'
  return (await db.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as value from (select ${select} from public.${quote(table)}) t`)).rows[0].value
}
async function journalNames() { return (await db.query('select name from pgmigrations order by id')).rows.map(row => row.name) }
async function assertJournal(names) { assert.deepEqual(await journalNames(), names) }
async function snapshot() {
  return snapshotPublic({ db, safety, rows })
}
const legacyTables = ['users', 'sessions', 'weddings', 'wedding_members', 'vendors', 'slots', 'deals', 'payments', 'budget_items', 'vendor_busy_dates',
  'wedding_events', 'timeline_events', 'timeline_assignments', 'guest_parties', 'guests', 'vendor_program_acknowledgments', 'external_invites',
  'external_program_acknowledgments', 'notifications', 'notification_prefs', 'push_subscriptions']
async function legacySnapshot(layout) {
  const result = {}
  for (const table of legacyTables) result[table] = await rows(table, layout[table])
  return result
}
async function assertNoBusinessData() {
  for (const table of legacyTables) assert.equal((await db.query(`select count(*)::int as count from public.${quote(table)}`)).rows[0].count, 0, `Empty rollback requires no ${table} rows`)
  for (const table of ['notification_push_deliveries', 'deal_orders', 'order_assignments', 'order_parts', 'event_guest_participation', 'deal_terms_versions', 'deal_terms_receipts',
    'vendor_staff_members', 'vendor_staff_duties', 'vendor_resources', 'vendor_availability_policy', 'resource_capacity_windows', 'deal_resource_plan_versions',
    'resource_conflict_keys', 'deal_resource_commitments', 'deal_resource_commitment_versions', 'resource_allocations', 'deal_resource_commitment_members',
    'event_rsvp_requests', 'legacy_calendar_sources', 'legacy_calendar_versions', 'legacy_calendar_version_holders', 'legacy_calendar_heads', 'offers', 'offer_requests', 'slot_shortlist', 'vendor_packages']) {
    assert.equal((await db.query(`select count(*)::int as count from public.${quote(table)}`)).rows[0].count, 0)
  }
}

async function fixture(withHistory, phonePrefix = '+1555000000') {
  const f = Object.fromEntries(['owner', 'vendorOwner', 'coordinator', 'session', 'wedding', 'vendor', 'slot', 'externalSlot', 'deal', 'externalDeal', 'secondEvent', 'timeline', 'guestYes', 'guestNo', 'guestUnknown',
    'deposit', 'balance', 'refund', 'budget', 'pushedNotification', 'plannedNotification', 'subscription', 'inviteIdentity'].map(key => [key, randomUUID()]))
  await write('begin')
  try {
    for (const [index, id] of [f.owner, f.vendorOwner, f.coordinator].entries()) {
      await write("insert into users(id,phone,name,tz) values($1,$2,$3,'Europe/Moscow')", [id, `${phonePrefix}${index}`, `Synthetic migration participant ${index}`])
    }
    await write('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [f.session, f.vendorOwner, createHash('sha256').update(randomUUID()).digest('hex')])
    await write("insert into weddings(id,owner_id,title,date,tz,invite_code,budget_total) values($1,$2,'Synthetic migration wedding','2027-06-14','Europe/Moscow',$3,99000000)", [f.wedding, f.owner, randomUUID()])
    await write("insert into wedding_members(wedding_id,user_id,role) values($1,$2,'couple'),($1,$3,'coordinator')", [f.wedding, f.owner, f.coordinator])
    await write("insert into notification_prefs(user_id) values($1)", [f.owner])
    await write("insert into vendors(id,user_id,category_id,name,published_at) values($1,$2,'photo','Synthetic migration studio',now())", [f.vendor, f.vendorOwner])
    await write("insert into slots(id,wedding_id,category_id,label) values($1,$3,'photo','Historical photographer'),($2,$3,'host','Historical external host')", [f.slot, f.externalSlot, f.wedding])
    await write(`insert into deals(id,wedding_id,slot_id,vendor_id,state,price,package_title_snapshot,package_includes_snapshot)
      values($1,$2,$3,$4,'paid_deposit',123456789,'Historical package','["Full day","Gallery"]'::jsonb)`, [f.deal, f.wedding, f.slot, f.vendor])
    await write(`insert into deals(id,wedding_id,slot_id,external_name,state,price) values($1,$2,$3,'Synthetic external host','booked',3300000)`, [f.externalDeal, f.wedding, f.externalSlot])
    await write('update slots set deal_id=$2 where id=$1', [f.slot, f.deal])
    await write('update slots set deal_id=$2 where id=$1', [f.externalSlot, f.externalDeal])
    await write("insert into vendor_busy_dates(vendor_id,date,source,deal_id) values($1,'2027-06-14','deal',$2)", [f.vendor, f.deal])
    await write("insert into wedding_events(id,wedding_id,name,kind,date,time_zone,is_main) values($1,$2,'Day two','second_day','2027-06-15','Europe/Moscow',false)", [f.secondEvent, f.wedding])
    f.mainEvent = (await db.query('select id from wedding_events where wedding_id=$1 and is_main', [f.wedding])).rows[0].id
    if (withHistory) {
      await write(`insert into payments(id,deal_id,kind,amount,status,payment_method,visibility,paid_on) values
        ($1,$4,'deposit',20000000,'recorded','bank_transfer','private','2026-09-28'),
        ($2,$4,'balance',7000000,'recorded','cash','vendor','2026-09-29'),
        ($3,$4,'refund',3000000,'recorded','bank_transfer','private','2026-09-30')`, [f.deposit, f.balance, f.refund, f.deal])
      await write("insert into budget_items(id,wedding_id,title,category_id,amount) values($1,$2,'Synthetic manual cost','decor',7654321)", [f.budget, f.wedding])
      await write(`insert into timeline_events(id,wedding_id,name,starts_at,ends_at,duration_minutes,program_event_id,fixed,travel_minutes,buffer_minutes)
        values($1,$2,'Synthetic ceremony','2027-06-14T12:00:00.123Z','2027-06-14T12:30:00.123Z',30,$3,true,10.5,5.25)`, [f.timeline, f.wedding, f.mainEvent])
      await write(`insert into timeline_assignments(wedding_id,event_id,role,kind,reference_id) values($1,$2,'responsible','deal',$3),($1,$2,'participant','deal',$4)`, [f.wedding, f.timeline, f.deal, f.externalDeal])
      for (const [guest, rsvp] of [[f.guestYes, 'yes'], [f.guestNo, 'no'], [f.guestUnknown, 'pending']]) {
        await write('insert into guests(id,wedding_id,name,rsvp,rsvp_token) values($1,$2,$3,$4,$5)', [guest, f.wedding, `Synthetic ${rsvp} guest`, rsvp, randomUUID()])
      }
      const version = (await db.query('select timeline_version::text,timeline_updated_at from weddings where id=$1', [f.wedding])).rows[0]
      const makeProgram = role => ({ weddingId: f.wedding, wedding: 'Synthetic migration wedding', sourceVersion: version.timeline_version, updatedAt: version.timeline_updated_at.toISOString(), blocks: [{
        id: f.timeline, name: 'Synthetic ceremony', location: null, startsAt: '2027-06-14T12:00:00.123Z', endsAt: '2027-06-14T12:30:00.123Z', durationMinutes: 30,
        fixed: true, travelMinutes: 10.5, bufferMinutes: 5.25, outdoor: false, roles: [role], dependsOn: [], event: { id: f.mainEvent, name: 'Основная программа', date: '2027-06-14', timeZone: 'Europe/Moscow', location: null },
      }] })
      const program = makeProgram('responsible'), externalProgram = makeProgram('participant')
      const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
      await write(`insert into vendor_program_acknowledgments(wedding_id,vendor_id,user_id,session_id,version,digest,program_snapshot,acknowledged_at)
        values($1,$2,$3,$4,$5,$6,$7::jsonb,'2026-09-30T12:00:00Z')`, [f.wedding, f.vendor, f.vendorOwner, f.session, version.timeline_version, digest(program), JSON.stringify(program)])
      await write(`insert into external_invites(token,wedding_id,slot_id,expires_at,program_identity,program_deal_id)
        values($1,$2,$3,'2026-10-30T12:00:00Z',$4,$5)`, [randomUUID(), f.wedding, f.externalSlot, f.inviteIdentity, f.externalDeal])
      await write('update deals set current_program_invite_id=$2 where id=$1', [f.externalDeal, f.inviteIdentity])
      await write(`insert into external_program_acknowledgments(wedding_id,invite_id,deal_id,version,digest,program_snapshot,acknowledged_at)
        values($1,$2,$3,$4,$5,$6::jsonb,'2026-09-30T12:01:00Z')`, [f.wedding, f.inviteIdentity, f.externalDeal, version.timeline_version, digest(externalProgram), JSON.stringify(externalProgram)])
      await write(`insert into notifications(id,user_id,kind,title,body,pushed_at,read_at) values
        ($1,$3,'deal','Synthetic legacy push','Legacy processing, no delivery claim','2026-09-30T11:00:00Z',null),
        ($2,$3,'system','Synthetic queued update','Not sent',null,null)`, [f.pushedNotification, f.plannedNotification, f.owner])
      const endpoint = phonePrefix === '+1555000000' ? 'https://push.invalid/synthetic-migration' : `https://push.invalid/synthetic-migration/${f.subscription}`
      await write("insert into push_subscriptions(id,user_id,endpoint,keys) values($1,$2,$3,'{}')", [f.subscription, f.owner, endpoint])
    }
    await write('commit')
    return f
  } catch (error) { await db.query('rollback'); throw error }
}
async function expectAtomicRefusal(message, target = FIRST, exactFile = false) {
  const before = await snapshot()
  await migrate('down', target, message, exactFile)
  assert.deepEqual(await snapshot(), before, 'Rollback refusal must preserve every table row, migration journal and schema definition')
  atomicDownCount++
}

let termsNegativeCount = 0, atomicDownCount = 0
let staffNegativeCount = 0, resourceNegativeCount = 0, invitationNegativeCount = 0, planNegativeCount = 0, commitmentNegativeCount = 0, t012NegativeCount = 0, inventoryNegativeCount = 0
async function expectTermsSqlRefusal(label, sql, values, code, message) {
  await expectSqlRefusal('terms', label, sql, values, code, message)
  termsNegativeCount++
}
async function expectSqlRefusal(scope, label, sql, values, code, message, atCommit = false, constraint) {
  const before = await snapshot()
  // Ordinary probes force deferred checks before rollback. The named event
  // mismatch additionally witnesses an actual COMMIT refusal, not a mock.
  await write('begin')
  try {
    await assert.rejects(async () => { if (typeof sql === 'function') await sql(); else await write(sql, values); await write(atCommit ? 'commit' : 'set constraints all immediate') }, error => {
    assert.equal(error.code, code, `${label}: require the actual PostgreSQL constraint/trigger failure`)
    if (constraint) assert.equal(error.constraint, constraint, `${label}: exact named refusal`)
    if (message) assert(error.message.includes(message), `${label}: unexpected database error ${error.message}`)
    return true
    }, `${label}: invalid history unexpectedly persisted`)
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), before, `${label}: refusal must leave all rows, journal and schema metadata unchanged`)
  if (scope === 'staff') staffNegativeCount++
  if (scope === 'resource') resourceNegativeCount++
  if (scope === 'invitation') invitationNegativeCount++
  if (scope === 'plan') planNegativeCount++
  if (scope === 'commitment') commitmentNegativeCount++
  if (scope === 't012') t012NegativeCount++
  if (scope === 'inventory') inventoryNegativeCount++
  console.log(`Expected ${scope} SQL refusal: ${label} (${code}${atCommit ? ', actual deferred commit' : ''})`)
}

async function staffAndResourceFixture(f, assignment) {
  // All membership/duty/resource facts here are synthetic SQL fixtures. They
  // do not prove staff consent, a booking, employment, or live availability.
  const member = f.legacyMember, invited = f.legacyInvitation, duty = randomUUID(), otherVendor = randomUUID(), otherMember = randomUUID(), otherWedding = randomUUID()
  const staffSql = `insert into vendor_staff_members(id,vendor_id,user_id,state,role,invite_token_hash,invite_expires_at,invited_by,accepted_at)
    values($1,$2,$3,$4,'worker',$5,$6,$7,$8)`
  const staffValues = (memberId, vendorId, userId, state = 'active') => [memberId, vendorId, userId, state, createHash('sha256').update(randomUUID()).digest('hex'), '2026-10-30T12:00:00Z', f.vendorOwner, state === 'active' ? '2026-10-01T01:00:00Z' : null]
  await expectSqlRefusal('staff', 'active member requires recorded acceptance time', staffSql, [...staffValues(member, f.vendor, f.coordinator).slice(0, 7), null], '23514')
  await expectSqlRefusal('staff', 'invited member cannot contain acceptance', staffSql, [...staffValues(member, f.vendor, f.coordinator, 'invited').slice(0, 7), '2026-10-01T01:00:00Z'], '23514')
  const invalidExpiry = staffValues(member, f.vendor, f.coordinator); invalidExpiry[5] = 'infinity'
  await expectSqlRefusal('staff', 'staff invitation expiration is finite', staffSql, invalidExpiry, '23514')
  assert.deepEqual((await db.query('select id,invite_target_user_id,invite_binding_known from vendor_staff_members where id=any($1::uuid[]) order by id', [[member, invited]])).rows,
    [member, invited].sort().map(id => ({ id, invite_target_user_id: null, invite_binding_known: false })), 'Pre-355 staff history must retain unknown addressing, not inferred open/targeted scope')
  await expectSqlRefusal('staff', 'one current member per vendor/account', staffSql, staffValues(randomUUID(), f.vendor, f.coordinator), '23505')
  // No duties yet: 351 and 350 down run inside the CLI transaction, then 345
  // must refuse and restore tables, extension flag, operators and journal.
  await expectAtomicRefusal('vendor staff history exists; use a preserving forward migration', 1763450000000)
  await write("insert into vendors(id,user_id,category_id,name) values($1,$2,'photo','Synthetic second company')", [otherVendor, f.owner])
  await write(staffSql, staffValues(otherMember, otherVendor, f.owner))
  await write("insert into weddings(id,owner_id,title,invite_code) values($1,$2,'Synthetic foreign event scope',$3)", [otherWedding, f.coordinator, randomUUID()])
  const foreignEvent = (await db.query('select id from wedding_events where wedding_id=$1 and is_main', [otherWedding])).rows[0].id
  const foreignAssignment = randomUUID()
  await write("insert into order_assignments(id,wedding_id,deal_id,slot_id,program_event_id,source,label) values($1,$2,$3,$4,$5,'structured','Synthetic other-deal assignment')", [foreignAssignment, f.wedding, f.externalDeal, f.externalSlot, f.mainEvent])
  const dutySql = `insert into vendor_staff_duties(id,vendor_id,member_id,wedding_id,deal_id,program_event_id,assignment_id,role,label,created_by)
    values($1,$2,$3,$4,$5,$6,$7,'performer','Synthetic scoped duty',$8)`
  const dutyValues = (patch = {}) => [patch.id ?? randomUUID(), patch.vendor ?? f.vendor, patch.member ?? member, patch.wedding ?? f.wedding,
    patch.deal ?? f.deal, patch.event ?? f.mainEvent, patch.assignment === undefined ? assignment : patch.assignment, f.vendorOwner]
  await expectSqlRefusal('staff', 'duty cannot use another company member', dutySql, dutyValues({ member: otherMember }), '23503')
  await expectSqlRefusal('staff', 'duty cannot use another company deal', dutySql, dutyValues({ vendor: otherVendor, member: otherMember }), '23503')
  await expectSqlRefusal('staff', 'duty event must belong to its wedding', dutySql, dutyValues({ event: foreignEvent, assignment: null }), '23503')
  await expectSqlRefusal('staff', 'duty assignment must belong to its deal', dutySql, dutyValues({ assignment: foreignAssignment }), '23503')
  const eventScope = (await db.query("select condeferrable,condeferred from pg_constraint where conname='staff_duty_assignment_event_scope'")).rows[0]
  assert.deepEqual(eventScope, { condeferrable: true, condeferred: true }, 'Forward fix must retain wedding cascade and reject mismatch at commit')
  await expectSqlRefusal('staff', 'same wedding/deal duty cannot use another event assignment', dutySql, dutyValues({ event: f.secondEvent }), '23503', 'staff_duty_assignment_event_scope', true)
  const ownerResource = randomUUID(), workerResource = randomUUID(), equipment = randomUUID(), capacity = randomUUID(), window = randomUUID(), adjacent = randomUUID()
  const resourceSql = `insert into vendor_resources(id,vendor_id,kind,label,person_user_id,staff_member_id,conflict_identity,capacity_unit,created_by)
    values($1,$2,$3,'Synthetic explicit resource',$4,$5,$6,$7,$8)`
  const resourceValues = (id, kind, person = null, staff = null, unit = null, vendor = f.vendor, conflict = kind === 'person' ? person : id) => [id, vendor, kind, person, staff, conflict, unit, f.vendorOwner]
  await expectSqlRefusal('resource', 'capacity requires explicit unit', resourceSql, resourceValues(capacity, 'capacity'), '23514')
  await expectSqlRefusal('resource', 'equipment cannot invent capacity unit', resourceSql, resourceValues(equipment, 'equipment', null, null, 'sets'), '23514')
  await expectSqlRefusal('resource', 'person requires actual account identity', resourceSql, resourceValues(workerResource, 'person', null, null, null, f.vendor, randomUUID()), '23514', 'person resource requires actual identity')
  await expectSqlRefusal('resource', 'person conflict key is actual account UUID', resourceSql, resourceValues(workerResource, 'person', f.coordinator, member, null, f.vendor, randomUUID()), '23514')
  await expectSqlRefusal('resource', 'person is neither owner nor scoped member', resourceSql, resourceValues(workerResource, 'person', f.coordinator), '23514')
  await expectSqlRefusal('resource', 'person member must be accepted in same company', resourceSql, resourceValues(workerResource, 'person', f.owner, otherMember), '23514')
  await expectSqlRefusal('resource', 'invitation alone cannot create person resource', resourceSql, resourceValues(workerResource, 'person', f.owner, invited), '23514')
  await write(resourceSql, resourceValues(ownerResource, 'person', f.vendorOwner))
  await write(resourceSql, resourceValues(workerResource, 'person', f.coordinator, member))
  await write(resourceSql, resourceValues(equipment, 'equipment'))
  await write(resourceSql, resourceValues(capacity, 'capacity', null, null, 'bouquets'))
  await write('insert into vendor_availability_policy(vendor_id,mode,changed_by) values($1,\'resources\',$2)', [f.vendor, f.vendorOwner])
  assert.equal((await db.query('select conflict_identity from vendor_resources where id=$1', [workerResource])).rows[0].conflict_identity, f.coordinator, 'A person key is actual account UUID, never a profile/resource/guessed capacity')
  for (const [label, column, value] of [['person conflict key', 'conflict_identity', randomUUID()], ['person account', 'person_user_id', null], ['resource vendor', 'vendor_id', null], ['staff identity', 'staff_member_id', null], ['resource kind', 'kind', 'equipment']]) {
    await expectSqlRefusal('resource', `immutable ${label}`, `update vendor_resources set ${quote(column)}=$2 where id=$1`, [workerResource, value], '23514', 'resource identity is immutable')
  }
  await expectSqlRefusal('resource', 'declared capacity unit is immutable', 'update vendor_resources set capacity_unit=$2 where id=$1', [capacity, 'people'], '23514', 'resource identity is immutable')
  const windowSql = 'insert into resource_capacity_windows(id,resource_id,starts_at,ends_at,capacity,used,created_by) values($1,$2,$3,$4,$5,$6,$7)'
  const windowValues = (patch = {}) => [patch.id ?? randomUUID(), patch.resource ?? capacity, patch.start ?? '2027-06-14T08:00:00Z', patch.end ?? '2027-06-14T12:00:00Z', patch.capacity ?? 100, patch.used ?? 0, f.vendorOwner]
  await expectSqlRefusal('resource', 'window requires capacity kind', windowSql, windowValues({ resource: equipment }), '23514', 'capacity window requires a capacity resource')
  for (const [label, patch] of [['finite start', { start: '-infinity' }], ['finite end', { end: 'infinity' }], ['nonempty interval', { end: '2027-06-14T08:00:00Z' }], ['ordered interval', { end: '2027-06-14T07:00:00Z' }], ['positive capacity', { capacity: 0 }], ['nonnegative used count', { used: -1 }], ['used does not exceed capacity', { capacity: 5, used: 6 }]]) {
    await expectSqlRefusal('resource', label, windowSql, windowValues(patch), '23514')
  }
  await write(windowSql, windowValues({ id: window }))
  await expectSqlRefusal('resource', 'same resource windows cannot overlap', windowSql, windowValues({ start: '2027-06-14T11:00:00Z', end: '2027-06-14T13:00:00Z' }), '23P01')
  await write(windowSql, windowValues({ id: adjacent, start: '2027-06-14T12:00:00Z', end: '2027-06-14T16:00:00Z' }))
  assert.equal((await db.query('select count(*)::int as count from resource_capacity_windows where resource_id=$1', [capacity])).rows[0].count, 2, 'Adjacent [start,end) windows are allowed without overlap')
  await expectSqlRefusal('resource', 'window update cannot change to equipment kind', 'update resource_capacity_windows set resource_id=$2 where id=$1', [window, equipment], '23514')
  await expectAtomicRefusal('resource history or explicit policy exists; use a preserving forward migration', 1763500000000)

  // Create the correct event-scoped positive only after the 350 refusal so
  // that the later 351 guard cannot mask the resource-specific guard.
  await write(dutySql, dutyValues({ id: duty }))
  assert.deepEqual((await db.query('select vendor_id,member_id,wedding_id,deal_id,program_event_id,assignment_id from vendor_staff_duties where id=$1', [duty])).rows[0],
    { vendor_id: f.vendor, member_id: member, wedding_id: f.wedding, deal_id: f.deal, program_event_id: f.mainEvent, assignment_id: assignment })
  await expectAtomicRefusal('scoped staff duties exist; do not weaken event binding', 1763510000000)

  // An extra disposable identity permits real FK-clearing probes without
  // deleting any inherited participant/account/program/financial history.
  const deletedAccount = randomUUID(), erasedMember = randomUUID(), historyResource = randomUUID()
  await write("insert into users(id,phone,name) values($1,'+16660000001','Synthetic identity clearing')", [deletedAccount])
  await write(staffSql, staffValues(erasedMember, otherVendor, deletedAccount))
  await write(resourceSql, resourceValues(historyResource, 'person', deletedAccount, erasedMember, null, otherVendor))
  const retainedBefore = (await db.query('select conflict_identity,kind,version::text,label,created_at from vendor_resources where id=$1', [historyResource])).rows[0]
  await write('delete from users where id=$1', [deletedAccount])
  assert.equal((await db.query('select person_user_id from vendor_resources where id=$1', [historyResource])).rows[0].person_user_id, null)
  assert.deepEqual((await db.query('select conflict_identity,kind,version::text,label,created_at from vendor_resources where id=$1', [historyResource])).rows[0], retainedBefore)
  await write('delete from vendors where id=$1', [otherVendor])
  assert.deepEqual((await db.query('select vendor_id,person_user_id,staff_member_id from vendor_resources where id=$1', [historyResource])).rows[0], { vendor_id: null, person_user_id: null, staff_member_id: null })
  assert.deepEqual((await db.query('select conflict_identity,kind,version::text,label,created_at from vendor_resources where id=$1', [historyResource])).rows[0], retainedBefore)
  await write('delete from weddings where id=$1', [otherWedding])
  console.log('Synthetic identity erasure preserved resource conflict UUID/history; no inherited accounts or companies were erased')

  const beforeErase = await snapshot()
  await write('begin')
  try {
    await write('delete from weddings where id=$1', [f.wedding])
    await write('set constraints all immediate')
    assert.equal((await db.query('select count(*)::int as count from weddings where id=$1', [f.wedding])).rows[0].count, 0)
    for (const table of ['order_assignments', 'deal_terms_versions', 'deal_terms_receipts', 'vendor_staff_duties']) {
      assert.equal((await db.query(`select count(*)::int as count from ${quote(table)} where wedding_id=$1`, [f.wedding])).rows[0].count, 0, `${table}: whole wedding erasure must cascade without manual dependency cleanup`)
    }
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), beforeErase, 'Rollback-contained wedding erasure probe must preserve the retained financial/program/terms evidence')
  console.log('Actual whole-wedding DELETE and immediate deferred checks passed without manual dependency cleanup; probe rolled back to retain inherited evidence')
}

async function seedStaffHistoryBeforeIdentity(f) {
  // Synthetic inherited SQL history only, created under the actual old schema.
  // Keeping an existing accepted timestamp is not a new human acceptance.
  f.legacyMember = randomUUID(); f.legacyInvitation = randomUUID()
  for (const [id, userId, state, accepted] of [[f.legacyMember, f.coordinator, 'active', '2026-09-29T01:00:00Z'], [f.legacyInvitation, f.owner, 'invited', null]]) {
    await write(`insert into vendor_staff_members(id,vendor_id,user_id,state,role,invite_token_hash,invite_expires_at,invited_by,accepted_at)
      values($1,$2,$3,$4,'worker',$5,'2026-10-30T12:00:00Z',$6,$7)`,
    [id, f.vendor, userId, state, createHash('sha256').update(randomUUID()).digest('hex'), f.vendorOwner, accepted])
  }
}
async function invitationIdentityFixture(f) {
  // These new open/targeted rows are pending invitations, never new accepted
  // memberships. Domain redemption/ACL is covered separately by staff tests.
  const open = randomUUID(), targeted = randomUUID(), targetUser = randomUUID()
  await write("insert into users(id,phone,name) values($1,'+16660000002','Synthetic invitation recipient')", [targetUser])
  const sql = `insert into vendor_staff_members(id,vendor_id,user_id,role,invite_token_hash,invite_expires_at,invited_by,invite_target_user_id,invite_binding_known)
    values($1,$2,$3,'worker',$4,'2026-10-30T12:00:00Z',$5,$6,$7)`
  const values = (id, userId, target, known) => [id, f.vendor, userId, createHash('sha256').update(randomUUID()).digest('hex'), f.vendorOwner, target, known]
  await expectSqlRefusal('invitation', 'unknown original addressing cannot claim a target', sql, values(randomUUID(), targetUser, targetUser, false), '23514', 'staff_invitation_binding_known')
  await write(sql, values(open, null, null, true))
  await write(sql, values(targeted, targetUser, targetUser, true))
  assert.deepEqual((await db.query('select id,user_id,invite_target_user_id,invite_binding_known,state,accepted_at,accepted_session_id,version::text from vendor_staff_members where id=any($1::uuid[]) order by id', [[open, targeted]])).rows,
    [{ id: open, user_id: null, invite_target_user_id: null, invite_binding_known: true, state: 'invited', accepted_at: null, accepted_session_id: null, version: '1' },
      { id: targeted, user_id: targetUser, invite_target_user_id: targetUser, invite_binding_known: true, state: 'invited', accepted_at: null, accepted_session_id: null, version: '1' }].sort((a, b) => a.id.localeCompare(b.id)))
  for (const [label, id, column, value] of [
    ['target recipient rewrite', targeted, 'invite_target_user_id', f.coordinator],
    ['target recipient cannot become open', targeted, 'invite_target_user_id', null],
    ['target binding cannot become unknown', targeted, 'invite_binding_known', false],
    ['open original recipient cannot be replaced', open, 'invite_target_user_id', f.coordinator],
    ['open binding cannot become unknown', open, 'invite_binding_known', false],
    ['unknown inherited binding cannot be invented', f.legacyInvitation, 'invite_binding_known', true],
  ]) {
    await expectSqlRefusal('invitation', label, `update vendor_staff_members set ${quote(column)}=$2 where id=$1`, [id, value], '23514', 'staff invitation addressing is immutable')
  }
  const beforeErase = (await db.query('select * from vendor_staff_members where id=$1', [targeted])).rows[0]
  // The absence of this FK is intentional, not an omitted relational guard.
  const targetFk = await db.query(`select 1 from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid and a.attnum=any(k.conkey)
    where k.conrelid='vendor_staff_members'::regclass and k.contype='f' and a.attname='invite_target_user_id'`)
  assert.equal(targetFk.rowCount, 0, 'Original invitation recipient UUID must survive account deletion')
  await write('delete from users where id=$1', [targetUser])
  assert.deepEqual((await db.query('select * from vendor_staff_members where id=$1', [targeted])).rows[0], { ...beforeErase, user_id: null })
  assert.deepEqual((await db.query('select id,invite_target_user_id,invite_binding_known from vendor_staff_members where id=any($1::uuid[]) order by id', [[f.legacyMember, f.legacyInvitation]])).rows,
    [f.legacyMember, f.legacyInvitation].sort().map(id => ({ id, invite_target_user_id: null, invite_binding_known: false })))
  await expectAtomicRefusal('staff invitation identity history exists; do not discard addressing', 1763550000000)
  console.log('Actual pending target account DELETE preserved immutable recipient UUID/token/version and null acceptance; open invitation stayed explicitly known, inherited addressing stayed unknown')
}

// Trusted synthetic fixture values only. This serializer has no application
// acceptance role; it produces deterministic bytes whose digest the DB checks.
function canonicalFixture(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalFixture).join(',')}]`
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalFixture(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}
async function termsFixture(f, assignment) {
  const order = (await db.query('select version::text,source,brief from deal_orders where deal_id=$1', [f.deal])).rows[0]
  const event = (await db.query('select id,name,kind,date::text,time_zone,location from wedding_events where id=$1 and wedding_id=$2 and is_main', [f.mainEvent, f.wedding])).rows[0]
  const scope = (await db.query('select id,slot_id,version::text,source,label,program_event_id from order_assignments where id=$1 and wedding_id=$2 and deal_id=$3', [assignment, f.wedding, f.deal])).rows[0]
  const economic = (await db.query('select price::text,currency,package_id,package_title_snapshot,package_includes_snapshot,external_name,external_phone from deals where id=$1 and wedding_id=$2', [f.deal, f.wedding])).rows[0]
  const vendor = (await db.query('select id,user_id,name,category_id from vendors where id=$1', [f.vendor])).rows[0]
  assert(event && scope && economic && vendor, 'Synthetic terms must reference actual fixture rows')
  assert.equal(scope.program_event_id, event.id)
  const eventDto = { id: event.id, name: event.name, date: event.date, timeZone: event.time_zone, location: event.location }
  const terms = randomUUID()
  const value = {
    schemaVersion: 1, weddingId: f.wedding, dealId: f.deal,
    source: order.source, categoryId: 'photo', sourceOrderVersion: order.version,
    legacyContext: { mainEvent: eventDto },
    brief: order.brief,
    assignments: [{ id: scope.id, slotId: scope.slot_id, version: scope.version, source: scope.source, label: scope.label, event: { ...eventDto, kind: event.kind } }],
    parts: [],
    economics: { amount: economic.price, amountKnown: economic.price !== null, currency: economic.currency, performer: { vendor: { id: vendor.id, userId: vendor.user_id, name: vendor.name, categoryId: vendor.category_id }, externalName: economic.external_name, externalPhone: economic.external_phone }, package: { id: economic.package_id, titleSnapshot: economic.package_title_snapshot, includesSnapshot: economic.package_includes_snapshot } },
  }
  const canonical = canonicalFixture(value)
  const digest = createHash('sha256').update(canonical).digest('hex')
  const insertSql = `insert into deal_terms_versions(id,wedding_id,deal_id,version,source_order_version,source_fingerprint,canonical_payload,snapshot,digest,published_by,published_side,published_at)
    values($1,$2,$3,1,$4,$5,$6,$7::jsonb,$8,$9,'customer','2026-09-30T13:00:00Z')`
  const values = [terms, f.wedding, f.deal, order.version, digest, canonical, JSON.stringify(value), digest, f.owner]
  await expectTermsSqlRefusal('published digest differs from canonical bytes', insertSql, [...values.slice(0, 7), '0'.repeat(64), f.owner], '23514')
  await expectTermsSqlRefusal('snapshot differs from canonical payload', insertSql, [...values.slice(0, 6), JSON.stringify({ syntheticMismatch: true }), digest, f.owner], '23514')
  await write(insertSql, values)
  await write('update deal_orders set terms_revision=1,proposed_terms_id=$2 where deal_id=$1', [f.deal, terms])
  const stored = (await db.query('select canonical_payload,snapshot,digest,source_fingerprint,source_order_version::text from deal_terms_versions where id=$1', [terms])).rows[0]
  assert.deepEqual(stored, { canonical_payload: canonical, snapshot: value, digest, source_fingerprint: digest, source_order_version: order.version })
  await expectTermsSqlRefusal('published terms update', 'update deal_terms_versions set canonical_payload=$2 where id=$1', [terms, '{}'], '23514', 'Published order terms are immutable')
  await expectTermsSqlRefusal('published terms deletion', 'delete from deal_terms_versions where id=$1', [terms], '23514', 'Order terms history can only be erased with its wedding')
  for (const pointer of ['proposed_terms_id', 'agreed_terms_id']) {
    await expectTermsSqlRefusal(`cross-deal ${pointer}`, `update deal_orders set ${pointer}=$2 where deal_id=$1`, [f.externalDeal, terms], '23503', `${pointer === 'proposed_terms_id' ? 'proposed' : 'agreed'}_order_terms_scope`)
  }
  // No receipts yet: 341 down is temporarily applied inside the CLI transaction,
  // then the 340 guard must roll it all back, including constraint definitions.
  await expectAtomicRefusal('Cannot discard published order terms or acceptance history', 1763400000000)
  const receiptSql = 'insert into deal_terms_receipts(id,wedding_id,deal_id,terms_id,party,user_id,session_id,digest,accepted_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9)'
  const customer = [randomUUID(), f.wedding, f.deal, terms, 'customer', f.owner, null, digest, '2026-09-30T13:01:00Z']
  await expectTermsSqlRefusal('receipt digest differs from published version', receiptSql, [...customer.slice(0, 7), '0'.repeat(64), customer[8]], '23503', 'receipt_published_digest_scope')
  await expectTermsSqlRefusal('receipt belongs to another deal', receiptSql, [customer[0], f.wedding, f.externalDeal, ...customer.slice(3)], '23503')
  await expectTermsSqlRefusal('receipt belongs to another wedding', receiptSql, [customer[0], randomUUID(), ...customer.slice(2)], '23503')
  // Explicitly synthetic DB history: these rows do not prove a human clicked
  // acceptance, legal signature, payment, or a program acknowledgment.
  await write(receiptSql, customer)
  const performer = [randomUUID(), f.wedding, f.deal, terms, 'performer', f.vendorOwner, f.session, digest, '2026-09-30T13:02:00Z']
  await write(receiptSql, performer)
  await write('update deal_orders set terms_revision=2,agreed_terms_id=$2 where deal_id=$1', [f.deal, terms])
  assert.deepEqual((await db.query('select terms_revision::text,proposed_terms_id,agreed_terms_id from deal_orders where deal_id=$1', [f.deal])).rows[0], { terms_revision: '2', proposed_terms_id: terms, agreed_terms_id: terms })
  assert.deepEqual((await db.query('select party,user_id,session_id,digest from deal_terms_receipts where terms_id=$1 order by party', [terms])).rows, [
    { party: 'customer', user_id: f.owner, session_id: null, digest }, { party: 'performer', user_id: f.vendorOwner, session_id: f.session, digest },
  ])
  await expectTermsSqlRefusal('recorded receipt update', 'update deal_terms_receipts set digest=$2 where id=$1', [customer[0], '0'.repeat(64)], '23514', 'Order terms receipts are immutable')
  await expectTermsSqlRefusal('recorded receipt deletion', 'delete from deal_terms_receipts where id=$1', [performer[0]], '23514', 'Order terms history can only be erased with its wedding')
  await expectTermsSqlRefusal('duplicate party receipt', receiptSql, [randomUUID(), ...customer.slice(1)], '23505')
  await expectAtomicRefusal('Cannot remove recorded terms receipt digest protection', 1763410000000)
  return { terms, digest }
}

// These fixtures exercise relational preservation, not domain acceptance or
// capacity reservation. Every selected resource/part has a real scoped row.
async function planFixture(f, assignment, probes, options = {}) {
  const part = randomUUID(), plan = randomUUID()
  await write(`insert into order_parts(id,wedding_id,deal_id,assignment_id,kind,source,title,details,created_by)
    values($1,$2,$3,$4,'timed_service','structured','Synthetic planned work',
      '{"startsAt":null,"endsAt":null,"location":null,"setupMinutes":null,"teardownMinutes":null,"travelMinutes":null}',$5)`, [part, f.wedding, f.deal, assignment, f.owner])
  const selected = (await db.query(`select r.id,r.kind,r.label,r.capacity_unit,r.conflict_identity,w.id as window_id,w.starts_at,w.ends_at
    from vendor_resources r left join resource_capacity_windows w on w.resource_id=r.id
    where r.vendor_id=$1 and (($3::uuid[] is not null and r.id=any($3::uuid[])) or
      ($3::uuid[] is null and ((r.kind='person' and r.person_user_id=$2 and not $4::boolean) or
      (r.kind='capacity' and w.starts_at='2027-06-14T08:00:00Z') or (r.kind='equipment' and $5::boolean))))
    order by r.id`, [f.vendor, f.vendorOwner, options.resourceIds ?? null, options.capacityOnly ?? false, options.equipment ?? false])).rows
  assert.equal(selected.length, options.resourceIds?.length ?? (options.capacityOnly ? 1 : options.equipment ? 3 : 2), 'Every explicit fixture resource requires its actual scoped row and covering window')
  const h = (await db.query('select version::text,resource_plan_revision::text from deal_orders where deal_id=$1', [f.deal])).rows[0]
  const revision = (BigInt(h.resource_plan_revision) + 1n).toString(), nextVersion = (BigInt(h.version) + 1n).toString()
  const scope = (await db.query('select version::text,program_event_id from order_assignments where id=$1', [assignment])).rows[0]
  const lines = selected.map(r => ({ partId: part, assignmentId: assignment, programEventId: scope.program_event_id,
    resourceId: r.id, conflictIdentity: r.conflict_identity, capacityWindowId: r.window_id ?? null,
    label: r.label, kind: r.kind, quantity: r.kind === 'capacity' ? options.quantity ?? 3 : 1, unit: r.capacity_unit,
    startsAt: options.startsAt ?? '2027-06-14T10:00:00.000Z', endsAt: options.endsAt ?? '2027-06-14T11:00:00.000Z', timeZone: 'Europe/Moscow',
    setupMinutes: options.zeroBuffers ? 0 : 10, teardownMinutes: options.zeroBuffers ? 0 : 15,
    travelBeforeMinutes: options.zeroBuffers ? 0 : 15, travelAfterMinutes: options.zeroBuffers ? 0 : 20,
    occupiedStartsAt: options.zeroBuffers ? options.startsAt ?? '2027-06-14T10:00:00.000Z' : '2027-06-14T09:35:00.000Z',
    occupiedEndsAt: options.zeroBuffers ? options.endsAt ?? '2027-06-14T11:00:00.000Z' : '2027-06-14T11:35:00.000Z',
    window: r.window_id ? { startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() } : null,
    partVersion: '1', assignmentVersion: scope.version }))
  const privateSnapshot = { schemaVersion: 1, lines }, payload = canonicalFixture(privateSnapshot)
  const digest = createHash('sha256').update(payload).digest('hex')
  const publicLines = (await db.query('select resource_plan_public_lines($1::jsonb) as lines', [JSON.stringify(lines)])).rows[0].lines
  const publicSnapshot = { planRevisionId: plan, revision, lines: publicLines }
  for (const line of publicLines) assert.deepEqual(Object.keys(line).sort(), ['partId', 'assignmentId', 'programEventId', 'label', 'kind', 'quantity', 'unit',
    'startsAt', 'endsAt', 'timeZone', 'setupMinutes', 'teardownMinutes', 'travelBeforeMinutes', 'travelAfterMinutes', 'occupiedStartsAt', 'occupiedEndsAt', 'window'].sort(), 'SQL projection must contain only the exact safe public fields')
  const insert = `insert into deal_resource_plan_versions(id,wedding_id,deal_id,vendor_id,version,source_order_version,
    private_payload,private_snapshot,private_digest,public_snapshot,created_by)
    values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11)`
  const values = [plan, f.wedding, f.deal, f.vendor, revision, nextVersion, payload, JSON.stringify(privateSnapshot), digest, JSON.stringify(publicSnapshot), f.vendorOwner]
  if (probes) {
    await expectSqlRefusal('plan', 'private digest must match exact bytes', insert, values.with(8, '0'.repeat(64)), '23514')
    await expectSqlRefusal('plan', 'private JSON must match exact bytes', insert, values.with(7, JSON.stringify({ schemaVersion: 1, lines: [] })), '23514')
    await expectSqlRefusal('plan', 'public projection cannot expose resource identities', insert,
      values.with(9, JSON.stringify({ ...publicSnapshot, resourceId: selected[0].id })), '23514')
    await expectSqlRefusal('plan', 'public line projection cannot differ', insert,
      values.with(9, JSON.stringify({ ...publicSnapshot, lines: publicLines.map(l => ({ ...l, quantity: l.quantity + 1 })) })), '23514')
    await expectSqlRefusal('plan', 'plan uses actual scoped company', insert, values.with(3, randomUUID()), '23514', 'current scoped order')
    await expectSqlRefusal('plan', 'plan uses next order version', insert, values.with(5, h.version), '23514', 'current scoped order')
  }
  await write('begin')
  try {
    await write(insert, values)
    await write(`update deal_orders set version=$2,resource_plan_revision=$3,resource_plan_id=$4 where deal_id=$1`, [f.deal, nextVersion, revision, plan])
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  assert.deepEqual((await db.query(`select private_payload,private_snapshot,private_digest,public_snapshot,source_order_version::text from deal_resource_plan_versions where id=$1`, [plan])).rows[0],
    { private_payload: payload, private_snapshot: privateSnapshot, private_digest: digest, public_snapshot: publicSnapshot, source_order_version: nextVersion })
  if (probes) {
    await expectSqlRefusal('plan', 'private plan history is immutable', 'update deal_resource_plan_versions set private_payload=$2 where id=$1', [plan, '{}'], '23514', 'revision is immutable')
    await expectSqlRefusal('plan', 'public plan history is immutable', 'update deal_resource_plan_versions set public_snapshot=$2::jsonb where id=$1', [plan, '{}'], '23514', 'revision is immutable')
    await expectSqlRefusal('plan', 'history cannot be individually erased', 'delete from deal_resource_plan_versions where id=$1', [plan], '23514', 'only be erased with its wedding')
    await expectSqlRefusal('plan', 'creator cannot be detached while account exists', 'update deal_resource_plan_versions set created_by=null where id=$1', [plan], '23514', 'revision is immutable')
    await expectSqlRefusal('plan', 'foreign financial head cannot bind this plan',
      'update deal_orders set version=version+1,resource_plan_revision=1,resource_plan_id=$2 where deal_id=$1', [f.externalDeal, plan], '23514', 'head must advance')
    await expectSqlRefusal('plan', 'head cannot rewind', 'update deal_orders set version=version+1,resource_plan_revision=0,resource_plan_id=null where deal_id=$1', [f.deal], '23514', 'head must advance')
  }
  return { plan, publicSnapshot, part, revision, nextVersion, insert, values }
}

async function planIntegrityProbes(plan) {
  // Next candidate is scoped to the actual now-advanced order. It would pass
  // 360's INSERT guard but must fail 361's real schema/COMMIT protection.
  const id = randomUUID(), revision = (BigInt(plan.revision) + 1n).toString()
  const next = plan.values.with(0, id).with(4, revision).with(5, (BigInt(plan.nextVersion) + 1n).toString())
    .with(9, JSON.stringify({ ...plan.publicSnapshot, planRevisionId: id, revision }))
  const malformed = { lines: JSON.parse(next[7]).lines }, payload = canonicalFixture(malformed)
  await expectSqlRefusal('plan', 'missing schema version cannot exploit nullable CHECK', plan.insert,
    next.with(6, payload).with(7, JSON.stringify(malformed)).with(8, createHash('sha256').update(payload).digest('hex')),
    '23514', 'resource_plan_schema_exact')
  await expectSqlRefusal('plan', 'orphan revision refuses actual COMMIT', plan.insert, next, '23514', 'commit with its advanced order head', true)
}

async function planTermsFixture(f, plan, probes, customerSession = null) {
  const head = (await db.query('select version::text,terms_revision::text,source,brief,brief_category_id,brief_subtype_id from deal_orders where deal_id=$1', [f.deal])).rows[0]
  const events = (await db.query('select id,name,kind,date::text,time_zone,location,is_main from wedding_events where wedding_id=$1 order by id', [f.wedding])).rows
  const main = events.find(e => e.is_main)
  const assignments = (await db.query('select id,slot_id,version::text,source,label,program_event_id from order_assignments where deal_id=$1 and cancelled_at is null order by id', [f.deal])).rows.map(a => {
    const e = events.find(e => e.id === a.program_event_id); assert(e)
    return { id: a.id, slotId: a.slot_id, version: a.version, source: a.source, label: a.label,
      event: { id: e.id, name: e.name, kind: e.kind, date: e.date, timeZone: e.time_zone, location: e.location } }
  })
  const parts = (await db.query('select id,kind,version::text,source,title,assignment_id,details from order_parts where deal_id=$1 and cancelled_at is null order by id', [f.deal])).rows.map(p =>
    ({ id: p.id, kind: p.kind, version: p.version, source: p.source, title: p.title, assignmentId: p.assignment_id, details: p.details }))
  const economic = (await db.query('select price::text,currency,package_id,package_title_snapshot,package_includes_snapshot,external_name,external_phone from deals where id=$1', [f.deal])).rows[0]
  const vendor = (await db.query('select id,user_id,name,category_id from vendors where id=$1', [f.vendor])).rows[0]
  const id = randomUUID(), version = (BigInt(head.terms_revision) + 1n).toString()
  const value = { schemaVersion: 2, weddingId: f.wedding, dealId: f.deal, source: head.source,
    categoryId: vendor.category_id, sourceOrderVersion: head.version,
    legacyContext: { mainEvent: main ? { id: main.id, name: main.name, date: main.date, timeZone: main.time_zone, location: main.location } : null },
    brief: head.brief === null ? null : { categoryId: head.brief_category_id, ...(head.brief_subtype_id ? { subtypeId: head.brief_subtype_id } : {}), values: head.brief },
    assignments, parts, resourcePlan: plan.publicSnapshot,
    economics: { amount: economic.price, amountKnown: economic.price !== null, currency: economic.currency,
      performer: { vendor: { id: vendor.id, userId: vendor.user_id, name: vendor.name, categoryId: vendor.category_id }, externalName: economic.external_name, externalPhone: economic.external_phone },
      package: { id: economic.package_id, titleSnapshot: economic.package_title_snapshot, includesSnapshot: economic.package_includes_snapshot } } }
  const payload = canonicalFixture(value), digest = createHash('sha256').update(payload).digest('hex')
  const sql = `insert into deal_terms_versions(id,wedding_id,deal_id,version,source_order_version,source_fingerprint,
    canonical_payload,snapshot,digest,published_by,published_side,resource_plan_id)
    values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,'performer',$11)`
  const values = [id, f.wedding, f.deal, version, head.version, digest, payload, JSON.stringify(value), digest, f.vendorOwner, plan.plan]
  if (probes) {
    await expectSqlRefusal('plan', 'terms cannot bind nonexistent or foreign plan', sql, values.with(10, randomUUID()), '23514', 'exact immutable resource plan')
    const changed = { ...value, resourcePlan: { ...plan.publicSnapshot, lines: [] } }, changedPayload = canonicalFixture(changed)
    await expectSqlRefusal('plan', 'terms must contain exact safe plan snapshot', sql,
      values.with(6, changedPayload).with(7, JSON.stringify(changed)).with(8, createHash('sha256').update(changedPayload).digest('hex')),
      '23514', 'exact immutable resource plan')
    await expectSqlRefusal('plan', 'schema2 terms require resource plan pointer', sql, values.with(10, null), '23514', 'resource_plan_terms_format')
  }
  await write(sql, values)
  await write('update deal_orders set terms_revision=$2,proposed_terms_id=$3 where deal_id=$1', [f.deal, version, id])
  // Synthetic receipt history only, not proof of any human acceptance.
  for (const [party, user, session] of [['customer', f.owner, customerSession], ['performer', f.vendorOwner, f.session]]) {
    await write(`insert into deal_terms_receipts(id,wedding_id,deal_id,terms_id,party,user_id,session_id,digest)
      values($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), f.wedding, f.deal, id, party, user, session, digest])
  }
  assert.deepEqual((await db.query('select resource_plan_id,snapshot,canonical_payload,digest from deal_terms_versions where id=$1', [id])).rows[0],
    { resource_plan_id: plan.plan, snapshot: value, canonical_payload: payload, digest })
  return id
}

async function planWeddingCascade(f) {
  const before = await snapshot()
  await write('begin')
  try {
    await write('delete from weddings where id=$1', [f.wedding])
    await write('set constraints all immediate')
    for (const table of ['deals', 'deal_orders', 'order_assignments', 'order_parts', 'deal_resource_plan_versions', 'deal_terms_versions', 'deal_terms_receipts']) {
      assert.equal((await db.query(`select count(*)::int as count from ${quote(table)} where wedding_id=$1`, [f.wedding])).rows[0].count, 0, `${table}: actual wedding cascade must remove plan/terms dependencies`)
    }
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), before, 'Whole-wedding erasure probe must retain every original row and metadata after rollback')
  console.log('Actual whole-wedding plan/schema2-terms cascade passed and was rolled back; original money/program/history retained')
}

async function commitmentSource(company, phonePrefix, options = {}) {
  // These are explicitly synthetic SQL history fixtures. Distinct actual row
  // identities exercise schema proof guards; no human accepted anything here.
  const f = await fixture(false, phonePrefix), customerSession = randomUUID(), assignment = randomUUID()
  if (company) {
    f.vendor = company.vendor; f.vendorOwner = company.vendorOwner; f.session = company.session
  }
  await write("update deals set vendor_id=$2,state='candidate' where id=$1", [f.deal, f.vendor])
  await write('insert into sessions(id,user_id,refresh_hash) values($1,$2,$3)', [customerSession, f.owner, createHash('sha256').update(randomUUID()).digest('hex')])
  assert.notEqual(customerSession, f.session)
  assert.notEqual(f.owner, f.vendorOwner)
  if (options.globalPerson) {
    const member = randomUUID(), person = randomUUID()
    await write(`insert into vendor_staff_members(id,vendor_id,user_id,state,role,invite_token_hash,invite_expires_at,
      invited_by,accepted_at,accepted_session_id,invite_target_user_id,invite_binding_known)
      values($1,$2,$3,'active','worker',$4,'2026-10-30T12:00:00Z',$5,'2026-10-01T01:00:00Z',$6,$3,true)`,
    [member, f.vendor, options.globalPerson.vendorOwner, createHash('sha256').update(randomUUID()).digest('hex'), f.vendorOwner, options.globalPerson.session])
    await write(`insert into vendor_resources(id,vendor_id,kind,label,person_user_id,staff_member_id,conflict_identity,created_by)
      values($1,$2,'person','Synthetic person in another company',$3,$4,$3,$5)`, [person, f.vendor, options.globalPerson.vendorOwner, member, f.vendorOwner])
    options = { ...options, resourceIds: [person] }
    await write("insert into vendor_availability_policy(vendor_id,mode,changed_by) values($1,'resources',$2)", [f.vendor, f.vendorOwner])
  }
  await write("update deal_orders set source='structured',brief_category_id='photo',brief='{}' where deal_id=$1", [f.deal])
  await write(`insert into order_assignments(id,wedding_id,deal_id,slot_id,program_event_id,source,label,created_by)
    values($1,$2,$3,$4,$5,'structured','Synthetic commitment work',$6)`, [assignment, f.wedding, f.deal, f.slot, f.mainEvent, f.owner])
  const plan = await planFixture(f, assignment, false, options)
  const terms = await planTermsFixture(f, plan, false, options.missingCustomerSession ? null : customerSession)
  await write('update deal_orders set agreed_terms_id=$2 where deal_id=$1', [f.deal, terms])
  if (!options.missingCustomerSession) {
    assert.deepEqual((await db.query(`select r.party,r.user_id,r.session_id,s.user_id as session_user from deal_terms_receipts r
      join sessions s on s.id=r.session_id where r.terms_id=$1 order by r.party`, [terms])).rows,
    [{ party: 'customer', user_id: f.owner, session_id: customerSession, session_user: f.owner },
      { party: 'performer', user_id: f.vendorOwner, session_id: f.session, session_user: f.vendorOwner }], 'Synthetic receipt history has two distinct actual actor/session rows; it is not human consent')
  }
  const policy = (await db.query('select revision::text,mode from vendor_availability_policy where vendor_id=$1', [f.vendor])).rows[0]
  assert.equal(policy.mode, 'resources')
  return { f, plan, terms, policy: policy.revision, lines: JSON.parse(plan.values[7]).lines,
    version: randomUUID(), revision: '1', allocations: [] }
}

const commitmentVersionSql = `insert into deal_resource_commitment_versions(id,wedding_id,deal_id,vendor_id,
  revision,previous_version_id,terms_id,plan_revision_id,policy_revision,action,state,reason,created_by)
  values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`
function commitmentVersionValues(b, overrides = {}) {
  return [overrides.id ?? b.version, b.f.wedding, b.f.deal, b.f.vendor, overrides.revision ?? b.revision,
    overrides.previous ?? null, overrides.terms ?? b.terms, overrides.plan ?? b.plan.plan, overrides.policy ?? b.policy,
    overrides.action ?? 'commit', overrides.state ?? 'reserved', overrides.reason ?? null, b.f.vendorOwner]
}
const allocationSql = `insert into resource_allocations(id,wedding_id,deal_id,vendor_id,origin_version_id,origin_line_index,
  line_snapshot,resource_id,capacity_window_id,kind,conflict_identity,quantity,occupied_starts_at,occupied_ends_at)
  values($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14)`
function allocationValues(b, line, index, id = randomUUID()) {
  return [id, b.f.wedding, b.f.deal, b.f.vendor, b.version, index, JSON.stringify(line), line.resourceId,
    line.capacityWindowId, line.kind, line.conflictIdentity, line.quantity, line.occupiedStartsAt, line.occupiedEndsAt]
}
async function insertSyntheticCommitment(b) {
  await write('insert into deal_resource_commitments(wedding_id,deal_id) values($1,$2)', [b.f.wedding, b.f.deal])
  await write(commitmentVersionSql, commitmentVersionValues(b))
  for (const [index, line] of b.lines.entries()) {
    await write('insert into resource_conflict_keys(kind,identity) values($1,$2) on conflict do nothing', [line.kind, line.conflictIdentity])
    const values = allocationValues(b, line, index)
    await write(allocationSql, values)
    await write(`insert into deal_resource_commitment_members(wedding_id,deal_id,version_id,line_index,allocation_id)
      values($1,$2,$3,$4,$5)`, [b.f.wedding, b.f.deal, b.version, index, values[0]])
  }
  await write("update deal_resource_commitments set revision=1,state='reserved',current_version_id=$2 where deal_id=$1", [b.f.deal, b.version])
  await write("update deals set state='booked' where id=$1", [b.f.deal])
}
async function persistSyntheticCommitment(b) {
  await write('begin')
  try { await insertSyntheticCommitment(b); await write('commit') }
  catch (error) { await db.query('rollback'); throw error }
  b.allocations = (await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [b.f.deal])).rows
  assert.equal(b.allocations.length, b.lines.length)
  for (const [index, row] of b.allocations.entries()) {
    assert.deepEqual(row.line_snapshot, b.lines[index])
    assert.equal(row.origin_version_id, b.version)
    assert.equal(row.released_at, null)
    assert.equal(row.occupied_starts_at.toISOString(), b.lines[index].occupiedStartsAt)
    assert.equal(row.occupied_ends_at.toISOString(), b.lines[index].occupiedEndsAt)
  }
}
async function windowCounter(id, used, baseline) {
  assert.deepEqual((await db.query('select used,legacy_used from resource_capacity_windows where id=$1', [id])).rows,
    [{ used, legacy_used: baseline }], 'Counter is preserved legacy inventory plus every live whole-window quantity')
}
async function commitmentHistoryFixture(company) {
  const first = await commitmentSource(company, '+1888000000', { equipment: true })
  const second = await commitmentSource(company, '+1888000001', { capacityOnly: true, quantity: 4, zeroBuffers: true,
    startsAt: '2027-06-14T11:45:00.000Z', endsAt: '2027-06-14T11:55:00.000Z' })
  const capacity = first.lines.find(l => l.kind === 'capacity'), baseline = 3
  assert(capacity)
  assert.equal(capacity.capacityWindowId, second.lines[0].capacityWindowId)
  assert(new Date(first.lines.find(l => l.kind === 'person').occupiedEndsAt) < new Date(second.lines[0].occupiedStartsAt), 'Disjoint periods still consume their whole shared capacity window')
  const inheritedBefore = await snapshot()
  await persistSyntheticCommitment(first)
  await windowCounter(capacity.capacityWindowId, baseline + 3, baseline)
  await persistSyntheticCommitment(second)
  await windowCounter(capacity.capacityWindowId, baseline + 3 + 4, baseline)
  const afterInitial = await snapshot()
  for (const table of ['payments', 'budget_items', 'vendor_busy_dates', 'vendor_program_acknowledgments', 'external_program_acknowledgments', 'notifications']) {
    assert.deepEqual(afterInitial.data[table], inheritedBefore.data[table], `SQL historical commitments cannot change ${table}`)
  }
  // A valid replacement can retain the same allocation and its origin proof.
  const originVersion = first.version, replacement = randomUUID(), originals = first.allocations
  await write('begin')
  try {
    await write(commitmentVersionSql, commitmentVersionValues(first, { id: replacement, revision: '2', previous: originVersion, action: 'replace' }))
    for (const [index, row] of originals.entries()) await write(`insert into deal_resource_commitment_members(wedding_id,deal_id,version_id,line_index,allocation_id)
      values($1,$2,$3,$4,$5)`, [first.f.wedding, first.f.deal, replacement, index, row.id])
    await write('update deal_resource_commitments set revision=2,current_version_id=$2 where deal_id=$1', [first.f.deal, replacement])
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  first.version = replacement; first.revision = '2'
  assert.deepEqual((await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [first.f.deal])).rows, originals, 'Replacement membership reuses immutable allocation IDs, original plan bytes and origin proof')
  assert.deepEqual((await db.query('select id,revision::text,previous_version_id,action from deal_resource_commitment_versions where deal_id=$1 order by revision', [first.f.deal])).rows,
    [{ id: originVersion, revision: '1', previous_version_id: null, action: 'commit' }, { id: replacement, revision: '2', previous_version_id: originVersion, action: 'replace' }])
  assert.deepEqual((await db.query('select version_id,count(*)::int as count from deal_resource_commitment_members where deal_id=$1 group by version_id order by version_id', [first.f.deal])).rows,
    [originVersion, replacement].sort().map(version_id => ({ version_id, count: originals.length })))
  await windowCounter(capacity.capacityWindowId, baseline + 3 + 4, baseline)

  const otherCompany = await commitmentSource(null, '+1888000002', { globalPerson: company, zeroBuffers: true })
  assert.notEqual(otherCompany.f.vendor, first.f.vendor)
  assert.notEqual(otherCompany.f.wedding, first.f.wedding)
  assert.equal(otherCompany.lines[0].conflictIdentity, first.lines.find(l => l.kind === 'person').conflictIdentity)
  await expectSqlRefusal('commitment', 'same actual person overlaps across companies and weddings', () => insertSyntheticCommitment(otherCompany), [], '23P01')
  const adjacent = await commitmentSource(otherCompany.f, '+1888000004', { resourceIds: [otherCompany.lines[0].resourceId], zeroBuffers: true,
    startsAt: '2027-06-14T11:35:00.000Z', endsAt: '2027-06-14T12:05:00.000Z' })
  assert.equal(adjacent.lines[0].occupiedStartsAt, first.lines.find(l => l.kind === 'person').occupiedEndsAt)
  await persistSyntheticCommitment(adjacent)
  assert.equal(adjacent.allocations[0].conflict_identity, first.lines.find(l => l.kind === 'person').conflictIdentity, 'Adjacent [start,end) commitments of one actual person across companies may coexist')
  const missingProof = await commitmentSource(company, '+1888000003', { capacityOnly: true, missingCustomerSession: true })
  await expectSqlRefusal('commitment', 'synthetic receipt without actual distinct session cannot authorize allocation',
    () => insertSyntheticCommitment(missingProof), [], '23514', 'distinct accepted proof')
  await windowCounter(capacity.capacityWindowId, baseline + 3 + 4, baseline)
  const person = first.allocations.find(l => l.kind === 'person'), cap = first.allocations.find(l => l.kind === 'capacity')
  const probes = [
    ['allocation period cannot change', "update resource_allocations set occupied_ends_at=occupied_ends_at+interval '1 second' where id=$1", [person.id], '23514', 'allocation facts are immutable'],
    ['allocation quantity cannot change', 'update resource_allocations set quantity=quantity+1 where id=$1', [cap.id], '23514', 'allocation facts are immutable'],
    ['allocation identity cannot change', 'update resource_allocations set conflict_identity=$2 where id=$1', [person.id, randomUUID()], '23514', 'allocation facts are immutable'],
    ['allocation resource cannot change', 'update resource_allocations set resource_id=$2 where id=$1', [person.id, cap.resource_id], '23514', 'allocation facts are immutable'],
    ['individual allocation history cannot be erased', 'delete from resource_allocations where id=$1', [person.id], '23514', 'only be erased with wedding'],
    ['individual version history cannot be erased', 'delete from deal_resource_commitment_versions where id=$1', [first.version], '23514', 'only be erased with wedding'],
    ['live version author cannot be detached', 'update deal_resource_commitment_versions set created_by=null where id=$1', [first.version], '23514', 'commitment evidence is immutable'],
    ['version proof is immutable', 'update deal_resource_commitment_versions set terms_id=$2 where id=$1', [first.version, second.terms], '23514', 'commitment evidence is immutable'],
    ['version plan is immutable', 'update deal_resource_commitment_versions set plan_revision_id=$2 where id=$1', [first.version, second.plan.plan], '23514', 'commitment evidence is immutable'],
    ['head cannot skip a revision', 'update deal_resource_commitments set revision=revision+1 where deal_id=$1', [first.f.deal], '23514', 'head must advance'],
    ['head cannot point to foreign history', 'update deal_resource_commitments set current_version_id=$2 where deal_id=$1', [first.f.deal, second.version], '23514', 'head must advance'],
    ['membership cannot be erased', 'delete from deal_resource_commitment_members where version_id=$1', [first.version], '23514', 'membership evidence is immutable'],
    ['membership cannot replace allocation', 'update deal_resource_commitment_members set allocation_id=$2 where version_id=$1', [first.version, second.allocations[0].id], '23514', 'membership evidence is immutable'],
    ['historical inventory baseline cannot change', 'update resource_capacity_windows set legacy_used=legacy_used+1,used=used+1 where id=$1', [capacity.capacityWindowId], '23514', 'historical baseline cannot change'],
    ['history restricts selected window deletion', 'delete from resource_capacity_windows where id=$1', [capacity.capacityWindowId], '23503'],
    ['history restricts selected resource deletion', 'delete from vendor_resources where id=$1', [person.resource_id], '23503'],
    ['release without matching next proof is refused', "update resource_allocations set released_at=clock_timestamp(),release_reason='replaced' where id=$1", [person.id], '23514', 'matching next scoped commitment proof'],
  ]
  for (const [label, sql, values, code, message] of probes) await expectSqlRefusal('commitment', label, sql, values, code, message)
  await expectSqlRefusal('commitment', 'used must equal preserved baseline plus actual live ledger',
    'update resource_capacity_windows set used=used+1 where id=$1', [capacity.capacityWindowId], '23514', 'allocation ledger and used counter differ', true)
  const next = () => commitmentVersionValues(first, { id: randomUUID(), revision: '3', previous: first.version, action: 'replace' })
  await expectSqlRefusal('commitment', 'wrong policy revision cannot reuse accepted proof', commitmentVersionSql, next().with(8, '999'), '23514', 'exact company policy and distinct accepted proof')
  await expectSqlRefusal('commitment', 'foreign terms cannot authorize own history', commitmentVersionSql, next().with(6, second.terms), '23514', 'exact scoped accepted resource plan')
  await expectSqlRefusal('commitment', 'orphan version refuses actual COMMIT after INSERT succeeds', async () => {
    const values = next(); await write(commitmentVersionSql, values)
    assert.equal((await db.query('select 1 from deal_resource_commitment_versions where id=$1', [values[0]])).rowCount, 1)
  }, [], '23514', 'orphan commitment version', true)
  await expectSqlRefusal('commitment', 'incomplete current membership refuses actual COMMIT', async () => {
    const values = next(); await write(commitmentVersionSql, values)
    await write('update deal_resource_commitments set revision=3,current_version_id=$2 where deal_id=$1', [first.f.deal, values[0]])
  }, [], '23514', 'current commitment membership incomplete', true)
  await expectSqlRefusal('commitment', 'replacement proof cannot be relabelled as vendor erasure', async () => {
    await write(commitmentVersionSql, next())
    await write("update resource_allocations set released_at=clock_timestamp(),release_reason='vendor_erased' where id=$1", [person.id])
  }, [], '23514', 'matching next scoped commitment proof')
  await expectSqlRefusal('commitment', 'active financial deal cannot supply cancellation proof', commitmentVersionSql,
    commitmentVersionValues(first, { id: randomUUID(), revision: '3', previous: first.version, action: 'release', state: 'released', reason: 'deal_cancelled' }),
    '23514', 'actual financial cancellation')

  const cascadeBefore = await snapshot(), foreignBefore = second.allocations
  await write('begin')
  try {
    await write('delete from weddings where id=$1', [first.f.wedding])
    await write('set constraints all immediate')
    for (const table of ['deals', 'deal_orders', 'order_assignments', 'order_parts', 'deal_terms_versions', 'deal_terms_receipts', 'deal_resource_plan_versions',
      'deal_resource_commitments', 'deal_resource_commitment_versions', 'deal_resource_commitment_members', 'resource_allocations']) {
      assert.equal((await db.query(`select 1 from ${quote(table)} where wedding_id=$1`, [first.f.wedding])).rowCount, 0, `${table}: actual complete wedding cascade must erase its scoped history`)
    }
    await windowCounter(capacity.capacityWindowId, baseline + 4, baseline)
    assert.deepEqual((await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [second.f.deal])).rows, foreignBefore)
    assert.deepEqual((await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [adjacent.f.deal])).rows, adjacent.allocations)
    const after = await snapshot()
    for (const table of ['deal_resource_commitments', 'deal_resource_commitment_versions', 'deal_resource_commitment_members', 'deal_terms_versions', 'deal_terms_receipts', 'deal_resource_plan_versions']) {
      assert.deepEqual(after.data[table].filter(r => r.wedding_id !== first.f.wedding), cascadeBefore.data[table].filter(r => r.wedding_id !== first.f.wedding), `${table}: every foreign wedding/company proof stays intact`)
    }
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), cascadeBefore, 'Actual cascade probe rollback restores all business, private/public/history, metadata and journal')

  const release = randomUUID(), beforeRelease = await snapshot()
  await write('begin')
  try {
    await write("update deals set state='cancelled' where id=$1", [first.f.deal])
    await write(commitmentVersionSql, commitmentVersionValues(first, { id: release, revision: '3', previous: first.version, action: 'release', state: 'released', reason: 'deal_cancelled' }))
    await write("update resource_allocations set released_at=clock_timestamp(),release_reason='deal_cancelled' where deal_id=$1 and released_at is null", [first.f.deal])
    await write("update deal_resource_commitments set revision=3,state='released',current_version_id=$2 where deal_id=$1", [first.f.deal, release])
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  await windowCounter(capacity.capacityWindowId, baseline + 4, baseline)
  const released = (await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [first.f.deal])).rows
  assert.deepEqual(released.map(r => ({ ...r, released_at: null, release_reason: null })), originals, 'Explicit release retains every immutable allocation and original version/line bytes')
  assert(released.every(r => r.released_at instanceof Date && r.release_reason === 'deal_cancelled'))
  assert.deepEqual((await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [second.f.deal])).rows, foreignBefore)
  assert.deepEqual((await db.query('select * from resource_allocations where deal_id=$1 order by origin_line_index', [adjacent.f.deal])).rows, adjacent.allocations)
  const afterRelease = await snapshot()
  for (const table of ['payments', 'budget_items', 'vendor_busy_dates', 'vendor_program_acknowledgments', 'external_program_acknowledgments', 'notifications', 'deal_terms_versions', 'deal_terms_receipts', 'deal_resource_plan_versions']) {
    assert.deepEqual(afterRelease.data[table], beforeRelease.data[table], `${table}: synthetic release retains financial/program/plan/terms history`)
  }
  await expectSqlRefusal('commitment', 'released allocation cannot be reopened', 'update resource_allocations set released_at=null,release_reason=null where id=$1', [person.id], '23514', 'release is one way')
  await expectSqlRefusal('commitment', 'released allocation time cannot be edited', "update resource_allocations set released_at=released_at+interval '1 second' where id=$1", [person.id], '23514', 'release is one way')
  await expectSqlRefusal('commitment', 'released reason cannot be relabelled', "update resource_allocations set release_reason='vendor_erased' where id=$1", [person.id], '23514', 'release is one way')
  await expectSqlRefusal('commitment', 'released allocation history cannot be erased', 'delete from resource_allocations where id=$1', [person.id], '23514', 'only be erased with wedding')
  assert.equal(commitmentNegativeCount, probes.length + 13, 'Every enumerated commitment invariant, real COMMIT, missing proof and global conflict probe must execute')
  console.log('Synthetic commitment history preserved exact initial/retained origin versions and members, explicit buffers/UTC bytes, whole-window legacy+3+4 counters, foreign wedding/company conflict and release/cascade isolation; this is not real human consent or public booking acceptance')
}

async function eraseOwnVendorUser(companyId) {
  assert(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId))
  await safety()
  const companies = (await db.query(`select u.id company_id,v.id vendor_id from users u join vendors v on v.user_id=u.id
    where u.id=$1 and u.name='Synthetic isolated atomic89 actor' and v.name='Synthetic isolated atomic89 studio'`, [companyId])).rows
  assert.equal(companies.length, 1, 'Erase callback accepts only its exact isolated company fixture')
  const expected = { name: DATABASE, oid: drillIdentity.oid, companyId, vendorId: companies[0].vendor_id, port: selectedPort,
    cwd: backend.replaceAll(String.fromCharCode(92), '/') }
  const childSource = `
    import assert from 'node:assert/strict';
    import pg from 'pg';

    const expected=${JSON.stringify(expected)}, allowed=${JSON.stringify(DATABASES)};
    assert(['55432','15432'].includes(expected.port)); assert.equal(process.env.TILI_DISPOSABLE_PG_PORT,expected.port);
    assert.equal(process.cwd().replaceAll(String.fromCharCode(92),'/'),expected.cwd);
    assert(!process.env.NODE_OPTIONS && !process.env.PGOPTIONS);
    const u=new URL(process.env.DATABASE_URL);
    assert(['postgres:','postgresql:'].includes(u.protocol)); assert(['127.0.0.1','localhost','[::1]'].includes(u.hostname));
    assert.equal(u.port,expected.port); assert.equal(u.username,'codex_test'); assert.equal(u.password,''); assert.equal(u.search,''); assert.equal(u.hash,'');
    assert(allowed.includes(decodeURIComponent(u.pathname.slice(1)))); assert.equal(decodeURIComponent(u.pathname.slice(1)),expected.name);
    assert.equal(new URL(process.env.TEST_DATABASE_URL).href,u.href);
    const c=new pg.Client({connectionString:u.href,statement_timeout:20000,connectionTimeoutMillis:5000}); await c.connect();
    let proof;
    try {
      const identity=(await c.query("select current_database() name,current_user principal,host(inet_server_addr()) address,inet_server_port() port,pg_backend_pid() pid,d.oid::text oid,pg_get_userbyid(d.datdba) owner from pg_database d where d.datname=current_database()")).rows[0];
      assert.equal(identity.name,expected.name); assert.equal(identity.oid,expected.oid); assert.equal(identity.principal,'codex_test'); assert.equal(identity.owner,'codex_test');
      assert.equal(identity.port,Number(expected.port)); assert(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(identity.address));
      assert.equal((await c.query('select id from vendors where id=$1 and user_id=$2',[expected.vendorId,expected.companyId])).rowCount,1);
      assert.equal((await c.query('select id from weddings where owner_id=$1',[expected.companyId])).rowCount,0);
      const journal=(await c.query('select name from pgmigrations order by id')).rows.map(row=>row.name);
      assert.equal(journal.length,89); assert.equal(journal.at(-1),'1763870000000_deal_day_scope_atomic');
      const native94Absent=(await c.query("select to_regprocedure('legacy_calendar_bounds_prepare_scope(jsonb)') is null and to_regclass('legacy_calendar_bounds_versions') is null absent")).rows[0].absent;
      assert.equal(native94Absent,true);
      const before=(await c.query('select to_jsonb(d) value from deals d where vendor_id=$1 order by id',[expected.vendorId])).rows.map(row=>row.value);
      assert.equal(before.length,1); const ids=before.map(row=>row.id), own=before[0];
      assert.equal(own.state,'booked'); assert.equal(own.price,17000); assert.equal(own.external_name,null); assert.equal(own.vendor_id,expected.vendorId);
      await c.query('begin');
      const wedding=(await c.query("select w.id,w.owner_id,w.date::text,w.tz from weddings w join users u on u.id=w.owner_id where w.id=$1 and w.owner_id<>$2 and w.title='Synthetic isolated atomic89' and u.name='Synthetic isolated atomic89 actor' for update of w",[own.wedding_id,expected.companyId])).rows;
      assert.equal(wedding.length,1);
      assert.equal((await c.query('select id from deals where id=$1 and wedding_id=$2 for update',[own.id,own.wedding_id])).rowCount,1);
      assert.equal((await c.query("select id from slots where id=$1 and wedding_id=$2 and deal_id=$3 and label='Synthetic isolated atomic89 position' for update",[own.slot_id,own.wedding_id,own.id])).rowCount,1);
      const order=(await c.query('select * from deal_orders where deal_id=$1 and wedding_id=$2 for update',[own.id,own.wedding_id])).rows;
      assert.equal(order.length,1); assert.equal(order[0].resource_plan_id,null); assert.equal(order[0].proposed_terms_id,null); assert.equal(order[0].agreed_terms_id,null);
      const accounts=[expected.companyId,wedding[0].owner_id].sort();
      assert.equal((await c.query("select id from users where id=any($1::uuid[]) and name='Synthetic isolated atomic89 actor' order by id for update",[accounts])).rowCount,2);
      assert.equal((await c.query("select id from vendors where id=$1 and user_id=$2 and name='Synthetic isolated atomic89 studio' for update",[expected.vendorId,expected.companyId])).rowCount,1);
      assert.equal((await c.query('select id from weddings where owner_id=$1',[expected.companyId])).rowCount,0);
      await c.query('select legacy_day_lock_vendors($1::uuid[])',[[expected.vendorId]]);
      const days=(await c.query('select id,source,deal_id,date::text from vendor_busy_dates where vendor_id=$1 order by id for update',[expected.vendorId])).rows;
      assert.equal(days.length,1); assert.equal(days[0].source,'deal'); assert.equal(days[0].deal_id,own.id); assert.equal(days[0].date,wedding[0].date); assert.equal(wedding[0].tz,'Europe/Moscow');
      const groups=(await c.query('select day_id,wedding_id,classification,legacy_candidates from legacy_day_groups where day_id=$1 for update',[days[0].id])).rows;
      assert.equal(groups.length,1); assert.equal(groups[0].wedding_id,own.wedding_id); assert.equal(groups[0].classification,'legacy_unknown'); assert.deepEqual(groups[0].legacy_candidates,[own.id]);
      assert.deepEqual((await c.query('select to_jsonb(d) value from deals d where vendor_id=$1 order by id',[expected.vendorId])).rows.map(row=>row.value),before,'Exact located root must remain unchanged after all waits');
      for(const [table,predicate,values] of [
        ['vendor_resources','vendor_id=$1 or person_user_id=$2 or created_by=$2',[expected.vendorId,expected.companyId]],
        ['resource_allocations',"vendor_id=$1 or (kind='person' and conflict_identity=$2)",[expected.vendorId,expected.companyId]],
        ['vendor_staff_members','vendor_id=$1 or user_id=$2 or invited_by=$2 or invite_target_user_id=$2',[expected.vendorId,expected.companyId]],
        ['vendor_staff_duties','vendor_id=$1 or created_by=$2',[expected.vendorId,expected.companyId]],
        ['offer_requests','vendor_id=$1 or created_by=$2',[expected.vendorId,expected.companyId]],
        ['deal_resource_plan_versions','vendor_id=$1 or created_by=$2',[expected.vendorId,expected.companyId]],
        ['deals','vendor_id=$1 and id<>$2',[expected.vendorId,own.id]],
        ['order_parts','deal_id=$1 or created_by=$2',[own.id,expected.companyId]],
        ['order_assignments','deal_id=$1 or created_by=$2',[own.id,expected.companyId]],
        ['deal_terms_versions','deal_id=$1 or published_by=$2',[own.id,expected.companyId]],
        ['deal_terms_receipts','deal_id=$1 or user_id=$2',[own.id,expected.companyId]],
        ['deal_resource_commitments','deal_id=$1',[own.id]],
        ['deal_day_scope_heads','deal_id=$1',[own.id]],
        ['deal_day_scope_versions','deal_id=$1',[own.id]],
        ['audit_log',"action='legacy_day.resolved' and (entity_id=$1 or diff->>'dayId'=$1::uuid::text)",[days[0].id]],
        ['vendor_program_acknowledgments','vendor_id=$1',[expected.vendorId]],
        ['payments','deal_id=$1',[own.id]],
        ['sessions','user_id=$1',[expected.companyId]],
        ['consents','user_id=$1',[expected.companyId]],
        ['wedding_members','user_id=$1',[expected.companyId]]
      ]) assert.equal((await c.query('select count(*)::int n from '+table+' where '+predicate,values)).rows[0].n,0,'Historical fixture cannot include '+table);
      const foreignSources=await c.query("select id from legacy_calendar_sources where vendor_id=$1 and (wedding_id is distinct from $2 or kind not in('app_day','app_root') or (root_deal_id is not null and root_deal_id<>$3) or (day_id is not null and day_id<>$4))",[expected.vendorId,own.wedding_id,own.id,days[0].id]);
      assert.equal(foreignSources.rowCount,0);
      assert.equal((await c.query('update deals set vendor_id=null,external_name=coalesce(external_name,$2) where id=$1 and vendor_id=$3 returning id',[own.id,'Удалённый подрядчик',expected.vendorId])).rowCount,1);
      assert.equal((await c.query('delete from users where id=$1 returning id',[expected.companyId])).rowCount,1);
      await c.query('set constraints all immediate'); await c.query('commit');
      assert.deepEqual((await c.query('select name from pgmigrations order by id')).rows.map(row=>row.name),journal);
      assert.equal((await c.query('select id from users where id=$1',[expected.companyId])).rowCount,0);
      assert.equal((await c.query('select id from vendors where id=$1',[expected.vendorId])).rowCount,0);
      const after=(await c.query('select to_jsonb(d) value from deals d where id=any($1::uuid[]) order by id',[ids])).rows.map(row=>row.value);
      assert.deepEqual(after,before.map(row=>({...row,vendor_id:null,external_name:'Удалённый подрядчик'})));
      proof={identity,schema:89,native94Absent,companyId:expected.companyId,vendorId:expected.vendorId,before,after,historicalSchema89NativeErasure:true,actualEraseUser:false,commitObserved:true};
    } catch(error) { await c.query('rollback'); throw error; } finally { await c.end(); }
    console.log('ATOMIC89_HISTORICAL_NATIVE_ERASE_OWN_USER_NATIVE '+JSON.stringify({...proof,clientEndResolved:true,pid:process.pid,parentPID:process.ppid,exe:process.execPath,cwd:process.cwd()}));
  `
  const args = ['--input-type=module', '-e', childSource]
  const receipt = { owner: 'atomic89-own-company-historical-native-erasure', parentPID: process.pid, pid: null, exe: process.execPath, cwd: backend,
    args, startedAt: new Date().toISOString(), ports: [], windowsHidden: true, forced: false, exited: false, closed: false,
    stdoutEOF: false, stderrEOF: false, overflow: false, errors: [], code: null, signal: null }
  const chunks = { stdout: [], stderr: [] }
  let bytes = 0
  const child = spawn(process.execPath, args, { cwd: backend, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PGAPPNAME: `atomic89-erase-${randomUUID()}`, TILI_DISPOSABLE_PG_PORT: selectedPort,
      DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl } })
  receipt.pid = child.pid ?? null
  const closed = new Promise(resolveClose => {
    child.on('error', error => receipt.errors.push({ source: 'process', message: error.message, code: error.code ?? null }))
    child.on('exit', (code, signal) => { receipt.exited = true; receipt.code = code; receipt.signal = signal })
    for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
      stream.on('data', chunk => { bytes += chunk.length; if (bytes > 4 * 1024 * 1024) receipt.overflow = true; else chunks[name].push(chunk) })
      stream.on('end', () => { receipt[name + 'EOF'] = true })
      stream.on('error', error => receipt.errors.push({ source: name, message: error.message, code: error.code ?? null }))
    }
    child.on('close', () => { receipt.closed = true; resolveClose() })
  })
  process.stdout.write(`ATOMIC89_HISTORICAL_NATIVE_ERASE_OWN_USER_STARTED ${JSON.stringify(receipt)}\n`)
  let timer
  try {
    const outcome = await Promise.race([closed.then(() => 'closed'), new Promise(resolveTimeout => {
      timer = setTimeout(() => resolveTimeout('timeout'), 60_000)
    })])
    assert.equal(outcome, 'closed', 'Own erasure child timeout; leave exact recorded PID for Root, never force/kill')
    assert(receipt.exited && receipt.closed && receipt.stdoutEOF && receipt.stderrEOF && !receipt.overflow)
    assert.equal(receipt.code, 0); assert.equal(receipt.signal, null); assert.deepEqual(receipt.errors, [])
    const stdout = Buffer.concat(chunks.stdout).toString('utf8')
    const lines = stdout.split(/\r?\n/).filter(line => line.startsWith('ATOMIC89_HISTORICAL_NATIVE_ERASE_OWN_USER_NATIVE '))
    assert.equal(lines.length, 1)
    const proof = JSON.parse(lines[0].slice('ATOMIC89_HISTORICAL_NATIVE_ERASE_OWN_USER_NATIVE '.length))
    assert.equal(proof.companyId, companyId); assert.equal(proof.vendorId, expected.vendorId)
    assert.equal(proof.identity.oid, drillIdentity.oid); assert(proof.historicalSchema89NativeErasure && proof.actualEraseUser === false && proof.schema === 89 && proof.native94Absent && proof.commitObserved && proof.clientEndResolved)
    await safety()
    return proof
  } finally {
    clearTimeout(timer)
    receipt.endedAt = new Date().toISOString(); receipt.mayRemain = !receipt.closed
    for (const name of ['stdout', 'stderr']) {
      const raw = Buffer.concat(chunks[name])
      receipt[name] = { bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex'), raw: raw.toString('utf8') }
    }
    process.stdout.write(`ATOMIC89_HISTORICAL_NATIVE_ERASE_OWN_USER_COMPLETE ${JSON.stringify(receipt)}\n`)
  }
}

/** Historical schema92 test capsule only; current94 callers retain the real backend. */
async function withHistoricalMoveCancelRuntime(action, { sourceAdmissionOnly = false } = {}) {
  const hash = value => createHash('sha256').update(value).digest('hex').toUpperCase()
  const rejectEnvironment = () => {
    for (const key of Object.keys(process.env)) assert(!['NODE_OPTIONS','PGOPTIONS','NODE_PATH','TSX_TSCONFIG_PATH',
      'NODE_APP_INSTANCE','ALLOW_CONFIG_MUTATIONS','SUPPRESS_NO_CONFIG_WARNING'].includes(key.toUpperCase())
      && !key.toUpperCase().startsWith('DOTENV_') && !key.toUpperCase().startsWith('NODE_CONFIG'), 'Historical runtime rejects inherited override: ' + key)
  }
  const pins = [
    ['src/orders/event-moves.ts','40554B2718B7568F2E965852A1CB1B410AAC9FF2AA6FA67911B94E5A15AAD98C'],
    ['src/deals/book.ts','AACAF2361D6FD6C59140E75634B3BD6388D4AFB7C9E42E416FE4C4AE37761B69'],
    ['src/orders/context.ts','D132B741DCC7F43F3A18F0F26C96E0A850D4165CE0A9B1F17C52D6648D82EB7F'],
    ['src/auth/consent.ts','DE77885E4E83946EFF31CF4B6457707B303C0B91F81D0CBD02F92FD8F0308278'],
    ['test-support/additional-event-migration-drill.mjs','3EDCAD17A601C6DD1ADB0CAA12B91B69080DFF7A928A84B5BA86AE7C9CC73635'],
  ]
  const source = relative => readFileSync(resolve(backend, relative), 'utf8').replaceAll('\r\n', '\n')
  const extract = (text, name) => {
    const matches = [...text.matchAll(new RegExp('^export async function ' + name + '\\b[^]*?^}', 'gm'))]
    assert.equal(matches.length, 1); return matches[0][0]
  }
  const acl = [['src/deals/book.ts','lockBookingActor','09E9B3490E606B183D1CAE1D739453D9DB202D56413BDFE2B803E68B524A5AF0'],
    ['src/orders/context.ts','lockOrderWedding','62D64A47063FDB4841BEE46735BB13473D442674C39C709408A53C28FE846577'],
    ['src/orders/context.ts','lockOrderPrincipal','715D384B3E0AE9D59C1E966286E0056FCB2B8F8A0A880216C40B17134012C6F0'],
    ['src/auth/consent.ts','lockCurrentConsent','94895AEC362510CFF830B707E29AFF50F7817F20F3D752E62F5424A1AAB37394']]
  const admit = () => {
    rejectEnvironment(); assertReadOnlyDrillInputs()
    assert(isAbsolute(cli) && isAbsolute(migrationsDir)); assert.equal(resolve(cli), resolve(backend,'node_modules/node-pg-migrate/bin/node-pg-migrate.js'))
    assert.equal(hash(readFileSync(cli)), 'BC29ECFD409C134285649DD094450B46E2C67DE26BF837233571947346BD9739')
    for (const [path, pin] of pins) { const file = resolve(backend,path); assert(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink()); assert.equal(hash(readFileSync(file)), pin) }
    for (const [path, name, pin] of acl) assert.equal(hash(extract(source(path),name)), pin)
    let baseline = source('src/orders/event-moves.ts')
    for (const line of ["import { prepareLegacyCalendarScope } from '../resources/legacy-calendar-scope.js'\n",
      '  await prepareLegacyCalendarScope(client, { weddingIds: [input.weddingId], actor: input.actor })\n']) {
      assert.equal(baseline.split(line).length, 2); baseline = baseline.replace(line,'')
    }
    assert.equal(hash(baseline), 'A66E789F2FBF380D9E18FFE21A8CDD5A2F9698571B579774463D8FCE3F055EBD')
    return extract(baseline,'lockMoveCustomer')
  }
  const oldLock = admit()
  if (sourceAdmissionOnly) return
  const modules = resolve(backend,'node_modules')
  assert(!existsSync(resolve(modules,'config')), 'Optional config input must remain absent')
  const targetReal = realpathSync(modules)
  const base = repositoryCi ? process.env.RUNNER_TEMP
    : backend.replaceAll('\\', '/') === 'C:/Тили-тили/wt/wp11-manual-20261120/Тили-тили/backend'
      ? resolve(backend, '../../../../.unlazy')
    : backend.replaceAll('\\', '/') === 'C:/Тили-тили/wp04-full-audit22-fixes-20261104/Тили-тили/backend'
      ? resolve(backend,'../../../.unlazy/fix-full-audit22-20261104/tmp')
      : resolve(backend,'../../../.unlazy/wp04-calendar-consents-20261025')
  assert(base && isAbsolute(base)); const parent = resolve(base); assert.notEqual(parent,dirname(parent))
  const checkParents = () => {
    for (let path = parent;; path = dirname(path)) {
      const st = lstatSync(path); assert(st.isDirectory() && !st.isSymbolicLink())
      assert(!existsSync(resolve(path,'node_modules/config')) && !existsSync(resolve(path,'tsconfig.json')), 'Unexpected ancestor loader/config input')
      if (dirname(path) === path) break
    }
  }
  checkParents()
  const root = resolve(parent,'tili-historical-move-cancel-' + randomUUID()), link = resolve(root,'node_modules')
  assert.equal(dirname(root),parent); assert(!existsSync(root)); assert(drillIdentity)
  const expected = { name: DATABASE, oid: drillIdentity.oid, port: Number(selectedPort), journal: manifest.slice(0,92).map(x => x.name) }
  assert.equal(expected.journal.length,92); assert.equal(expected.journal.at(-1),'1763900000000_event_move_snapshot_operators')
  const url = relative => JSON.stringify(pathToFileURL(resolve(backend,relative)).href)
  const guard = String.raw`
export async function lockMoveCustomer(client: Queryable, input: MoveInput & { proposal: { id: string; digest: string } }): Promise<void> {
  for (const key of Object.keys(process.env)) assert(!['NODE_OPTIONS','PGOPTIONS','NODE_PATH','TSX_TSCONFIG_PATH',
    'NODE_APP_INSTANCE','ALLOW_CONFIG_MUTATIONS','SUPPRESS_NO_CONFIG_WARNING'].includes(key.toUpperCase())
    && !key.toUpperCase().startsWith('DOTENV_') && !key.toUpperCase().startsWith('NODE_CONFIG'), 'Historical runtime rejects override: ' + key)
  const i=(await client.query("select current_database() name,current_user principal,inet_server_port() port,host(inet_server_addr()) address,"+
    "d.oid::text oid,pg_get_userbyid(d.datdba) owner,to_regprocedure('public.legacy_calendar_bounds_prepare_scope(jsonb)')::text scope94,"+
    "to_regclass('public.legacy_calendar_bounds_versions')::text table94 from pg_database d where d.datname=current_database()")).rows[0]
  assert.equal(i.name,expected.name); assert.equal(i.oid,expected.oid); assert.equal(i.port,expected.port)
  assert.equal(i.owner,'codex_test'); assert.equal(i.principal,'codex_test'); assert(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(i.address))
  assert.equal(i.scope94,null); assert.equal(i.table94,null)
  assert.deepEqual((await client.query('select name from pgmigrations order by id')).rows.map(x=>x.name),expected.journal)
  assert.equal(input.actor.policyVersion,'synthetic-migration-91'); assert(input.proposal?.id && input.proposal.digest)
  await historicalLockMoveCustomer(client,input)
  const own=(await client.query("select w.owner_id,w.title,e.name,e.kind,e.date::text,e.time_zone,e.is_main from weddings w "+
    "join wedding_events e on e.wedding_id=w.id where w.id=$1 and e.id=$2 and exists(select 1 from event_move_proposals p "+
    "where p.id=$3 and p.wedding_id=w.id and p.event_id=e.id and p.created_by=$4 and p.session_id=$5 and p.policy_version=$6 and p.digest=$7)"+
    " and not exists(select 1 from event_move_effects x where x.proposal_id=$3)",
    [input.weddingId,input.eventId,input.proposal.id,input.actor.userId,input.actor.sessionId,input.actor.policyVersion,input.proposal.digest])).rows
  assert.deepEqual(own,[{owner_id:input.actor.userId,title:'Synthetic91 actual cancellation audit',name:'Synthetic additional day',
    kind:'second_day',date:'2029-08-23',time_zone:'Europe/Moscow',is_main:false}])
  console.log('HISTORICAL93_MOVE_CANCEL_PREFIX '+JSON.stringify({historicalPrefix:93,schema:92,currentCancelBody:true,fullCurrent94Protocol:false}))
}
`
  const wrapper = ['import assert from "node:assert/strict";',
    'import type { Queryable } from '+url('src/plugins/db.ts')+';',
    'import type { MoveInput } from '+url('src/orders/event-moves.ts')+';',
    'import { lockOrderWedding } from '+url('src/orders/context.ts')+';',
    'import { lockBookingActor } from '+url('src/deals/book.ts')+';',
    'import { notFound } from '+url('src/errors.ts')+';',
    'export { cancelEventMove } from '+url('src/orders/event-moves.ts')+';',
    'const expected = '+JSON.stringify(expected)+';',guard,
    oldLock.replace('export async function lockMoveCustomer','async function historicalLockMoveCustomer'),''].join('\n')
  const files = [['package.json','{"private":true,"type":"module"}\n'],['src/orders/event-moves.ts',wrapper]]
  const owner = { owner:'calendar371-historical-cancel',mainPID:process.pid,exe:process.execPath,at:new Date().toISOString(),root,
    purpose:'temporary historical93 prefix on actual92; current cancellation body',sourceBase:'748a3da270dd46a2269d37b2bf7592902df2266a',
    modules,targetReal,pins,acl,files:files.map(([path,text])=>({path,sha256:hash(text),bytes:Buffer.byteLength(text),base64:Buffer.from(text).toString('base64')})) }
  process.stdout.write('HISTORICAL_CANCEL_REGISTER_BEFORE_CREATE '+JSON.stringify(owner)+'\n')
  let created=false, returned=false, linkText
  const check = () => {
    checkParents()
    for (const path of [root,resolve(root,'src'),resolve(root,'src/orders')]) assert(lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink())
    assert.deepEqual(readdirSync(root).sort(),['node_modules','package.json','src']); assert.deepEqual(readdirSync(resolve(root,'src')),['orders'])
    assert.deepEqual(readdirSync(resolve(root,'src/orders')),['event-moves.ts'])
    assert(lstatSync(link).isSymbolicLink()); assert.equal(readlinkSync(link),linkText); assert.equal(realpathSync(link),targetReal); assert.equal(realpathSync(modules),targetReal)
    for (const [path,text] of files) { const file=resolve(root,path); assert(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink()); assert.equal(hash(readFileSync(file)),hash(text)) }
    assert(!existsSync(resolve(modules,'config'))); assert.equal(admit(),oldLock)
  }
  try {
    mkdirSync(root); created=true; mkdirSync(resolve(root,'src')); mkdirSync(resolve(root,'src/orders'))
    for (const [path,text] of files) writeFileSync(resolve(root,path),text,{flag:'wx'})
    symlinkSync(modules,link,'junction'); linkText=readlinkSync(link); check()
    process.stdout.write('HISTORICAL_CANCEL_CREATED '+JSON.stringify({root,linkText,targetReal,created:true})+'\n')
    const result=await action(root); returned=true; check()
    // Pinned old helper returns only after BOTH natural child closes and stdout/stderr EOF; any throw retains everything.
    if (process.platform === 'win32') rmdirSync(link); else unlinkSync(link)
    assert(!existsSync(link)); assert.equal(realpathSync(modules),targetReal)
    for (const [path] of files) unlinkSync(resolve(root,path))
    rmdirSync(resolve(root,'src/orders')); rmdirSync(resolve(root,'src')); rmdirSync(root); assert(!existsSync(root))
    process.stdout.write('HISTORICAL_CANCEL_CLEANED '+JSON.stringify({root,helperReturned:true,nativeChildrenClosedByPinnedSuccess:true,rootAbsent:true})+'\n')
    return result
  } catch (error) {
    process.stdout.write('HISTORICAL_CANCEL_RETAINED '+JSON.stringify({owner,created,helperReturned:returned,cleanupComplete:false,reason:'failure; Root owns exact PID and remaining-path cleanup'})+'\n')
    throw error
  }
}

async function eraseCurrentVendorFixture() {
  const original = await snapshot(), f = await fixture(true, '+1777000000'), assignment = randomUUID()
  await write("update deal_orders set source='structured',brief_category_id='photo',brief='{}' where deal_id=$1", [f.deal])
  await write(`insert into order_assignments(id,wedding_id,deal_id,slot_id,program_event_id,source,label,created_by)
    values($1,$2,$3,$4,$5,'structured','Synthetic erase fixture work',$6)`, [assignment, f.wedding, f.deal, f.slot, f.mainEvent, f.owner])
  const person = randomUUID(), capacity = randomUUID()
  await write(`insert into vendor_resources(id,vendor_id,kind,label,person_user_id,conflict_identity,created_by)
    values($1,$2,'person','Synthetic owner person',$3,$3,$3)`, [person, f.vendor, f.vendorOwner])
  await write(`insert into vendor_resources(id,vendor_id,kind,label,capacity_unit,conflict_identity,created_by)
    values($1,$2,'capacity','Synthetic erase capacity','bouquets',$1,$3)`, [capacity, f.vendor, f.vendorOwner])
  await write(`insert into resource_capacity_windows(id,resource_id,starts_at,ends_at,capacity,used,created_by)
    values($1,$2,'2027-06-14T08:00:00Z','2027-06-14T12:00:00Z',100,0,$3)`, [randomUUID(), capacity, f.vendorOwner])
  const plan = await planFixture(f, assignment, false), terms = await planTermsFixture(f, plan, false)
  const before = await erasePreservedFacts(f)
  await safety()
  // The child imports actual isolated application code; it neither starts a
  // worker/server nor constructs Redis/queue/provider clients. Its only write
  // is actual eraseUser in this brand-new fenced drill database. That function's
  // global stale-idempotency prune is permitted only in this isolated namespace.
  const child = `
    import assert from 'node:assert/strict';
    import pg from 'pg';
    import { eraseUser } from './src/jobs/index.ts';
    import { readResourcePlanSource } from './src/orders/resource-plan.ts';
    const allowed=${JSON.stringify(DATABASES)}, expected=${JSON.stringify(DATABASE)}, port=${JSON.stringify(selectedPort)}, f=${JSON.stringify(f)};
    assert(['55432','15432'].includes(port)); assert.equal(process.env.TILI_DISPOSABLE_PG_PORT,port);
    assert.equal(process.cwd().replaceAll('\\\\','/'),${JSON.stringify(backend.replaceAll('\\', '/'))});
    const u=new URL(process.env.DATABASE_URL);
    assert(['postgres:','postgresql:'].includes(u.protocol)); assert(['127.0.0.1','localhost','[::1]'].includes(u.hostname));
    assert.equal(u.port,port); assert.equal(u.username,'codex_test'); assert.equal(u.password,''); assert.equal(u.search,''); assert.equal(u.hash,'');
    assert(allowed.includes(decodeURIComponent(u.pathname.slice(1)))); assert.equal(decodeURIComponent(u.pathname.slice(1)),expected);
    assert.equal(new URL(process.env.TEST_DATABASE_URL).href,u.href);
    const c=new pg.Client({connectionString:u.href,statement_timeout:20000,connectionTimeoutMillis:5000}); await c.connect();
    try {
      const i=(await c.query('select current_database() as name,current_user as principal,host(inet_server_addr()) as address,inet_server_port() as port')).rows[0];
      assert.equal(i.name,expected); assert.equal(i.principal,'codex_test'); assert.equal(i.port,Number(port)); assert(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(i.address));
      await c.query('begin');
      const before=await readResourcePlanSource(c,{weddingId:f.wedding,dealId:f.deal,vendorId:f.vendor}); assert.equal(before.source,'current'); assert(before.plan);
      await eraseUser(c,f.vendorOwner); await c.query('set constraints all immediate'); await c.query('commit');
      await c.query('begin');
      const after=await readResourcePlanSource(c,{weddingId:f.wedding,dealId:f.deal,vendorId:null});
      assert.equal(after.source,'unavailable'); assert.deepEqual(after.plan,before.plan); await c.query('rollback');
      console.log('ACTUAL_ERASE_USER_CURRENT_VENDOR_PRESERVED_PLAN_UNAVAILABLE');
    } catch(e) { await c.query('rollback'); throw e; } finally { await c.end(); }
  `
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', child],
    { cwd: backend, env: { ...process.env, TILI_DISPOSABLE_PG_PORT: selectedPort, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl }, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 })
  assert(!result.error, 'Child process failure is not erasure evidence')
  assert.equal(result.status, 0, `Actual eraseUser child failed:\n${result.stdout || ''}${result.stderr || ''}`)
  assert(result.stdout.includes('ACTUAL_ERASE_USER_CURRENT_VENDOR_PRESERVED_PLAN_UNAVAILABLE'))
  console.log(result.stdout.trim())
  assert.deepEqual(await erasePreservedFacts(f), before, 'Additional fixture money/order/program/private-plan/terms bytes and counters must survive actual current-vendor erasure')
  assert.equal((await db.query('select 1 from users where id=$1', [f.vendorOwner])).rowCount, 0)
  assert.equal((await db.query('select 1 from vendors where id=$1', [f.vendor])).rowCount, 0)
  assert.deepEqual((await db.query('select vendor_id,external_name from deals where id=$1', [f.deal])).rows[0], { vendor_id: null, external_name: 'Удалённый подрядчик' })
  assert.equal((await db.query('select created_by from deal_resource_plan_versions where id=$1', [plan.plan])).rows[0].created_by, null)
  assert.equal((await db.query('select published_by from deal_terms_versions where id=$1', [terms])).rows[0].published_by, null)
  assert.deepEqual((await db.query('select party,user_id,session_id from deal_terms_receipts where terms_id=$1 order by party', [terms])).rows,
    [{ party: 'customer', user_id: f.owner, session_id: null }, { party: 'performer', user_id: null, session_id: null }], 'Only erased principal/session references are detached; receipt history remains')
  assert.equal((await db.query('select 1 from vendor_resources where vendor_id=$1', [f.vendor])).rowCount, 0)
  assert.deepEqual((await db.query('select vendor_id,person_user_id,created_by from vendor_resources where id=$1', [person])).rows[0], { vendor_id: null, person_user_id: null, created_by: null })
  // Inherited 176220 deliberately cascades this erased performer's program
  // acknowledgment; timeline and external acknowledgment remain intact.
  assert.equal((await db.query('select 1 from vendor_program_acknowledgments where wedding_id=$1', [f.wedding])).rowCount, 0)
  const after = await snapshot()
  assert.deepEqual(after.schema, original.schema)
  for (const [table, retained] of Object.entries(original.data)) {
    const remaining = after.data[table].map(canonicalFixture)
    for (const row of retained) { const index = remaining.indexOf(canonicalFixture(row)); assert(index >= 0, `Actual erase must not alter retained original ${table} history`); remaining.splice(index, 1) }
  }
  console.log('Actual current-vendor account erasure preserved additional financial/program/plan/schema2-terms history, detached company/creator, kept source explicitly unavailable; original inherited fixture unchanged')
}

async function erasePreservedFacts(f) {
  const facts = {}
  for (const table of ['payments', 'timeline_events', 'timeline_assignments', 'budget_items', 'external_program_acknowledgments', 'order_assignments', 'order_parts', 'deal_orders']) {
    const predicate = table === 'payments' ? 'deal_id=$1' : 'wedding_id=$1'
    facts[table] = (await db.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]') as value from (select * from ${quote(table)} where ${predicate}) t`, [table === 'payments' ? f.deal : f.wedding])).rows[0].value
  }
  for (const [table, removed] of [['deal_resource_plan_versions', 'created_by'], ['deal_terms_versions', 'published_by']]) {
    facts[table] = (await db.query(`select coalesce(jsonb_agg(to_jsonb(t)-$2::text order by to_jsonb(t)::text),'[]') as value from ${quote(table)} t where wedding_id=$1`, [f.wedding, removed])).rows[0].value
  }
  facts.receipts = (await db.query(`select id,wedding_id,deal_id,terms_id,party,digest,accepted_at from deal_terms_receipts where wedding_id=$1 order by id`, [f.wedding])).rows
  facts.deal = (await db.query(`select id,wedding_id,slot_id,state,price::text,currency,package_title_snapshot,package_includes_snapshot from deals where id=$1`, [f.deal])).rows[0]
  facts.capacity = (await db.query(`select w.id,w.resource_id,w.starts_at,w.ends_at,w.capacity,w.used,w.version::text from resource_capacity_windows w join vendor_resources r on r.id=w.resource_id where r.id in
    (select (line->>'resourceId')::uuid from deal_resource_plan_versions p cross join lateral jsonb_array_elements(p.private_snapshot->'lines') line where p.deal_id=$1) order by w.id`, [f.deal])).rows
  return facts
}

/**
 * T012 (1763700000000_event_rsvp_deadlines): deadline CHECK on wedding_events,
 * extended event_guest_participation.source enum, and the new event_rsvp_requests
 * table (pending-partial-unique index, state/decided_at CHECK, immutability
 * trigger). Synthetic SQL fixture only; it proves schema invariants, not a
 * real guest answer or couple decision.
 */
async function eventRsvpDeadlineFixture(f) {
  await expectSqlRefusal('t012', 'rsvp deadline requires a non-main event', 'update wedding_events set rsvp_deadline=$2 where id=$1', [f.mainEvent, '2027-06-10'], '23514')
  await expectSqlRefusal('t012', 'rsvp deadline requires a known time zone', 'update wedding_events set time_zone=null,rsvp_deadline=$2 where id=$1', [f.secondEvent, '2027-06-10'], '23514')
  // P2-4: deadline cannot be later than the event's own date (secondEvent's date is 2027-06-15).
  await expectSqlRefusal('t012', 'rsvp deadline cannot be later than the event date', 'update wedding_events set rsvp_deadline=$2 where id=$1', [f.secondEvent, '2027-06-20'], '23514')
  await write('update wedding_events set rsvp_deadline=$2 where id=$1', [f.secondEvent, '2027-06-10'])
  await expectSqlRefusal('t012', 'clearing the zone while a deadline stands is refused', 'update wedding_events set time_zone=null where id=$1', [f.secondEvent], '23514')

  const guest = f.guestYes
  const party = (await db.query('select party_id from guests where id=$1', [guest])).rows[0].party_id
  const foreignParty = (await db.query('select party_id from guests where id=$1', [f.guestNo])).rows[0].party_id
  await expectSqlRefusal('t012', 'participation source is still a closed enum', "update event_guest_participation set source='invented' where program_event_id=$1 and guest_id=$2", [f.mainEvent, guest], '23514')
  await write(`insert into event_guest_participation(wedding_id,program_event_id,guest_id,status,source,actor_user_id)
    values($1,$2,$3,'attending','organizer_correction',$4)
    on conflict(program_event_id,guest_id) do update set status=excluded.status,source=excluded.source,actor_user_id=excluded.actor_user_id,version=event_guest_participation.version+1`,
  [f.wedding, f.secondEvent, guest, f.owner])
  assert.equal((await db.query('select source from event_guest_participation where program_event_id=$1 and guest_id=$2', [f.secondEvent, guest])).rows[0].source, 'organizer_correction')

  const request = randomUUID()
  await expectSqlRefusal('t012', 'a pending request requires a null decision time',
    'insert into event_rsvp_requests(id,wedding_id,program_event_id,guest_id,party_id,requested_status,state,decided_at,idempotency_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [randomUUID(), f.wedding, f.secondEvent, guest, party, 'attending', 'pending', '2026-09-30T12:00:00Z', randomUUID()], '23514')
  // P3-9: party_id must be the GUEST's own party — guest is in `party`, not `foreignParty`
  // (guestNo's own, separate, single-person party). Two independent FKs would both be
  // individually satisfiable here; only the composite FK on (guest_id,party_id) catches it.
  await expectSqlRefusal('t012', 'event_rsvp_requests.party_id must match the guest\'s actual party',
    'insert into event_rsvp_requests(id,wedding_id,program_event_id,guest_id,party_id,requested_status,idempotency_key) values($1,$2,$3,$4,$5,$6,$7)',
    [randomUUID(), f.wedding, f.secondEvent, guest, foreignParty, 'attending', randomUUID()], '23503')
  await write('insert into event_rsvp_requests(id,wedding_id,program_event_id,guest_id,party_id,requested_status,idempotency_key) values($1,$2,$3,$4,$5,$6,$7)',
    [request, f.wedding, f.secondEvent, guest, party, 'declined', randomUUID()])
  await expectSqlRefusal('t012', 'only one pending request per person/event',
    'insert into event_rsvp_requests(id,wedding_id,program_event_id,guest_id,party_id,requested_status,idempotency_key) values($1,$2,$3,$4,$5,$6,$7)',
    [randomUUID(), f.wedding, f.secondEvent, guest, party, 'attending', randomUUID()], '23505')
  await expectSqlRefusal('t012', 'request identity is immutable', 'update event_rsvp_requests set requested_status=$2 where id=$1', [request, 'attending'], '23514', 'event rsvp request identity is immutable')
  await write("update event_rsvp_requests set state='accepted',decided_at=clock_timestamp(),decided_by=$2,version=version+1 where id=$1", [request, f.owner])
  await expectSqlRefusal('t012', 'a decided request cannot go back to pending without a decision time', "update event_rsvp_requests set state='pending' where id=$1", [request], '23514')
  // P3-9: resetting decided_at ALONGSIDE state keeps the pre-existing (state,decided_at)
  // CHECK satisfied — only the dedicated state-immutability clause in the trigger catches this.
  await expectSqlRefusal('t012', 'a decided request cannot go back to pending even with decided_at reset together',
    "update event_rsvp_requests set state='pending',decided_at=null where id=$1", [request], '23514', 'event rsvp request identity is immutable')
  await expectSqlRefusal('t012', 'a decided request cannot flip to the other decision either',
    "update event_rsvp_requests set state='rejected' where id=$1", [request], '23514', 'event rsvp request identity is immutable')
  // P1-1: DELETE is deliberately unguarded now (only UPDATE immutability remains) — the old
  // BEFORE DELETE guard also fired for ordinary ON DELETE CASCADE from guest/party/event/wedding
  // deletion and broke those (500). Prove a (disposable, separate) row can actually be removed
  // directly; `request` itself is left alone so it still exists for the down-guard check below.
  const disposable = randomUUID()
  await write('insert into event_rsvp_requests(id,wedding_id,program_event_id,guest_id,party_id,requested_status,idempotency_key) values($1,$2,$3,$4,$5,$6,$7)',
    [disposable, f.wedding, f.secondEvent, guest, party, 'attending', randomUUID()])
  await write('delete from event_rsvp_requests where id=$1', [disposable])
  assert.equal((await db.query('select count(*)::int as n from event_rsvp_requests where id=$1', [disposable])).rows[0].n, 0,
    'event_rsvp_requests rows must be deletable now that only UPDATE is guarded (P1-1)')

  await expectAtomicRefusal('Refusing rollback with event RSVP deadlines, requests or organizer corrections', 1763700000000)
  console.log(`T012 checks passed: ${t012NegativeCount} actual SQL refusals plus one guarded CLI down; schema-level deadline/source/request invariants hold — synthetic fixture only, not a real guest answer or couple decision`)
}

/** Actual populated 370 -> 380 upgrade; independent SQL fixtures and refusals.
 * All captured facts are synthetic history, never consent or finite occupancy. */
async function inventoryForwardFixture(f) {
  assert.equal((await db.query("select to_regclass('legacy_calendar_sources') t")).rows[0].t, null)
  const foreign = await fixture(false, '+1555000930')
  const extra = {}
  for (const [label, state] of [['shared', 'booked'], ['doneOther', 'done'], ['doneLedgerless', 'done'], ['negotiation', 'negotiating'], ['cancelled', 'cancelled']]) {
    const slot = randomUUID(), deal = randomUUID(); extra[label] = deal
    await write("insert into slots(id,wedding_id,category_id,label) values($1,$2,'photo',$3)", [slot, f.wedding, `Synthetic inventory ${label}`])
    await write(`insert into deals(id,wedding_id,slot_id,vendor_id,state,price,negotiating_until)
      values($1,$2,$3,$4,$5,987654321,case when $5='negotiating' then clock_timestamp()+interval '10 days' else null end)`, [deal, f.wedding, slot, f.vendor, state])
    await write('update slots set deal_id=$2 where id=$1', [slot, deal])
  }
  await write(`insert into vendor_busy_dates(vendor_id,date,source,deal_id,created_at) values
    ($1,'2031-02-02','deal',$2,'2026-10-01T01:02:03.123456Z'),
    ($1,'2031-02-03','manual',null,'2026-10-01T01:02:03.234567Z'),
    ($1,'2031-02-04','deal',null,'2026-10-01T01:02:03.345678Z'),
    ($1,'2031-02-05','deal',$3,'2026-10-01T01:02:03.456789Z'),
    ($1,'2031-02-06','deal',$4,'2026-10-01T01:02:03.567890Z')`, [f.vendor, extra.doneOther, foreign.deal, extra.cancelled])
  const before = await snapshot(), layout = {}
  for (const table of Object.keys(before.data)) layout[table] = await columns(table)
  const expectedDays = (await db.query(`select vendor_id,date::text,case when source='manual' then 'manual_day'
    when deal_id is null then 'orphan_day' else 'app_day' end kind from vendor_busy_dates order by vendor_id,date`)).rows
  const expectedRoots = (await db.query(`select d.id,case when d.state='negotiating' then 'live_negotiation' else 'app_root' end kind
    from deals d where d.vendor_id is not null and (d.state='negotiating' or (d.state in ('booked','paid_deposit','done')
      and not exists(select 1 from deal_resource_commitments c where c.deal_id=d.id and c.revision>0))) order by d.id`)).rows
  await migrate('up', PRE_RECOVERY)
  for (const [table, data] of Object.entries(before.data)) {
    if (table !== 'pgmigrations') assert.deepEqual(await rows(table, layout[table]), data, `380 must preserve every inherited ${table} value`)
  }
  assert.deepEqual((await db.query(`select b.vendor_id,b.date::text,s.kind from vendor_busy_dates b
    join legacy_calendar_sources s on s.day_id=b.id order by b.vendor_id,b.date`)).rows, expectedDays, 'Backfill must discover every day exactly once with its actual class')
  assert.deepEqual((await db.query('select root_deal_id as id,kind from legacy_calendar_sources where root_deal_id is not null order by root_deal_id')).rows,
    expectedRoots, 'Backfill must include all ledgerless committed roots and negotiations without inventing a reservation')
  const evidence = (await db.query(`select s.id,s.kind,s.origin,v.id as version,v.canonical,v.digest,h.revision::text,
    v.capture_kind,v.captured_by,legacy_calendar_inventory_material(s)::text current_material,
    (select count(*)::int from legacy_calendar_version_holders vh where vh.version_id=v.id) holder_count
    from legacy_calendar_sources s join legacy_calendar_heads h on h.source_id=s.id
    join legacy_calendar_versions v on v.id=h.current_version_id order by s.id`)).rows
  assert.equal(evidence.length, expectedDays.length + expectedRoots.length)
  for (const row of evidence) {
    assert.equal(row.revision, '1'); assert.equal(row.capture_kind, 'migration_backfill'); assert.equal(row.captured_by, null)
    assert.equal(row.canonical, row.current_material)
    assert.equal(row.digest, createHash('sha256').update(row.canonical, 'utf8').digest('hex'))
    assert.equal(row.holder_count, JSON.parse(row.canonical).holders.length)
  }
  const shared = (await db.query(`select s.id,v.id as version,v.canonical,v.digest,b.id as day_id,b.source_revision::text
    from legacy_calendar_sources s join vendor_busy_dates b on b.id=s.day_id
    join legacy_calendar_heads h on h.source_id=s.id join legacy_calendar_versions v on v.id=h.current_version_id
    where b.vendor_id=$1 and b.date='2027-06-14' and s.kind='app_day'`, [f.vendor])).rows[0]
  assert(shared)
  const group = JSON.parse(shared.canonical).holders.map(h => h.dealId)
  assert(group.includes(f.deal)); assert(group.includes(extra.shared)); assert(group.includes(extra.doneLedgerless))
  assert(!group.includes(extra.doneOther), 'Done root holding its own other day is excluded from the shared day')
  assert(group.every(id => ![extra.negotiation, extra.cancelled, foreign.deal].includes(id)))
  const classes = (await db.query(`select s.kind,b.date::text,legacy_calendar_inventory_material(s) mat
    from legacy_calendar_sources s join vendor_busy_dates b on b.id=s.day_id
    where b.vendor_id=$1 and b.date between '2031-02-03' and '2031-02-06' order by b.date`, [f.vendor])).rows
  assert.deepEqual(classes.map(r => [r.kind, r.mat.completeness, r.mat.reason, r.mat.holders.length]),
    [['manual_day', 'complete', null, 0], ['orphan_day', 'unknown', 'orphan', 0], ['app_day', 'unknown', 'mixed_scope', 0], ['app_day', 'unknown', 'mixed_scope', 0]])
  const bytes = await rows('legacy_calendar_versions')
  await write('begin')
  try {
    await write("set local timezone='Pacific/Auckland'"); await write("set local datestyle='SQL, DMY'")
    for (const row of evidence) assert.equal((await db.query('select legacy_calendar_inventory_material(s)::text canonical from legacy_calendar_sources s where id=$1', [row.id])).rows[0].canonical, row.canonical)
  } finally { await db.query('rollback') }
  assert.deepEqual(await rows('legacy_calendar_versions'), bytes, 'Session formatting cannot alter canonical bytes')
  const repeated = await snapshot(); await migrate('up', PRE_RECOVERY)
  assert.deepEqual(await snapshot(), repeated, 'Populated repeat must be an exact no-op')
  const unchanged = await snapshot()
  assert.deepEqual((await write("select * from legacy_calendar_append_version($1,$2,'owner_capture')", [shared.id, f.vendorOwner])).rows[0],
    { version_id: shared.version, revision: '1', created: false })
  assert.deepEqual(await snapshot(), unchanged, 'Identical capture neither adds evidence nor changes a head')

  const nextVersion = `insert into legacy_calendar_versions(id,source_id,revision,previous_version_id,canonical,digest,capture_kind,captured_by)
    select $1,s.id,h.revision+1,h.current_version_id,m.canonical,encode(sha256(convert_to(m.canonical,'UTF8')),'hex'),'owner_capture',$3
    from legacy_calendar_sources s join legacy_calendar_heads h on h.source_id=s.id
    cross join lateral (select legacy_calendar_inventory_material(s)::text canonical) m where s.id=$2`
  const refuse = (label, sql, values, message, atCommit = false) => expectSqlRefusal('inventory', label, sql, values, '23514', message, atCommit)
  await refuse('immutable source', 'update legacy_calendar_sources set discovered_by=discovered_by where id=$1', [shared.id], 'source is immutable')
  await refuse('history cannot be deleted while parent lives', 'delete from legacy_calendar_sources where id=$1', [shared.id], 'can only be erased')
  await refuse('source must match actual origin', `insert into legacy_calendar_sources(kind,vendor_id,wedding_id,day_id,origin,discovered_by)
    values('app_day',$1,$2,$3,'{}','writer')`, [f.vendor, f.wedding, shared.day_id], 'actual operational origin')
  for (const [kind, state] of [['app_root', 'booked'], ['live_negotiation', 'negotiating']]) {
    await refuse(`${kind} cannot attach an external root to a company`, async () => {
      const slot = randomUUID(), deal = randomUUID(), source = randomUUID()
      await write("insert into slots(id,wedding_id,category_id,label) values($1,$2,'host','Synthetic external inventory refusal')", [slot, f.wedding])
      await write("insert into deals(id,wedding_id,slot_id,external_name,state,price) values($1,$2,$3,'Synthetic external contractor',$4,12345)", [deal, f.wedding, slot, state])
      await write(`insert into legacy_calendar_sources(id,kind,vendor_id,wedding_id,root_deal_id,origin,discovered_by)
        values($1,$2,$3,$4,$5,legacy_calendar_origin($2,null,$5),'writer')`, [source, kind, f.vendor, f.wedding, deal])
      await write('insert into legacy_calendar_heads(source_id) values($1)', [source])
    }, [], 'actual operational origin')
  }
  await refuse('exact next version', `insert into legacy_calendar_versions(source_id,revision,canonical,digest,capture_kind)
    values($1,9,'{}',encode(sha256(convert_to('{}','UTF8')),'hex'),'owner_capture')`, [shared.id], 'next exact head revision')
  await refuse('canonical must equal current material', `insert into legacy_calendar_versions(source_id,revision,canonical,digest,capture_kind)
    values($1,2,'{}',encode(sha256(convert_to('{}','UTF8')),'hex'),'owner_capture')`, [shared.id], 'equal current material')
  await refuse('capture author is current owner', nextVersion, [randomUUID(), shared.id, f.owner], 'current company owner')
  await refuse('immutable captured evidence', 'update legacy_calendar_versions set canonical=canonical where id=$1', [shared.version], 'evidence is immutable')
  await refuse('holder equals captured material', `insert into legacy_calendar_version_holders(source_id,version_id,wedding_id,deal_id,snapshot,fingerprint)
    values($1,$2,$3,$4,'{}',encode(sha256(convert_to('{}','UTF8')),'hex'))`, [shared.id, shared.version, f.wedding, randomUUID()], 'match captured material')
  await refuse('immutable holder', 'update legacy_calendar_version_holders set snapshot=snapshot where version_id=$1', [shared.version], 'evidence is immutable')
  await refuse('head cannot skip revisions', 'update legacy_calendar_heads set revision=99 where source_id=$1', [shared.id], 'advance by one exact revision')
  await refuse('orphan subsequent version fails COMMIT', nextVersion, [randomUUID(), shared.id, f.vendorOwner], 'orphan inventory version', true)
  await refuse('day identity is immutable', "update vendor_busy_dates set date=date+1 where id=$1", [shared.day_id], 'day identity is immutable')
  await refuse('revision is maintained by database', 'update vendor_busy_dates set source_revision=99 where id=$1', [shared.day_id], 'revision is maintained')
  await refuse('old operational identity cannot be reused', "insert into vendor_busy_dates(id,vendor_id,date,source) values($1,$2,'2031-02-07','manual')", [shared.day_id, f.vendor], 'identity cannot be reused')
  await refuse('first orphan version at zero head fails COMMIT', async () => {
    const day = (await write("insert into vendor_busy_dates(vendor_id,date,source) values($1,'2031-02-07','manual') returning id", [f.vendor])).rows[0].id
    const source = (await db.query('select id from legacy_calendar_sources where day_id=$1', [day])).rows[0].id
    await write(nextVersion, [randomUUID(), source, f.vendorOwner])
  }, [], 'orphan inventory version', true)
  await refuse('incomplete intermediate version fails COMMIT', async () => {
    const next = randomUUID()
    await write(nextVersion, [next, shared.id, f.vendorOwner])
    await write('update legacy_calendar_heads set revision=2,current_version_id=$2 where source_id=$1', [shared.id, next])
    await write('update deals set price=price+1 where id=$1', [f.deal])
    await write("select * from legacy_calendar_append_version($1,$2,'owner_capture')", [shared.id, f.vendorOwner])
  }, [], 'version holders incomplete', true)
  assert.equal(inventoryNegativeCount, 18, 'All independent inventory SQL refusals must execute')
  await expectAtomicRefusal('legacy calendar inventory evidence exists; use a preserving forward migration', '1763800000000_legacy_calendar_sources', true)

  // Runtime identity/revision and lifecycle probes stay rollback-contained.
  const lifecycleBefore = await snapshot()
  await write('begin')
  try {
    const dayBefore = (await db.query('select * from vendor_busy_dates where id=$1', [shared.day_id])).rows[0]
    await write('update vendor_busy_dates set deal_id=deal_id where id=$1', [shared.day_id])
    assert.deepEqual((await db.query('select * from vendor_busy_dates where id=$1', [shared.day_id])).rows[0], dayBefore)
    await write('update vendor_busy_dates set deal_id=$2 where id=$1', [shared.day_id, extra.shared])
    assert.equal((await db.query('select source_revision::text r from vendor_busy_dates where id=$1', [shared.day_id])).rows[0].r, '2')
    await write('delete from vendor_busy_dates where id=$1', [shared.day_id])
    const replacement = (await write("insert into vendor_busy_dates(vendor_id,date,source,deal_id) values($1,'2027-06-14','deal',$2) returning id", [f.vendor, f.deal])).rows[0].id
    assert.notEqual(replacement, shared.day_id)
    assert.equal((await db.query('select canonical from legacy_calendar_versions where id=$1', [shared.version])).rows[0].canonical, shared.canonical)
    assert.equal((await db.query('select legacy_calendar_present(s) present from legacy_calendar_sources s where id=$1', [shared.id])).rows[0].present, false)
    assert.equal((await db.query('select h.revision::text r from legacy_calendar_heads h join legacy_calendar_sources s on s.id=h.source_id where s.day_id=$1', [replacement])).rows[0].r, '0')
    // Whole-wedding cascade may erase its app history, retaining the company's
    // manual/orphan histories and all other weddings' immutable snapshots.
    const retainedSources = (await db.query('select id from legacy_calendar_sources where wedding_id is distinct from $1', [f.wedding])).rows.map(r => r.id)
    await write('delete from weddings where id=$1', [f.wedding])
    assert.equal((await db.query('select 1 from legacy_calendar_sources where wedding_id=$1', [f.wedding])).rowCount, 0)
    assert.equal((await db.query('select 1 from legacy_calendar_sources where id=any($1::uuid[])', [retainedSources])).rowCount, retainedSources.length)
    assert.equal((await db.query('select 1 from legacy_calendar_sources where company_id=$1 and kind in (\'manual_day\',\'orphan_day\')', [f.vendor])).rowCount > 0, true)
    await write('set constraints all immediate')
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), lifecycleBefore, 'Rollback-contained lifecycle must preserve every original fact')
  console.log(`Inventory checks passed: ${inventoryNegativeCount} actual SQL refusals plus one exact guarded CLI down; complete backfill/shared holders/unknown sources/canonical bytes/runtime identity/cascades preserved`)
  await recoveryForwardFixture(f, foreign)
}

async function recoveryForwardFixture(f, foreign) {
  // Reproduce a real populated 380 gap before applying the preserving fix.
  // This is synthetic history, not permission to infer bounds or consent.
  const prior = await fixture(false, '+1555000931')
  const day = (await db.query('select * from vendor_busy_dates where vendor_id=$1', [prior.vendor])).rows[0]
  const original = (await db.query("select id from legacy_calendar_sources where day_id=$1 and kind='app_day'", [day.id])).rows[0]
  await write("select * from legacy_calendar_append_version($1,$2,'owner_capture')", [original.id, prior.vendorOwner])
  await write('update vendor_busy_dates set deal_id=$2 where id=$1', [day.id, foreign.deal])
  await write('delete from weddings where id=$1', [prior.wedding])
  assert.equal((await db.query('select 1 from legacy_calendar_sources where day_id=$1', [day.id])).rowCount, 0, '380 gap must exist before the real forward migration')
  const operational = await rows('vendor_busy_dates'), before = await snapshot()
  await migrate('up', RECOVERY)
  const after = await snapshot()
  for (const [table, data] of Object.entries(before.data)) {
    if (table === 'pgmigrations') continue
    if (['legacy_calendar_sources', 'legacy_calendar_heads'].includes(table)) {
      assert.equal(after.data[table].length, data.length + 1, 'Only the missing day source/head can be appended')
      for (const old of data) assert(after.data[table].some(current => JSON.stringify(current) === JSON.stringify(old)), `381 changed an existing ${table} row`)
    } else assert.deepEqual(after.data[table], data, `381 changed inherited ${table} facts`)
  }
  const recovered = (await db.query(`select s.*,h.revision::text,h.current_version_id,legacy_calendar_inventory_material(s) material
    from legacy_calendar_sources s join legacy_calendar_heads h on h.source_id=s.id where s.day_id=$1 and s.kind='app_day'`, [day.id])).rows[0]
  assert(recovered); assert.notEqual(recovered.id, original.id)
  assert.equal(recovered.wedding_id, foreign.wedding); assert.equal(recovered.vendor_id, prior.vendor)
  assert.equal(recovered.company_id, null); assert.equal(recovered.discovered_by, 'writer')
  assert.equal(recovered.revision, '0'); assert.equal(recovered.current_version_id, null)
  assert.equal(recovered.material.completeness, 'unknown'); assert.equal(recovered.material.reason, 'mixed_scope')
  assert.deepEqual(recovered.material.holders, [])
  assert.deepEqual(await rows('vendor_busy_dates'), operational, 'Recovery cannot change the operational day or pointer revision')
  const repeated = await snapshot(); await migrate('up', RECOVERY)
  assert.deepEqual(await snapshot(), repeated, 'Repeated recovery up must be an exact no-op')
  await expectAtomicRefusal('legacy calendar inventory evidence exists; use a preserving forward migration', '1763810000000_legacy_calendar_day_recovery', true)

  // Exercise the installed trigger in both cascade directions while retaining
  // every prior row, immutable byte and schema/journal after ROLLBACK.
  const lifecycle = await snapshot()
  await write('begin')
  try {
    const source = (await db.query("select s.id,b.id as day_id from legacy_calendar_sources s join vendor_busy_dates b on b.id=s.day_id where s.kind='app_day' and s.wedding_id=$1 and b.deal_id=$2", [f.wedding, f.deal])).rows[0]
    assert(source)
    await write('update vendor_busy_dates set deal_id=$2 where id=$1', [source.day_id, foreign.deal])
    const retainedDay = (await db.query('select * from vendor_busy_dates where id=$1', [source.day_id])).rows[0]
    await write('delete from weddings where id=$1', [f.wedding])
    assert.deepEqual((await db.query('select * from vendor_busy_dates where id=$1', [source.day_id])).rows[0], retainedDay)
    const next = (await db.query("select s.id,s.wedding_id,h.revision::text from legacy_calendar_sources s join legacy_calendar_heads h on h.source_id=s.id where s.day_id=$1 and s.kind='app_day'", [source.day_id])).rows[0]
    assert(next); assert.notEqual(next.id, source.id); assert.equal(next.wedding_id, foreign.wedding); assert.equal(next.revision, '0')
    assert.equal((await db.query('select 1 from legacy_calendar_sources where wedding_id=$1', [f.wedding])).rowCount, 0)
    await write('delete from weddings where id=$1', [foreign.wedding])
    assert.equal((await db.query('select deal_id from vendor_busy_dates where id=$1', [source.day_id])).rows[0].deal_id, null)
    assert.equal((await db.query("select 1 from legacy_calendar_sources where day_id=$1 and kind='orphan_day' and company_id=$2", [source.day_id, f.vendor])).rowCount, 1)
    await write('set constraints all immediate')
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), lifecycle, 'Recovery and subsequent foreign wedding cascade must be rollback-contained')
  await recoveryManualRace(foreign, 'manual-first', '+1555000932')
  await recoveryManualRace(foreign, 'cascade-first', '+1555000933')
  console.log('Recovery checks passed: actual populated 380 gap repaired with new rev0 identity; every inherited row/history preserved; repeat no-op; installed cascade lifecycle and exact guarded 381 down verified')
}

async function recoveryManualRace(foreign, order, phone) {
  const own = await fixture(false, phone)
  const beforeSource = (await db.query("select id from legacy_calendar_sources where wedding_id=$1 and kind='app_day'", [own.wedding])).rows[0]
  await write('update vendor_busy_dates set deal_id=$2 where vendor_id=$1', [own.vendor, foreign.deal])
  const day = (await db.query('select * from vendor_busy_dates where vendor_id=$1', [own.vendor])).rows[0]
  const manual = new pg.Client({ connectionString: databaseUrl, statement_timeout: 9000, connectionTimeoutMillis: 5000 })
  const cascade = new pg.Client({ connectionString: databaseUrl, statement_timeout: 9000, connectionTimeoutMillis: 5000 })
  let completion, manualResult, cascadeResult
  const ownedConnectionPids = []
  try {
    await manual.connect(); await cascade.connect()
    const manualPid = (await manual.query('select pg_backend_pid() pid')).rows[0].pid
    const cascadePid = (await cascade.query('select pg_backend_pid() pid')).rows[0].pid
    ownedConnectionPids.push(await registerOwnedConnection(manual), await registerOwnedConnection(cascade))
    assert.deepEqual(ownedConnectionPids, [manualPid, cascadePid])
    await manual.query('begin'); await cascade.query('begin')
    await manual.query('select id from users where id=$1 for share', [own.vendorOwner])
    let held, waiting, pending
    if (order === 'manual-first') {
      await manual.query('select id from vendors where id=$1 for update', [own.vendor])
      pending = cascade.query('delete from weddings where id=$1', [own.wedding])
      held = manualPid; waiting = cascadePid
    } else {
      cascadeResult = await cascade.query('delete from weddings where id=$1', [own.wedding])
      pending = manual.query('select id from vendors where id=$1 for update', [own.vendor])
      held = cascadePid; waiting = manualPid
    }
    completion = Promise.allSettled([pending])
    const deadline = Date.now() + 5000
    let witness
    while (Date.now() < deadline) {
      const row = (await db.query('select pg_blocking_pids(pid) blockers,query from pg_stat_activity where pid=$1', [waiting])).rows[0]
      if (row?.blockers.includes(held)) { witness = row; break }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert(witness, `${order}: require an actual PostgreSQL wait, not a timing guess`)
    if (order === 'manual-first') {
      manualResult = await manual.query("insert into vendor_busy_dates(vendor_id,date,source) values($1,$2,'manual') on conflict(vendor_id,date) do nothing", [own.vendor, day.date])
      await manual.query('commit')
      cascadeResult = await pending; await cascade.query('commit')
    } else {
      await cascade.query('commit'); await pending
      manualResult = await manual.query("insert into vendor_busy_dates(vendor_id,date,source) values($1,$2,'manual') on conflict(vendor_id,date) do nothing", [own.vendor, day.date])
      await manual.query('commit')
    }
    assert.equal(manualResult.rowCount, 0); assert.equal(cascadeResult.rowCount, 1)
    assert.deepEqual((await db.query('select * from vendor_busy_dates where id=$1', [day.id])).rows[0], day)
    const recovered = (await db.query(`select s.id,s.wedding_id,h.revision::text,legacy_calendar_inventory_material(s) material
      from legacy_calendar_sources s join legacy_calendar_heads h on h.source_id=s.id where s.day_id=$1 and s.kind='app_day'`, [day.id])).rows[0]
    assert(recovered); assert.notEqual(recovered.id, beforeSource.id); assert.equal(recovered.wedding_id, foreign.wedding)
    assert.equal(recovered.revision, '0'); assert.equal(recovered.material.reason, 'mixed_scope'); assert.deepEqual(recovered.material.holders, [])
    console.log(`RECOVERY_MANUAL_CASCADE_PG_WAIT order=${order} holder=${held} waiter=${waiting} bothCommitted=true`)
  } finally {
    await Promise.allSettled([manual.query('rollback'), cascade.query('rollback')])
    if (completion) await completion
    await manual.end(); await cascade.end()
    for (const pid of ownedConnectionPids) ownedPids.delete(pid)
  }
}

// T023's native SQL witnesses supplement the registered HTTP/lifecycle suite.
// Old rows are created under actual 381: titles never infer semantic keys.
const PLANB_MIGRATION = '1763820000000_planb_system_template_keys'
const PLANB_KEYS = ['planb.vendor_arrival', 'planb.rings_passports', 'planb.venue_materials',
  'planb.weather_venue_backup', 'planb.timeline_buffer', 'planb.emergency_kit']
let planbNegativeCount = 0
function priorPlanbSchema(schema) {
  return { ...schema,
    relations: schema.relations.filter(row => row.relname !== 'tasks_system_template_scope_key'),
    columns: schema.columns.filter(row => !(row.table_schema === 'public' && row.table_name === 'tasks' && row.column_name === 'system_template_key')),
    columnMetadata: schema.columnMetadata.filter(row => !(row.relname === 'tasks' && row.attname === 'system_template_key')
      && !(row.relname === 'tasks_system_template_scope_key' && ['wedding_id', 'kind', 'system_template_key'].includes(row.attname)
        && row.attacl === null && row.comment === null)),
    constraints: schema.constraints.filter(row => !(row.table_name === 'tasks' && row.conname === 'tasks_system_template_key_shape')),
    indexes: schema.indexes.filter(row => !(row.tablename === 'tasks' && row.indexname === 'tasks_system_template_scope_key')),
    triggers: schema.triggers.filter(row => !(row.table_name === 'tasks' && row.tgname === 'tasks_system_template_guard')),
    functions: schema.functions.filter(row => !(row.proname === 'protect_task_system_template_identity' && row.arguments === '')),
  }
}
function withoutPlanbKey(data) {
  return { ...data, tasks: data.tasks.map(row => {
    const copy = { ...row }; delete copy.system_template_key; return copy
  }).sort((a, b) => canonicalFixture(a).localeCompare(canonicalFixture(b))) }
}
function assertPlanbPreserved(before, after) {
  assert.deepEqual(Object.keys(after.data), Object.keys(before.data), '382 cannot add or remove a public table')
  const projected = withoutPlanbKey(after.data)
  for (const [table, data] of Object.entries(before.data)) {
    if (table !== 'pgmigrations') {
      const expected = table === 'tasks' ? [...data].sort((a, b) => canonicalFixture(a).localeCompare(canonicalFixture(b))) : data
      assert.deepEqual(projected[table], expected, `382 changed inherited ${table} data`)
    }
  }
  assert.equal(after.data.pgmigrations.length, before.data.pgmigrations.length + 1)
  for (const row of before.data.pgmigrations) assert(after.data.pgmigrations.some(current => canonicalFixture(current) === canonicalFixture(row)), '382 changed a prior journal row')
  assert.equal(after.data.pgmigrations.filter(row => row.name === PLANB_MIGRATION).length, 1)
  assert.deepEqual(priorPlanbSchema(after.schema), before.schema, '382 changed prior full catalog metadata')
  assert(after.data.tasks.every(row => row.system_template_key === null), '382 cannot infer keys for existing tasks')
}
function planbReaddedSchema(schema) {
  // Raw snapshots remain unmodified. Only this new column's physical position
  // differs after its native down/re-add; every other catalog value is exact.
  return { ...schema, columns: schema.columns.map(row => row.table_schema === 'public' && row.table_name === 'tasks'
    && row.column_name === 'system_template_key' ? { ...row, ordinal_position: '__NEW_COLUMN_POSITION__', dtd_identifier: '__NEW_COLUMN_POSITION__' } : row) }
}
async function planbCatalog() {
  assert.deepEqual((await db.query("select data_type,is_nullable,column_default from information_schema.columns where table_schema='public' and table_name='tasks' and column_name='system_template_key'")).rows,
    [{ data_type: 'text', is_nullable: 'YES', column_default: null }])
  const indexes = (await db.query(`select i.indisunique,i.indisvalid,i.indisready,pg_get_expr(i.indpred,i.indrelid) as predicate,
    array(select a.attname::text from unnest(i.indkey) with ordinality as k(attnum,position)
      join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum order by k.position) as columns
    from pg_index i join pg_class x on x.oid=i.indexrelid join pg_namespace n on n.oid=x.relnamespace
    where n.nspname='public' and x.relname='tasks_system_template_scope_key' and i.indrelid='public.tasks'::regclass`)).rows
  assert.equal(indexes.length, 1)
  assert.deepEqual(indexes[0].columns, ['wedding_id', 'kind', 'system_template_key'])
  assert(indexes[0].indisunique && indexes[0].indisvalid && indexes[0].indisready)
  assert.equal(indexes[0].predicate.replace(/[()\s]/g, '').toLowerCase(), 'system_template_keyisnotnull')
  const shape = (await db.query("select convalidated from pg_constraint where conrelid='public.tasks'::regclass and conname='tasks_system_template_key_shape' and contype='c'")).rows
  assert.deepEqual(shape, [{ convalidated: true }])
  const trigger = (await db.query("select tgtype,tgenabled from pg_trigger where tgrelid='public.tasks'::regclass and tgname='tasks_system_template_guard' and not tgisinternal")).rows
  assert.deepEqual(trigger, [{ tgtype: 23, tgenabled: 'O' }])
}
async function planbEmptyCycle() {
  assert.equal((await db.query('select count(*)::int n from tasks')).rows[0].n, 0)
  const before = await snapshot()
  await migrate('down', PLANB_MIGRATION, undefined, true)
  const down = await snapshot()
  assert.deepEqual(down.schema, priorPlanbSchema(before.schema), 'Empty exact382 down must preserve every old catalog row')
  assert.deepEqual(down.data, { ...withoutPlanbKey(before.data), pgmigrations: before.data.pgmigrations.filter(row => row.name !== PLANB_MIGRATION) })
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= RECOVERY).map(item => item.name))
  await migrate('up', PLANB_LATEST)
  const up = await snapshot()
  assertPlanbPreserved(down, up)
  assert.deepEqual(planbReaddedSchema(up.schema), planbReaddedSchema(before.schema))
  await planbCatalog()
  const repeated = await snapshot(); await migrate('up', PLANB_LATEST)
  assert.deepEqual(await snapshot(), repeated, 'Empty 382 repeat must be an exact no-op')
  console.log('T023 empty exact382 down/re-up/repeat passed with all old metadata preserved')
}
async function expectPlanbSqlRefusal(label, sql, values, code, constraint) {
  const before = await snapshot()
  await write('begin')
  try {
    await assert.rejects(async () => { await write(sql, values); await write('set constraints all immediate') }, error => {
      assert.equal(error.code, code, `${label}: actual PostgreSQL SQLSTATE required`)
      assert.equal(error.constraint, constraint, `${label}: actual named T023 invariant required`)
      return true
    }, `${label}: invalid task identity unexpectedly persisted`)
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), before, `${label}: preserve every row, journal and catalog after refusal`)
  planbNegativeCount++
  console.log(`Expected T023 SQL refusal: ${label} (${code}, ${constraint})`)
}
async function planbNativeDownWait() {
  // Own one real row/relation lock and observe only the uniquely tagged native
  // CLI's ACCESS EXCLUSIVE waiter. A completed process or timeout is no witness.
  await safety()
  const before = await snapshot(), tag = `drill382_${randomUUID().replaceAll('-', '')}`
  const holder = new pg.Client({ connectionString: databaseUrl, statement_timeout: 9000, connectionTimeoutMillis: 5000 })
  let child, completion, settled = false, witness, holderOwnedPid
  try {
    await holder.connect()
    const identity = (await holder.query('select current_database() name,current_user principal,host(inet_server_addr()) address,inet_server_port() port,pg_backend_pid() pid')).rows[0]
    assert.equal(identity.name, DATABASE); assert.equal(identity.principal, 'codex_test'); assert.equal(identity.port, Number(selectedPort))
    assert(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(identity.address))
    holderOwnedPid = await registerOwnedConnection(holder)
    assert.equal(holderOwnedPid, identity.pid)
    await holder.query('begin')
    assert((await holder.query('select id from tasks where system_template_key is not null limit 1 for share')).rowCount === 1)
    child = spawn(process.execPath, [cli, 'down', PLANB_MIGRATION, '-m', migrationsDir,
      '--schema', 'public', '--migrations-table', 'pgmigrations', '--single-transaction', '--verbose', 'false'],
    { cwd: backend, env: { ...process.env, PGAPPNAME: tag, TILI_DISPOSABLE_PG_PORT: selectedPort, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl }, stdio: ['ignore', 'pipe', 'pipe'] })
    completion = new Promise((resolve, reject) => {
      let output = '', processError, overflow = false
      const timer = setTimeout(() => { child.kill(); reject(new Error('T023 native down subprocess timed out')) }, 30_000)
      const capture = chunk => {
        output += chunk.toString('utf8')
        if (Buffer.byteLength(output) > 16 * 1024 * 1024) { overflow = true; child.kill() }
      }
      child.stdout.on('data', capture); child.stderr.on('data', capture)
      child.on('error', error => { processError = error })
      child.once('close', (status, signal) => { clearTimeout(timer); settled = true; resolve({ status, signal, output, processError, overflow }) })
    })
    // Attach rejection handling immediately; no lost/unhandled child error.
    completion.catch(() => {})
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const waiters = (await db.query(`select pid,state,wait_event_type,wait_event,query,pg_blocking_pids(pid) blockers
        from pg_stat_activity where datname=current_database() and usename=current_user and application_name=$1
        and state='active' and wait_event_type='Lock'`, [tag])).rows
      assert(waiters.length <= 1, 'Tagged native command must have at most one observed backend')
      if (waiters.length && waiters[0].blockers.includes(identity.pid)
        && /lock\s+table\s+tasks\s+in\s+access\s+exclusive\s+mode/i.test(waiters[0].query)) {
        witness = waiters[0]; break
      }
      assert(!settled, 'Native 382 down finished before an actual tasks-lock waiter was observed')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert(witness, 'Require an actual bounded native382 tasks-lock wait')
    await holder.query('rollback')
    const result = await completion
    assert(!result.processError && !result.overflow && !result.signal, 'Subprocess failure is not a migration refusal')
    assert.notEqual(result.status, 0)
    assert.deepEqual([...result.output.matchAll(/^> - (.+)$/gm)].map(match => match[1].trim()), [PLANB_MIGRATION])
    assert(result.output.includes('system task template key evidence exists; use a preserving forward migration'))
    assert(/code:\s*['"]23514['"]/.test(result.output), 'Native down must report actual guard SQLSTATE')
    assert.deepEqual(await snapshot(), before, 'Waiting native382 refusal must preserve whole data/journal/catalog')
    atomicDownCount++
    console.log(`T023_NATIVE_DOWN_PG_WAIT holder=${identity.pid} waiter=${witness.pid} guard=23514 allPreserved=true`)
  } finally {
    await holder.query('rollback').catch(() => {})
    if (child && !settled) child.kill()
    if (completion) await completion.catch(() => {})
    await holder.end()
    if (holderOwnedPid !== undefined) ownedPids.delete(holderOwnedPid)
  }
}
async function planbForwardFixture(f) {
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= RECOVERY).map(item => item.name))
  assert(!(await columns('tasks')).includes('system_template_key'), 'Historical fixtures require the actual381 schema')
  const oldIds = [], oldInsert = `insert into tasks(id,wedding_id,title,source,kind,sort,done_at,period,due)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9)`
  for (const [i, [source, kind]] of [['system', 'planb'], ['system', 'planb'], ['user', 'planb'], ['ai', 'planb'], ['system', 'checklist'], ['user', 'checklist']].entries()) {
    const id = randomUUID(); oldIds.push(id)
    await write(oldInsert, [id, f.wedding, 'Synthetic duplicated historical Plan B title', source, kind, 70 + i,
      i === 1 ? '2026-09-30T12:34:56.123456Z' : null, 'before', '2027-06-13'])
  }
  const before = await snapshot()
  await migrate('up', PLANB_LATEST)
  const after = await snapshot(); assertPlanbPreserved(before, after); await planbCatalog()
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PLANB_LATEST).map(item => item.name))
  const repeated = await snapshot(); await migrate('up', PLANB_LATEST)
  assert.deepEqual(await snapshot(), repeated, 'Populated382 repeat must preserve every row and catalog')
  for (const [column, value, constraint] of [
    ['id', randomUUID(), 'tasks_system_planb_identity_immutable'], ['wedding_id', null, 'tasks_system_planb_identity_immutable'],
    ['source', 'user', 'tasks_system_planb_identity_immutable'], ['kind', 'checklist', 'tasks_system_planb_identity_immutable'],
    ['system_template_key', PLANB_KEYS[0], 'tasks_system_template_key_immutable'],
  ]) await expectPlanbSqlRefusal(`historical NULL ${column} cannot change`, `update tasks set ${quote(column)}=$2 where id=$1`, [oldIds[0], value], '23514', constraint)
  await expectPlanbSqlRefusal('unkeyed user row cannot promote around INSERT guard', "update tasks set source='system',kind='planb' where id=$1", [oldIds[5]], '23514', 'tasks_system_planb_insert_identity')
  // All historical values/IDs/duplicates survive actual exact NULL-history down.
  await migrate('down', PLANB_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), before, 'NULL-history down must restore full381 data/journal/catalog exactly')
  await migrate('up', PLANB_LATEST)
  const reup = await snapshot(); assertPlanbPreserved(before, reup); await planbCatalog()
  assert.deepEqual(planbReaddedSchema(reup.schema), planbReaddedSchema(after.schema))
  const insert = 'insert into tasks(id,wedding_id,title,source,kind,system_template_key) values($1,$2,$3,$4,$5,$6)'
  const values = (source, kind, key, wedding = f.wedding) => [randomUUID(), wedding, 'Synthetic same-title authored keyed item', source, kind, key]
  for (const key of PLANB_KEYS) await write(insert, values('system', 'planb', key))
  assert.deepEqual((await db.query("select system_template_key from tasks where wedding_id=$1 and system_template_key is not null order by system_template_key", [f.wedding])).rows.map(row => row.system_template_key), [...PLANB_KEYS].sort())
  const keyed = (await db.query('select id from tasks where wedding_id=$1 and system_template_key=$2', [f.wedding, PLANB_KEYS[0]])).rows[0].id
  await expectPlanbSqlRefusal('new system Plan B requires key', insert, values('system', 'planb', null), '23514', 'tasks_system_template_key_required')
  await expectPlanbSqlRefusal('new system Plan B requires known key', insert, values('system', 'planb', 'planb.unknown'), '23514', 'tasks_system_template_key_required')
  await expectPlanbSqlRefusal('known key cannot belong to a user row', insert, values('user', 'planb', PLANB_KEYS[0]), '23514', 'tasks_system_template_key_shape')
  await expectPlanbSqlRefusal('known key cannot belong to checklist kind', insert, values('system', 'checklist', PLANB_KEYS[0]), '23514', 'tasks_system_template_key_shape')
  await expectPlanbSqlRefusal('unknown key cannot use a non-system row', insert, values('ai', 'planb', 'planb.unknown'), '23514', 'tasks_system_template_key_shape')
  await expectPlanbSqlRefusal('same wedding semantic key is unique', insert, values('system', 'planb', PLANB_KEYS[0]), '23505', 'tasks_system_template_scope_key')
  for (const [column, value, constraint] of [
    ['system_template_key', null, 'tasks_system_template_key_immutable'], ['system_template_key', PLANB_KEYS[1], 'tasks_system_template_key_immutable'],
    ['id', randomUUID(), 'tasks_system_planb_identity_immutable'], ['wedding_id', null, 'tasks_system_planb_identity_immutable'],
    ['source', 'user', 'tasks_system_planb_identity_immutable'], ['kind', 'checklist', 'tasks_system_planb_identity_immutable'],
  ]) await expectPlanbSqlRefusal(`keyed ${column} cannot change`, `update tasks set ${quote(column)}=$2 where id=$1`, [keyed, value], '23514', constraint)
  const positive = await snapshot(), foreign = (await db.query('select id from weddings where id<>$1 order by id limit 1', [f.wedding])).rows[0]
  assert(foreign, 'Cross-wedding key witness requires another actual fixture wedding')
  await write('begin')
  try {
    await write(insert, values('system', 'planb', PLANB_KEYS[0], foreign.id))
    for (let i = 0; i < 2; i++) await write(insert, values('user', 'planb', null))
    await write(insert, values('system', 'checklist', null))
    for (const id of [oldIds[0], keyed]) {
      const old = (await db.query('select id,wedding_id,kind,source,system_template_key from tasks where id=$1', [id])).rows[0]
      await write("update tasks set title='Synthetic permitted rename',done_at='2026-10-01T02:03:04Z' where id=$1", [id])
      assert.deepEqual((await db.query('select id,wedding_id,kind,source,system_template_key from tasks where id=$1', [id])).rows[0], old)
    }
    await write('set constraints all immediate')
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), positive, 'Permitted same-title/foreign-key/edit probes must be rollback-contained')
  assert.equal(planbNegativeCount, 18, 'All independent T023 key/scope/NULL SQL refusals must execute')
  await expectAtomicRefusal('system task template key evidence exists; use a preserving forward migration', PLANB_MIGRATION, true)
  await planbNativeDownWait()
  assert.equal(atomicDownCount, 21, 'All19 old guards plus exact382 and waiting exact382 guards must execute')
  console.log(`T023 checks passed: ${planbNegativeCount} actual named SQL refusals; native populated381 NULL preservation/down/re-up/no-op; scoped six keyed positives; exact keyed downs including actual tasks-lock wait; no HTTP or delivery claim`)
}


// Native migration fixtures are synthetic stored history; registered FR018
// acceptance, human agreement, provider delivery and the full WP remain separate.
const FR018_MIGRATION = '1763825000000_offer_comparison_terms'
const FR018_FIELDS = ['hours', 'team', 'result', 'delivery', 'extras', 'cancellation', 'reschedule']
const FR018_COLUMNS = { offers: 'comparison_terms', deals: 'offer_comparison_terms_snapshot' }
const FR018_CHECKS = ['offers_comparison_terms_canonical', 'offers_decline_no_comparison_terms', 'deals_offer_comparison_terms_canonical']
const FR018_DOWN_MESSAGE = 'stored offer comparison terms or accepted snapshots exist; use a preserving forward migration'
let fr018SqlRefusals = 0, fr018DownRefusals = 0
function fr018Terms(overrides = {}) {
  return { hours: '0', team: null, result: null, delivery: null, extras: null, cancellation: null, reschedule: null, ...overrides }
}
function isFr018Check(table, name) {
  return FR018_CHECKS.includes(name) && table === (name.startsWith('offers_') ? 'offers' : 'deals')
}
function fr018PriorState(state, introduced) {
  const prior = structuredClone(state)
  for (const [table, column] of Object.entries(FR018_COLUMNS)) {
    prior.snapshot.data[table] = prior.snapshot.data[table].map(row => {
      delete row[column]
      return row
    }).sort((a, b) => canonicalFixture(a).localeCompare(canonicalFixture(b)))
  }
  prior.snapshot.schema.columns = prior.snapshot.schema.columns.filter(row => FR018_COLUMNS[row.table_name] !== row.column_name)
  prior.snapshot.schema.columnMetadata = prior.snapshot.schema.columnMetadata.filter(row => FR018_COLUMNS[row.relname] !== row.attname)
  prior.snapshot.schema.constraints = prior.snapshot.schema.constraints.filter(row => !isFr018Check(row.table_name, row.conname))
  prior.snapshot.data.pgmigrations = prior.snapshot.data.pgmigrations.filter(row => row.name !== FR018_MIGRATION)
  prior.objects = prior.objects.filter(row => !(row.kind === 'constraint' && isFr018Check(row.table_name, row.name)))
  prior.attributes = prior.attributes.filter(row => !introduced.has(`${row.table_name}:${row.attnum}`))
  return prior
}
function assertFr018Prior(actual, before, introduced) {
  assert.deepEqual(fr018PriorState(actual, introduced), fr018PriorState(before, new Set()),
    'Only the two explicit columns, three constraints, one journal row and observed new-column attribute slots may change; every old row/OID/catalogue/attribute remains')
}
async function fr018State() {
  const visible = await snapshot()
  const objects = (await db.query(`select 'relation'::text kind,c.relname name,c.relname table_name,c.oid::text oid from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
    union all select 'constraint',k.conname,c.relname,k.oid::text from pg_constraint k join pg_namespace n on n.oid=k.connamespace left join pg_class c on c.oid=k.conrelid where n.nspname='public'
    union all select 'trigger',c.relname||'.'||t.tgname,c.relname,t.oid::text from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
    union all select 'function',p.oid::regprocedure::text,null,p.oid::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
    union all select 'type',t.typname,null,t.oid::text from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' order by kind,name,oid`)).rows
  const attributes = (await db.query(`select c.relname table_name,c.oid::text table_oid,a.attnum,a.attname,a.attisdropped,a.atttypid::text,a.attnotnull,a.atthasdef,a.attidentity,a.attgenerated,a.attacl
    from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and a.attnum>0 order by c.relname,a.attnum`)).rows
  return { snapshot: visible, objects, attributes }
}
async function fr018Catalog(introduced, previousAttributes) {
  const state = await fr018State()
  for (const [table, column] of Object.entries(FR018_COLUMNS)) {
    const cols = state.snapshot.schema.columns.filter(row => row.table_name === table && row.column_name === column)
    assert.equal(cols.length, 1); assert.equal(cols[0].data_type, 'jsonb'); assert.equal(cols[0].is_nullable, 'YES'); assert.equal(cols[0].column_default, null)
    const attrs = state.attributes.filter(row => row.table_name === table && row.attname === column && !row.attisdropped)
    assert.equal(attrs.length, 1)
    const oldMax = Math.max(...previousAttributes.filter(row => row.table_name === table).map(row => row.attnum))
    assert.equal(attrs[0].attnum, oldMax + 1, 'Exactly one newly added physical column slot per table per up')
    introduced.add(`${table}:${attrs[0].attnum}`)
  }
  const checks = state.snapshot.schema.constraints.filter(row => FR018_CHECKS.includes(row.conname))
  assert.equal(checks.length, 3)
  for (const check of checks) {
    assert.equal(check.contype, 'c'); assert.equal(check.convalidated, true)
    assert.equal(check.condeferrable, false); assert.equal(check.condeferred, false)
    assert.equal(check.table_name, check.conname.startsWith('offers_') ? 'offers' : 'deals')
  }
  return { state, checks }
}
async function fr018SqlRefusal(sql, values, constraint) {
  const before = await fr018State()
  await write('begin')
  let caught
  try { await write(sql, values) } catch (error) { caught = error }
  finally { await db.query('rollback') }
  assert(caught, 'A real native CHECK refusal is required')
  assert.equal(caught.code, '23514'); assert.equal(caught.constraint, constraint)
  assert.deepEqual(await fr018State(), before, 'Native CHECK refusal preserves whole public rows/journal/OIDs/catalogue')
  fr018SqlRefusals++
}
async function fr018GuardedDown(label) {
  const before = await fr018State()
  const outcome = await migrate('down', FR018_MIGRATION, FR018_DOWN_MESSAGE, true)
  assert(/code:\s*['"]23514['"]/.test(outcome.output), 'Actual CLI refusal must expose SQLSTATE 23514')
  assert(outcome.output.includes('offer_comparison_terms_down_preservation'))
  assert.deepEqual(await fr018State(), before, `${label}: guarded down preserves every row, journal id/run_on, OID and catalogue`)
  fr018DownRefusals++
  console.log(`FR018_NATIVE_DOWN_GUARD source=${label} sqlstate=23514 allPreserved=true`)
}
async function fr018ForwardFixture() {
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PLANB_LATEST).map(item => item.name))
  const beforeOwned = await fr018State()
  const g = await fixture(false, '+1999000000')
  const own = Object.fromEntries(['request', 'declineRequest', 'offer', 'decline'].map(key => [key, randomUUID()]))
  await write(`insert into offer_requests(id,slot_id,vendor_id,status,close_reason,closed_at,wedding_date,created_by)
    values($1,$2,$3,'closed','booked',now(),'2027-06-14',$4),($5,$6,$3,'open',null,null,'2027-06-14',$4)`,
  [own.request, g.slot, g.vendor, g.owner, own.declineRequest, g.externalSlot])
  await write(`insert into offers(id,request_id,kind,title,price,includes,valid_until,accepted_at,deal_id,created_by)
    values($1,$2,'offer','Historical package',123456789,'["Full day","Gallery"]','2027-06-14',now(),$3,$4)`,
  [own.offer, own.request, g.deal, g.vendorOwner])
  await write("insert into offers(id,request_id,kind,created_by) values($1,$2,'decline',$3)", [own.decline, own.declineRequest, g.vendorOwner])
  const under82 = await fr018State(), introduced = new Set()
  assert(!under82.snapshot.schema.columns.some(row => FR018_COLUMNS[row.table_name] === row.column_name))
  await migrate('up', FR018_LATEST)
  const initial = await fr018Catalog(introduced, under82.attributes)
  assertFr018Prior(initial.state, under82, introduced)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR018_LATEST).map(item => item.name))
  assert((await db.query('select comparison_terms from offers')).rows.every(row => row.comparison_terms === null))
  assert((await db.query('select offer_comparison_terms_snapshot from deals')).rows.every(row => row.offer_comparison_terms_snapshot === null))
  assert.equal((await db.query('select price::text price from offers where id=$1', [own.offer])).rows[0].price, '123456789')
  const full = fr018Terms({ team: 'Synthetic team', result: 'Gallery', delivery: 'Literal delivery', extras: '0', cancellation: 'Literal cancellation', reschedule: 'Literal reschedule' })
  assert.equal((await write('update offers set comparison_terms=$2::jsonb where id=$1', [own.offer, JSON.stringify(full)])).rowCount, 1)
  assert.deepEqual((await db.query('select comparison_terms from offers where id=$1', [own.offer])).rows[0].comparison_terms, full)
  const nonNullOffer = await fr018State(); await migrate('up', FR018_LATEST)
  assert.deepEqual(await fr018State(), nonNullOffer, 'Repeated up with stored quote preserves all literal rows and catalogue')
  await fr018GuardedDown('offer-only')
  for (const field of FR018_FIELDS) await fr018SqlRefusal('update offers set comparison_terms=$2::jsonb where id=$1',
    [own.offer, JSON.stringify(fr018Terms({ [field]: 0 }))], 'offers_comparison_terms_canonical')
  for (const bad of [Object.fromEntries(FR018_FIELDS.map(field => [field, null])), { ...full, unexpected: 'x' },
    Object.fromEntries(Object.entries(full).filter(([key]) => key !== 'hours')), fr018Terms({ hours: '' }), fr018Terms({ hours: 'Ж'.repeat(2001) })]) {
    await fr018SqlRefusal('update offers set comparison_terms=$2::jsonb where id=$1', [own.offer, JSON.stringify(bad)], 'offers_comparison_terms_canonical')
  }
  await fr018SqlRefusal('update offers set comparison_terms=$2::jsonb where id=$1', [own.decline, JSON.stringify(full)], 'offers_decline_no_comparison_terms')
  await fr018SqlRefusal('update deals set offer_comparison_terms_snapshot=$2::jsonb where id=$1', [g.deal, JSON.stringify(fr018Terms({ hours: false }))], 'deals_offer_comparison_terms_canonical')
  const beforeMaximum = await fr018State()
  await write('begin')
  try {
    const maximum = fr018Terms({ hours: 'Ж'.repeat(2000) })
    await write('update offers set comparison_terms=$2::jsonb where id=$1', [own.offer, JSON.stringify(maximum)])
    await write('update deals set offer_comparison_terms_snapshot=$2::jsonb where id=$1', [g.deal, JSON.stringify(maximum)])
    assert.equal((await db.query("select char_length(comparison_terms->>'hours') as n from offers where id=$1", [own.offer])).rows[0].n, 2000)
    assert.equal((await db.query("select char_length(offer_comparison_terms_snapshot->>'hours') as n from deals where id=$1", [g.deal])).rows[0].n, 2000)
  } finally { await db.query('rollback') }
  assert.deepEqual(await fr018State(), beforeMaximum)
  // A genuine native selected-row copy into the already booked synthetic deal,
  // not a registered HTTP acceptance or invented human agreement.
  await write('begin')
  try {
    assert.equal((await write(`update deals set offer_comparison_terms_snapshot=(select comparison_terms from offers where id=$2 and deal_id=$1)
      where id=$1`, [g.deal, own.offer])).rowCount, 1)
    assert.equal((await write('update offers set comparison_terms=null where id=$1', [own.offer])).rowCount, 1)
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  assert.deepEqual((await db.query('select offer_comparison_terms_snapshot from deals where id=$1', [g.deal])).rows[0].offer_comparison_terms_snapshot, full)
  assert.equal((await db.query('select count(*)::int n from offers where comparison_terms is not null')).rows[0].n, 0)
  const nonNullAccepted = await fr018State(); await migrate('up', FR018_LATEST)
  assert.deepEqual(await fr018State(), nonNullAccepted, 'Repeated up preserves selected accepted snapshot after quote is NULL')
  await fr018GuardedDown('accepted-snapshot-only')
  // Clear only this drill's synthetic row, never unknown or real commercial terms.
  assert.equal((await write('update deals set offer_comparison_terms_snapshot=null where id=$1', [g.deal])).rowCount, 1)
  assert.equal((await db.query('select count(*)::int n from deals where offer_comparison_terms_snapshot is not null')).rows[0].n, 0)
  const beforeDown = await fr018State()
  await migrate('down', FR018_MIGRATION, undefined, true)
  const under82Again = await fr018State()
  assertFr018Prior(under82Again, under82, introduced)
  assert(!under82Again.snapshot.schema.columns.some(row => FR018_COLUMNS[row.table_name] === row.column_name))
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PLANB_LATEST).map(item => item.name))
  await migrate('up', FR018_LATEST)
  const readded = await fr018Catalog(introduced, under82Again.attributes)
  assert.deepEqual(readded.checks, initial.checks, 'Re-added constraints retain exact native definitions')
  assertFr018Prior(readded.state, under82, introduced)
  assert.equal((await db.query('select comparison_terms from offers where id=$1', [own.offer])).rows[0].comparison_terms, null)
  assert.equal((await db.query('select offer_comparison_terms_snapshot from deals where id=$1', [g.deal])).rows[0].offer_comparison_terms_snapshot, null)
  // Compare the exact NULL-state visible catalogue, allowing only the known
  // new columns' physical slots and new constraints' intentionally recreated OIDs.
  const normalized = state => {
    const value = structuredClone(state)
    value.objects = value.objects.filter(row => !(row.kind === 'constraint' && isFr018Check(row.table_name, row.name)))
    value.attributes = value.attributes.filter(row => !introduced.has(`${row.table_name}:${row.attnum}`))
    value.snapshot.data.pgmigrations = value.snapshot.data.pgmigrations.filter(row => row.name !== FR018_MIGRATION)
    for (const row of value.snapshot.schema.columns) if (FR018_COLUMNS[row.table_name] === row.column_name) { row.ordinal_position = 0; row.dtd_identifier = 'OWN_FR018_COLUMN' }
    return value
  }
  assert.deepEqual(normalized(readded.state), normalized(beforeDown))
  const repeated = await fr018State(); await migrate('up', FR018_LATEST)
  assert.deepEqual(await fr018State(), repeated, 'Re-up83 repeat is a true preserving native no-op')
  await write('begin')
  try {
    assert.equal((await write('delete from weddings where id=$1', [g.wedding])).rowCount, 1)
    assert.equal((await write('delete from users where id=any($1::uuid[])', [[g.owner, g.vendorOwner, g.coordinator]])).rowCount, 3)
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  const cleaned = await fr018State()
  assertFr018Prior(cleaned, beforeOwned, introduced)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR018_LATEST).map(item => item.name))
  assert.equal(fr018SqlRefusals, 14); assert.equal(fr018DownRefusals, 2)
  console.log(`FR018_MIGRATION_PRESERVATION_PASSED nativeChecks=${fr018SqlRefusals} guardedDowns=${fr018DownRefusals} legacyNull=true literalZero=true unicode2000=true unicode2001Refused=true ownFixtureCleanup=true noHumanAcceptance=true`)
}

const FR011_MIGRATION = '1763830000000_payment_amendment_history'
const FR011_TABLES = ['payment_corrections', 'payment_installment_edits']
const FR011_KEY = 'payments_id_deal_history_key'
let fr011SqlRefusals = 0, fr011DownRefusals = 0
async function fr011Catalog(before) {
  const state = await fr018State()
  const relations = new Set([...FR011_TABLES, FR011_KEY,
    ...state.snapshot.schema.indexes.filter(row => FR011_TABLES.includes(row.tablename)).map(row => row.indexname)])
  const riOids = new Set((await db.query(`select t.oid::text as oid from pg_trigger t join pg_constraint k on k.oid=t.tgconstraint
    where k.conrelid in ('payment_corrections'::regclass,'payment_installment_edits'::regclass) and t.tgisinternal`)).rows.map(row => row.oid))
  const link = (await db.query("select prosrc from pg_proc where oid='payment_link_version()'::regprocedure")).rows[0].prosrc
  const migration = readFileSync(resolve(migrationsDir, FR011_MIGRATION + '.cjs'), 'utf8')
  assert.equal(link, /create or replace function payment_link_version\(\) returns trigger language plpgsql as \$\$([\s\S]*?)\$\$/.exec(migration)[1])
  const paymentKeys = state.snapshot.schema.constraints.filter(row => row.table_name === 'payments' && row.conname === FR011_KEY)
  assert.equal(paymentKeys.length, 1); assert.equal(paymentKeys[0].definition, 'UNIQUE (id, deal_id)')
  for (const table of FR011_TABLES) {
    const fks = state.snapshot.schema.constraints.filter(row => row.table_name === table && row.contype === 'f')
    assert.equal(fks.length, 5)
    assert.equal(fks.filter(row => row.condeferrable && row.condeferred).length, 2)
    assert.equal(fks.filter(row => row.definition.includes('REFERENCES weddings(id) ON DELETE CASCADE')).length, 1)
    assert.equal(state.snapshot.schema.triggers.filter(row => row.table_name === table).length, 2)
  }
  const prior = structuredClone(state)
  for (const table of FR011_TABLES) delete prior.snapshot.data[table]
  prior.snapshot.data.pgmigrations = prior.snapshot.data.pgmigrations.filter(row => row.name !== FR011_MIGRATION)
  const schema = prior.snapshot.schema
  schema.relations = schema.relations.filter(row => !relations.has(row.relname))
  schema.columns = schema.columns.filter(row => !FR011_TABLES.includes(row.table_name))
  schema.columnMetadata = schema.columnMetadata.filter(row => !relations.has(row.relname))
  schema.constraints = schema.constraints.filter(row => !FR011_TABLES.includes(row.table_name) && !(row.table_name === 'payments' && row.conname === FR011_KEY))
  schema.indexes = schema.indexes.filter(row => !FR011_TABLES.includes(row.tablename) && row.indexname !== FR011_KEY)
  schema.triggers = schema.triggers.filter(row => !FR011_TABLES.includes(row.table_name))
  schema.types = schema.types.filter(row => ![...FR011_TABLES, ...FR011_TABLES.map(name => '_' + name)].includes(row.typname))
  schema.functions = schema.functions.filter(row => row.proname !== 'protect_payment_amendment_history')
  const oldLink = before.snapshot.schema.functions.find(row => row.proname === 'payment_link_version')
  const newLink = schema.functions.find(row => row.proname === 'payment_link_version')
  assert.deepEqual({ ...newLink, definition: oldLink.definition }, oldLink, 'Only reviewed payment version function text can change, never owner/ACL/comment/signature')
  newLink.definition = oldLink.definition
  prior.attributes = prior.attributes.filter(row => !relations.has(row.table_name))
  prior.objects = prior.objects.filter(row => !relations.has(row.name) && !FR011_TABLES.includes(row.table_name)
    && !((row.kind === 'type' && [...FR011_TABLES, ...FR011_TABLES.map(name => '_' + name)].includes(row.name))
      || (row.kind === 'function' && row.name === 'protect_payment_amendment_history()')
      || (row.kind === 'constraint' && row.table_name === 'payments' && row.name === FR011_KEY)
      || (row.kind === 'trigger' && riOids.has(row.oid))))
  assert.deepEqual(prior, before, '383 preserves every inherited row/journal/OID/attribute/catalogue, projecting only exact owned additions and reviewed function text')
  return state
}
async function fr011EmptyCycle() {
  await assertNoBusinessData()
  assert.equal((await db.query('select count(*)::int n from payment_installments')).rows[0].n, 0)
  await migrate('up', FR018_LATEST)
  const before = await fr018State()
  await migrate('up', FR011_LATEST)
  const after = await fr011Catalog(before)
  for (const table of FR011_TABLES) assert.deepEqual(after.snapshot.data[table], [])
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR011_LATEST).map(item => item.name))
  await migrate('up', FR011_LATEST); assert.deepEqual(await fr018State(), after)
  await migrate('down', FR011_MIGRATION, undefined, true)
  assert.deepEqual(await fr018State(), before, 'Empty383 down restores exact83 including old function/OID/ACL')
  await migrate('up', FR011_LATEST)
  const again = await fr011Catalog(before)
  const withoutOwnJournal = value => {
    const copy = structuredClone(value.snapshot)
    copy.data.pgmigrations = copy.data.pgmigrations.filter(row => row.name !== FR011_MIGRATION)
    return copy
  }
  assert.deepEqual(withoutOwnJournal(again), withoutOwnJournal(after), 'Re-up recreates definitions and empty rows; only the exact383 journal entry is recreated')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR011_LATEST).map(item => item.name))
  await migrate('up', FR011_LATEST); assert.deepEqual(await fr018State(), again)
  console.log('FR011_EMPTY_CYCLE_PASSED')
}
async function fr011Refusal(label, sql, values, code = '23514', message, commit = false) {
  await expectSqlRefusal('fr011', label, sql, values, code, message, commit)
  fr011SqlRefusals++
}
async function fr011DownRefusal() {
  const before = await fr018State()
  const result = await migrate('down', FR011_MIGRATION, 'Cannot discard payment amendment history', true)
  assert(/P0001/.test(result.output), 'Require the native down guard SQLSTATE, not an unrelated CLI failure')
  assert.deepEqual(await fr018State(), before)
  fr011DownRefusals++
}
async function fr011ForwardFixture() {
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR018_LATEST).map(item => item.name))
  const unowned = await fr018State()
  let f = await fixture(false, '+1555011000')
  const stage = randomUUID(), payment = randomUUID(), correction = randomUUID(), edit = randomUUID()
  await write("insert into payment_installments(id,deal_id,title,amount,due) values($1,$2,'Synthetic advance',500000,'2027-05-01')", [stage, f.externalDeal])
  await write("insert into payments(id,deal_id,kind,amount,status,installment_id,payment_method,visibility,paid_on) values($1,$2,'deposit',100000,'recorded',$3,'cash','private','2026-10-01')", [payment, f.externalDeal, stage])
  const before = await fr018State()
  await migrate('up', FR011_LATEST)
  const installed = await fr011Catalog(before)
  for (const table of FR011_TABLES) assert.deepEqual(installed.snapshot.data[table], [])
  await migrate('up', FR011_LATEST); assert.deepEqual(await fr018State(), installed)
  const paymentSql = `insert into payment_corrections(id,wedding_id,deal_id,payment_id,actor_id,session_id,before_version,after_version,currency,
    before_amount_known,after_amount_known,before_amount,after_amount,before_paid_on,after_paid_on,before_payment_method,after_payment_method,reason)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`
  const paymentValues = () => [correction, f.wedding, f.externalDeal, payment, f.coordinator, f.session, 1, 2, 'RUB', true, true, 100000, 120000, '2026-10-01', '2026-10-02', 'cash', 'bank_transfer', 'Synthetic correction']
  const stageSql = `insert into payment_installment_edits(id,wedding_id,deal_id,installment_id,actor_id,session_id,before_version,after_version,currency,
    before_title,after_title,before_amount,after_amount,before_due,after_due)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`
  const stageValues = () => [edit, f.wedding, f.externalDeal, stage, f.coordinator, f.session, 2, 3, 'RUB', 'Synthetic advance', 'Synthetic revised advance', 500000, 550000, '2027-05-01', '2027-05-02']
  // Native metadata/control updates are not HTTP correction acceptance or invented automatic history.
  const metadataBefore = await snapshot()
  await write('begin')
  try {
    const old = (await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version
    const stageBefore = await rows('payment_installments')
    await write("update payments set paid_on='2026-10-02',payment_method='card' where id=$1", [payment])
    assert.equal((await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version, old + 1)
    assert.deepEqual(await rows('payment_installments'), stageBefore)
    await write('update payments set amount=120000 where id=$1', [payment])
    assert.equal((await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version, old + 2)
    assert.equal((await db.query('select paid::text from payment_installments where id=$1', [stage])).rows[0].paid, '120000')
    await write('update payments set amount_known=false,amount=null where id=$1', [payment])
    assert.deepEqual((await db.query('select plan_version,amount::text,amount_known from payments where id=$1', [payment])).rows[0], { plan_version: old + 3, amount: null, amount_known: false })
    assert.equal((await db.query('select paid::text from payment_installments where id=$1', [stage])).rows[0].paid, '0')
    await write('update payments set amount_known=true,amount=90000 where id=$1', [payment])
    assert.equal((await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version, old + 4)
    await write("update payment_installments set cancelled_at='2026-10-07T10:00:00.123456Z',cancel_reason='Synthetic cancellation',version=version+1 where id=$1", [stage])
    assert.equal((await db.query("select to_char(cancelled_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US') value from payment_installments where id=$1", [stage])).rows[0].value, '2026-10-07 10:00:00.123456')
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), metadataBefore)
  await fr011Refusal('native payment version max', async () => {
    await write('update payments set plan_version=2147483647 where id=$1', [payment])
    await write("update payments set paid_on='2026-10-03' where id=$1", [payment])
  }, [], '23514', 'Payment version exhausted')
  const maxNoopBefore = await snapshot()
  await write('begin')
  try {
    await write('update payments set plan_version=2147483647 where id=$1', [payment])
    await write('update payments set paid_on=paid_on,payment_method=payment_method where id=$1', [payment])
    assert.equal((await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version, 2147483647)
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), maxNoopBefore)
  const invalidPayment = [[8, 'USD'], [7, 3], [9, false], [11, null], [12, 0], [13, '1999-12-31'], [16, 'invalid'], [17, ' '], [17, 'x'.repeat(501)]]
  for (const [index, value] of invalidPayment) {
    const values = paymentValues(); values[index] = value
    await fr011Refusal('typed payment field ' + index, paymentSql, values)
  }
  const unchanged = paymentValues(); unchanged[12] = unchanged[11]; unchanged[14] = unchanged[13]; unchanged[16] = unchanged[15]
  await fr011Refusal('payment correction must change a tuple', paymentSql, unchanged)
  const wrongPaymentScope = paymentValues(); wrongPaymentScope[2] = f.deal
  await fr011Refusal('payment scoped parent actual deferred COMMIT', paymentSql, wrongPaymentScope, '23503', undefined, true)
  const wrongWedding = paymentValues(); wrongWedding[1] = randomUUID()
  await fr011Refusal('payment wedding parent absent', paymentSql, wrongWedding, '23503')
  // Only payment history populated: its own native down guard must refuse independently.
  await write('begin')
  try {
    await write("update payments set amount=120000,paid_on='2026-10-02',payment_method='bank_transfer' where id=$1", [payment])
    assert.equal((await db.query('select plan_version from payments where id=$1', [payment])).rows[0].plan_version, 2)
    await write(paymentSql, paymentValues()); await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  await fr011DownRefusal()
  const duplicate = paymentValues(); duplicate[0] = randomUUID()
  await fr011Refusal('unique payment after-version', paymentSql, duplicate, '23505')
  for (const sql of ["update payment_corrections set reason='rewritten' where id=$1", 'delete from payment_corrections where id=$1',
    'update payment_corrections set actor_id=null where id=$1', 'update payment_corrections set session_id=null where id=$1']) {
    await fr011Refusal('immutable payment history', sql, [correction], '23514', sql.startsWith('delete') ? 'only be erased with its wedding' : 'history is immutable')
  }
  await fr011Refusal('no payment history truncate', 'truncate payment_corrections', [], '23514', 'cannot be truncated')
  await fr011Refusal('no standalone payment deletion', 'delete from payments where id=$1', [payment], '23503', undefined, true)
  // Erase the whole first owned wedding legitimately, then independently populate only stage history.
  await write('delete from weddings where id=$1', [f.wedding])
  await write('delete from users where id=any($1::uuid[])', [[f.owner, f.vendorOwner, f.coordinator]])
  await fr011Catalog(unowned)
  f = await fixture(false, '+1555011010')
  await write("insert into payment_installments(id,deal_id,title,amount,due) values($1,$2,'Synthetic advance',500000,'2027-05-01')", [stage, f.externalDeal])
  await write("insert into payments(id,deal_id,kind,amount,status,installment_id,payment_method,visibility,paid_on) values($1,$2,'deposit',100000,'recorded',$3,'cash','private','2026-10-01')", [payment, f.externalDeal, stage])
  for (const [index, value] of [[8, 'USD'], [7, 4], [9, ' '], [12, 0], [14, '2101-01-01']]) {
    const values = stageValues(); values[index] = value
    await fr011Refusal('typed installment field ' + index, stageSql, values)
  }
  const stageWrong = stageValues(); stageWrong[2] = f.deal
  await fr011Refusal('installment scoped parent actual deferred COMMIT', stageSql, stageWrong, '23503', undefined, true)
  const unchangedStage = stageValues(); unchangedStage[10] = unchangedStage[9]; unchangedStage[12] = unchangedStage[11]; unchangedStage[14] = unchangedStage[13]
  await fr011Refusal('installment amendment must change a tuple', stageSql, unchangedStage)
  await write('begin')
  try {
    await write("update payment_installments set title='Synthetic revised advance',amount=550000,due='2027-05-02',version=version+1 where id=$1", [stage])
    assert.equal((await db.query('select version from payment_installments where id=$1', [stage])).rows[0].version, 3)
    await write(stageSql, stageValues()); await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  assert.equal((await db.query('select count(*)::int n from payment_corrections')).rows[0].n, 0)
  await fr011DownRefusal()
  const duplicateStage = stageValues(); duplicateStage[0] = randomUUID()
  await fr011Refusal('unique installment after-version', stageSql, duplicateStage, '23505')
  for (const sql of ["update payment_installment_edits set after_title='rewritten' where id=$1", 'delete from payment_installment_edits where id=$1',
    'update payment_installment_edits set actor_id=null where id=$1', 'update payment_installment_edits set session_id=null where id=$1']) {
    await fr011Refusal('immutable installment history', sql, [edit], '23514', sql.startsWith('delete') ? 'only be erased with its wedding' : 'history is immutable')
  }
  await fr011Refusal('no installment history truncate', 'truncate payment_installment_edits', [], '23514', 'cannot be truncated')
  await fr011Refusal('no standalone installment deletion', 'delete from payment_installments where id=$1', [stage], '23503', undefined, true)
  // Both real parent revisions now coexist; arithmetic updates are not invented stage amendments.
  await write('begin')
  try {
    await write("update payments set amount=120000,paid_on='2026-10-02',payment_method='bank_transfer' where id=$1", [payment])
    await write(paymentSql, paymentValues()); await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  for (const table of FR011_TABLES) {
    const expectedId = table === 'payment_corrections' ? correction : edit
    assert.deepEqual((await db.query(`select id from ${table} where wedding_id=$1`, [f.wedding])).rows, [{ id: expectedId }])
  }
  await currencyCycle('both-histories-populated')
  for (const table of FR011_TABLES) {
    const parent = table === 'payment_corrections' ? correction : edit
    await fr011Refusal('no actor reassignment ' + table, `update ${table} set actor_id=$2 where id=$1`, [parent, f.owner], '23514', 'history is immutable')
    await fr011Refusal('no scoped history rebind ' + table, `update ${table} set deal_id=$2 where id=$1`, [parent, f.deal], '23514', 'history is immutable')
  }
  const wrongExistingWedding = paymentValues()
  wrongExistingWedding[0] = randomUUID(); wrongExistingWedding[7] = 3; wrongExistingWedding[6] = 2
  wrongExistingWedding[1] = (await db.query('select id from weddings where id<>$1 order by id limit 1', [f.wedding])).rows[0].id
  await fr011Refusal('existing wedding cannot borrow another parent', paymentSql, wrongExistingWedding, '23503', undefined, true)
  const lifecycleBefore = await snapshot()
  await write('begin')
  try {
    await write('delete from sessions where id=$1', [f.session])
    for (const table of FR011_TABLES) assert.equal((await db.query(`select session_id from ${table} where wedding_id=$1`, [f.wedding])).rows[0].session_id, null)
    const retained = Object.fromEntries(await Promise.all(FR011_TABLES.map(async table => [table, (await rows(table)).map(({ actor_id: _actorId, session_id: _sessionId, ...row }) => row)])))
    await write('delete from users where id=$1', [f.coordinator])
    for (const table of FR011_TABLES) {
      assert.equal((await db.query(`select actor_id from ${table} where wedding_id=$1`, [f.wedding])).rows[0].actor_id, null)
      assert.deepEqual((await rows(table)).map(({ actor_id: _actorId, session_id: _sessionId, ...row }) => row), retained[table], 'Legal author erasure retains the actual amendment tuple')
    }
    await write('delete from weddings where id=$1', [f.wedding]); await write('set constraints all immediate')
    for (const table of FR011_TABLES) assert.equal((await db.query(`select count(*)::int n from ${table} where wedding_id=$1`, [f.wedding])).rows[0].n, 0)
  } finally { await db.query('rollback') }
  assert.deepEqual(await snapshot(), lifecycleBefore)
  await write('delete from weddings where id=$1', [f.wedding])
  await write('delete from users where id=any($1::uuid[])', [[f.owner, f.vendorOwner, f.coordinator]])
  const cleaned = await fr011Catalog(unowned)
  for (const table of FR011_TABLES) assert.deepEqual(cleaned.snapshot.data[table], [])
  await migrate('up', FR011_LATEST); assert.deepEqual(await fr018State(), cleaned)
  assert.equal(fr011SqlRefusals, 39); assert.equal(fr011DownRefusals, 2)
  console.log(`FR011_POPULATED_PRESERVATION_PASSED nativeRefusals=${fr011SqlRefusals} exactGuardedDowns=${fr011DownRefusals} metadataVersionOnce=true ownCascade=true oldRowsIntact=true`)
}

const CURRENCY_MIGRATION = '1763835000000_payment_amendment_currency_names'
let currencyCycles = 0, currencyDowns = 0
async function currencyChecks() {
  return (await db.query("select c.oid::text oid,c.conrelid::text relation_oid,r.relname table_name,c.conname,c.contype,c.convalidated,c.condeferrable,c.condeferred,c.conkey::text column_keys,pg_get_constraintdef(c.oid,false) definition,pg_get_expr(c.conbin,c.conrelid,false) expression,a.attnum::text currency_column from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_attribute a on a.attrelid=r.oid and a.attname='currency' and not a.attisdropped where r.relnamespace='public'::regnamespace and r.relname in ('payment_corrections','payment_installment_edits') and c.conname in (r.relname||'_currency_check',r.relname||'_currency_rub') order by r.relname")).rows
}
function alignCurrencyArray(actual, expected, key) {
  assert.equal(actual.length, expected.length)
  const byKey = new Map(actual.map(row => [key(row), row]))
  assert.equal(byKey.size, actual.length); assert.equal(new Set(expected.map(key)).size, expected.length)
  return expected.map(row => { assert(byKey.has(key(row))); return byKey.get(key(row)) })
}
async function currencyInstalled(before, oldChecks) {
  const after = await fr018State(), current = await currencyChecks()
  assert.deepEqual(current, oldChecks.map(row => ({ ...row, conname: row.table_name + '_currency_rub' })), 'Rename preserves exact CHECK OID/expression/key/validation/deferral')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= LATEST).map(item => item.name))
  const own = after.snapshot.data.pgmigrations.filter(row => row.name === CURRENCY_MIGRATION)
  assert.equal(own.length, 1)
  const expected = structuredClone(before)
  expected.snapshot.data.pgmigrations.push(own[0])
  for (const check of oldChecks) {
    const constraints = expected.snapshot.schema.constraints.filter(row => row.table_name === check.table_name && row.conname === check.conname)
    assert.equal(constraints.length, 1); constraints[0].conname = check.table_name + '_currency_rub'
    const objects = expected.objects.filter(row => row.kind === 'constraint' && row.oid === check.oid && row.table_name === check.table_name && row.name === check.conname)
    assert.equal(objects.length, 1); objects[0].name = check.table_name + '_currency_rub'
  }
  const actual = structuredClone(after)
  // rows() orders JSON text, so inserting the one new journal ID can reorder its position.
  actual.snapshot.data.pgmigrations = alignCurrencyArray(actual.snapshot.data.pgmigrations, expected.snapshot.data.pgmigrations, row => String(row.id))
  actual.snapshot.schema.constraints = alignCurrencyArray(actual.snapshot.schema.constraints, expected.snapshot.schema.constraints, row => row.table_name + ':' + row.conname)
  actual.objects = alignCurrencyArray(actual.objects, expected.objects, row => row.kind + ':' + row.oid)
  assert.deepEqual(actual, expected, 'Only two CHECK name fields and the one new journal row may change; all rows/catalogues/OIDs/attributes remain exact')
  return after
}
async function currencyCycle(label) {
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= FR011_LATEST).map(item => item.name))
  const before = await fr018State(), oldChecks = await currencyChecks()
  assert.equal(oldChecks.length, 2)
  for (const row of oldChecks) {
    assert.equal(row.conname, row.table_name + '_currency_check'); assert.equal(row.contype, 'c'); assert(row.convalidated); assert.equal(row.condeferrable, false); assert.equal(row.condeferred, false)
    assert.equal(row.column_keys, '{' + row.currency_column + '}'); assert.equal(row.definition, "CHECK ((currency = 'RUB'::bpchar))")
  }
  for (let repeat = 0; repeat < 2; repeat++) {
    await migrate('up', LATEST); const after = await currencyInstalled(before, oldChecks)
    await migrate('up', LATEST); assert.deepEqual(await fr018State(), after)
    await migrate('down', CURRENCY_MIGRATION, undefined, true); currencyDowns++
    assert.deepEqual(await fr018State(), before, 'Inverse rename restores exact84 even with both immutable histories populated')
    assert.deepEqual(await currencyChecks(), oldChecks)
  }
  currencyCycles++; console.log('FR011_CURRENCY_CYCLE_PASSED label=' + label + ' actualUps=2 exactRepeats=2 preservingDowns=2')
}

const SOURCE_ERASURE_MIGRATION = '1763840000000_resource_source_erasure'
const SOURCE_ERASURE_FKS = [
  ['vendor_resources', 'vendor_resources_vendor_id_fkey'],
  ['vendor_resources', 'vendor_resources_person_user_id_fkey'],
  ['vendor_resources', 'vendor_resources_staff_member_id_fkey'],
  ['vendor_resources', 'vendor_resources_created_by_fkey'],
  ['vendor_staff_members', 'vendor_staff_members_vendor_id_fkey'],
  ['vendor_staff_members', 'vendor_staff_members_user_id_fkey'],
  ['vendor_staff_members', 'vendor_staff_members_invited_by_fkey'],
  ['vendor_staff_members', 'vendor_staff_members_accepted_session_id_fkey'],
]
async function sourceErasureInstalled(before) {
  const after = await fr018State(), expected = structuredClone(before)
  const journal = after.snapshot.data.pgmigrations.filter(row => row.name === SOURCE_ERASURE_MIGRATION)
  assert.equal(journal.length, 1); expected.snapshot.data.pgmigrations.push(journal[0])
  for (const [table, name] of SOURCE_ERASURE_FKS) {
    const matches = expected.snapshot.schema.constraints.filter(row => row.table_name === table && row.conname === name)
    assert.equal(matches.length, 1); const row = matches[0]
    assert.equal(row.contype, 'f'); assert.equal(row.convalidated, true); assert.equal(row.condeferrable, false); assert.equal(row.condeferred, false)
    row.condeferrable = true; row.condeferred = true; row.definition += ' DEFERRABLE INITIALLY DEFERRED'
  }
  const actual = structuredClone(after)
  actual.snapshot.data.pgmigrations = alignCurrencyArray(actual.snapshot.data.pgmigrations, expected.snapshot.data.pgmigrations, row => String(row.id))
  assert.deepEqual(actual, expected, 'Only eight FK deferral flags/definitions and one journal row may change; every public row, audit, object OID, attribute and other catalogue entry remains exact')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= SOURCE_ERASURE_LATEST).map(item => item.name)); return after
}
async function sourceErasureCycle() {
  const before = await fr018State()
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= LATEST).map(item => item.name))
  for (let cycle = 0; cycle < 2; cycle++) {
    await migrate('up', SOURCE_ERASURE_LATEST); const installed = await sourceErasureInstalled(before)
    await migrate('up', SOURCE_ERASURE_LATEST); assert.deepEqual(await fr018State(), installed)
    await migrate('down', SOURCE_ERASURE_MIGRATION, undefined, true)
    assert.deepEqual(await fr018State(), before, 'Timing-only down retains every populated row, history, audit and catalogue entry')
  }
  await migrate('up', SOURCE_ERASURE_LATEST); const installed = await sourceErasureInstalled(before)
  await migrate('up', SOURCE_ERASURE_LATEST); assert.deepEqual(await fr018State(), installed)
  console.log('RESOURCE_SOURCE_ERASURE_PRESERVATION_PASSED actualUps=3 exactRepeats=3 preservingDowns=2 finalSchema=86 changedFKs=8')
}

// R1.1 is an initially empty evidence ledger, not a booking/inventory writer.
const DAY_SCOPE_MIGRATION = '1763850000000_deal_day_scope_foundation'
const DAY_SCOPE_TABLES = ['deal_day_scope_heads', 'deal_day_scope_versions']
const DAY_SCOPE_FUNCTIONS = ['check_deal_day_scope_commit', 'deal_day_scope_matches_current', 'deal_day_scope_shape_valid',
  'protect_deal_day_scope_head', 'protect_deal_day_scope_history', 'protect_deal_day_scope_version']
let dayScopeEmptyCycles = 0, dayScopeSqlRefusals = 0, dayScopeDownRefusals = 0
async function dayScopeCatalog() {
  const constraints = (await db.query(`select k.oid::text oid,r.relname table_name,k.conname,k.contype,k.convalidated,k.condeferrable,k.condeferred,k.conindid::text index_oid,
    array(select a.attname::text from unnest(k.conkey) with ordinality x(attnum,n) join pg_attribute a on a.attrelid=k.conrelid and a.attnum=x.attnum order by x.n) as keys,
    target.relname target_table,array(select a.attname::text from unnest(k.confkey) with ordinality x(attnum,n) join pg_attribute a on a.attrelid=k.confrelid and a.attnum=x.attnum order by x.n) as target_keys,
    k.confupdtype,k.confdeltype,k.confmatchtype,pg_get_constraintdef(k.oid,true) definition
    from pg_constraint k join pg_class r on r.oid=k.conrelid left join pg_class target on target.oid=k.confrelid
    where k.conrelid=any($1::regclass[]) order by r.relname,k.conname`, [DAY_SCOPE_TABLES])).rows
  const functions = (await db.query(`select p.oid::text oid,p.proname,p.prosrc,p.provolatile,p.prosecdef,p.proisstrict,p.proretset,
    pg_get_function_identity_arguments(p.oid) arguments,p.prorettype::regtype::text result,l.lanname,pg_get_userbyid(p.proowner) owner,p.proacl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
    where n.nspname='public' and p.proname=any($1::text[]) order by p.proname`, [DAY_SCOPE_FUNCTIONS])).rows
  const fks = constraints.filter(c => c.contype === 'f')
  const triggers = (await db.query(`select t.oid::text oid,r.relname table_name,t.tgname,t.tgtype,t.tgenabled,t.tgisinternal,
    t.tgconstraint::text constraint_oid,t.tgdeferrable,t.tginitdeferred,p.proname,n.nspname function_schema
    from pg_trigger t join pg_class r on r.oid=t.tgrelid join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
    where t.tgrelid=any($1::regclass[]) or t.tgconstraint=any($2::oid[]) order by r.relname,t.tgname`, [DAY_SCOPE_TABLES, fks.map(c => c.oid)])).rows
  return { constraints, functions, triggers }
}
async function dayScopeInstalled(before) {
  const after = await fr018State(), catalog = await dayScopeCatalog(), schema = after.snapshot.schema
  assert.equal(Object.keys(before.snapshot.data).length, 105)
  assert.deepEqual(Object.keys(after.snapshot.data).sort(), [...Object.keys(before.snapshot.data), ...DAY_SCOPE_TABLES].sort())
  for (const table of DAY_SCOPE_TABLES) assert.deepEqual(after.snapshot.data[table], [], 'No inferred historical day membership')
  const constraintSpecs = [
    ['deal_day_scope_versions', 'p', ['id']], ['deal_day_scope_versions', 'u', ['wedding_id', 'deal_id', 'revision']],
    ['deal_day_scope_versions', 'u', ['wedding_id', 'deal_id', 'id']], ['deal_day_scope_versions', 'c',
      ['id', 'wedding_id', 'deal_id', 'slot_id', 'schema_version', 'revision', 'previous_version_id', 'origin_knowledge', 'operation', 'recorded_at', 'context_kind', 'event_id', 'performer_kind', 'vendor_id', 'binding_state', 'service_date', 'time_zone', 'day_id']],
    ['deal_day_scope_versions', 'f', ['wedding_id', 'deal_id'], 'deal_orders', ['wedding_id', 'deal_id'], false, 'c'],
    ['deal_day_scope_versions', 'f', ['wedding_id', 'deal_id', 'previous_version_id'], 'deal_day_scope_versions', ['wedding_id', 'deal_id', 'id'], true, 'a'],
    ['deal_day_scope_heads', 'p', ['deal_id']], ['deal_day_scope_heads', 'u', ['wedding_id', 'deal_id']],
    ['deal_day_scope_heads', 'f', ['wedding_id', 'deal_id'], 'deal_orders', ['wedding_id', 'deal_id'], false, 'c'],
    ['deal_day_scope_heads', 'f', ['wedding_id', 'deal_id', 'current_version_id'], 'deal_day_scope_versions', ['wedding_id', 'deal_id', 'id'], true, 'a'],
    ['deal_day_scope_versions', 't', [], null, [], true], ['deal_day_scope_heads', 't', [], null, [], true],
  ]
  const signature = value => JSON.stringify(value)
  const expectedConstraints = constraintSpecs.map(([table, kind, keys, target = null, targetKeys = [], deferred = false, action = ' ']) =>
    signature([table, kind, keys, target, targetKeys, deferred, action])).sort()
  assert.deepEqual(catalog.constraints.map(c => signature([c.table_name, c.contype, c.keys, c.target_table, c.target_keys, c.condeferrable, c.confdeltype])).sort(), expectedConstraints)
  assert.deepEqual(catalog.constraints.map(c => c.conname).sort(), [
    'check_deal_day_scope_heads', 'check_deal_day_scope_versions', 'deal_day_scope_shape',
    'deal_day_scope_heads_pkey', 'deal_day_scope_heads_wedding_id_deal_id_key', 'deal_day_scope_heads_wedding_id_deal_id_fkey',
    'deal_day_scope_heads_wedding_id_deal_id_current_version_id_fkey', 'deal_day_scope_versions_pkey',
    'deal_day_scope_versions_wedding_id_deal_id_revision_key', 'deal_day_scope_versions_wedding_id_deal_id_id_key',
    'deal_day_scope_versions_wedding_id_deal_id_fkey', 'deal_day_scope_versions_wedding_id_deal_id_previous_versio_fkey',
  ].sort())
  for (const c of catalog.constraints) {
    assert.equal(c.convalidated, true); assert.equal(c.condeferred, c.condeferrable)
    if (c.contype === 'f') { assert.equal(c.confupdtype, 'a'); assert.equal(c.confmatchtype, 's') }
    if (c.contype === 'c') {
      assert.equal(c.conname, 'deal_day_scope_shape')
      assert.equal(c.definition, 'CHECK (deal_day_scope_shape_valid(ROW(' + c.keys.join(', ') + ')::deal_day_scope_versions))')
    }
  }
  assert.deepEqual(catalog.functions.map(f => f.proname), DAY_SCOPE_FUNCTIONS)
  // Compare each installed body to the independently pinned, non-executed DDL text.
  const ddl = readFileSync(resolve(migrationsDir, DAY_SCOPE_MIGRATION + '.cjs'), 'utf8')
  for (const f of catalog.functions) {
    const bodies = [...ddl.matchAll(new RegExp('create function ' + f.proname + '\\b[\\s\\S]*?as \\$\\$([\\s\\S]*?)\\$\\$;', 'gi'))]
    assert.equal(bodies.length, 1); assert.equal(f.prosrc.trim(), bodies[0][1].trim())
    const shape = f.proname === 'deal_day_scope_shape_valid', current = f.proname === 'deal_day_scope_matches_current'
    assert.equal(f.arguments, shape || current ? 'v deal_day_scope_versions' : '')
    assert.equal(f.result, shape || current ? 'boolean' : 'trigger'); assert.equal(f.lanname, shape ? 'sql' : 'plpgsql')
    assert.equal(f.provolatile, shape ? 'i' : current ? 's' : 'v'); assert.equal(f.owner, drillIdentity.principal)
    assert.equal(f.prosecdef, false); assert.equal(f.proisstrict, false); assert.equal(f.proretset, false); assert.equal(f.proacl, null)
  }
  const customSpecs = [
    ['deal_day_scope_versions', 'protect_deal_day_scope_version', 7, false, 'protect_deal_day_scope_version'],
    ['deal_day_scope_versions', 'protect_deal_day_scope_history', 27, false, 'protect_deal_day_scope_history'],
    ['deal_day_scope_versions', 'check_deal_day_scope_versions', 5, true, 'check_deal_day_scope_commit'],
    ['deal_day_scope_heads', 'protect_deal_day_scope_head_erasure', 11, false, 'protect_deal_day_scope_history'],
    ['deal_day_scope_heads', 'protect_deal_day_scope_head', 23, false, 'protect_deal_day_scope_head'],
    ['deal_day_scope_heads', 'check_deal_day_scope_heads', 21, true, 'check_deal_day_scope_commit'],
  ]
  const custom = catalog.triggers.filter(t => !t.tgisinternal), internal = catalog.triggers.filter(t => t.tgisinternal)
  assert.deepEqual(custom.map(t => signature([t.table_name, t.tgname, t.tgtype, t.tgdeferrable, t.proname])).sort(), customSpecs.map(signature).sort())
  for (const t of custom.filter(t => t.tgdeferrable)) {
    const support = catalog.constraints.filter(c => c.contype === 't' && c.oid === t.constraint_oid && c.table_name === t.table_name && c.conname === t.tgname)
    assert.equal(support.length, 1)
  }
  assert.equal(internal.length, 16)
  for (const fk of catalog.constraints.filter(c => c.contype === 'f')) {
    const actual = internal.filter(t => t.constraint_oid === fk.oid)
    const expected = [
      [fk.table_name, 5, 'RI_FKey_check_ins', fk.condeferrable], [fk.table_name, 17, 'RI_FKey_check_upd', fk.condeferrable],
      [fk.target_table, 9, fk.confdeltype === 'c' ? 'RI_FKey_cascade_del' : 'RI_FKey_noaction_del', fk.confdeltype === 'c' ? false : fk.condeferrable],
      [fk.target_table, 17, 'RI_FKey_noaction_upd', fk.condeferrable],
    ]
    assert.deepEqual(actual.map(t => signature([t.table_name, t.tgtype, t.proname, t.tgdeferrable])).sort(), expected.map(signature).sort())
  }
  for (const t of catalog.triggers) { assert.equal(t.tgenabled, 'O'); assert.equal(t.tginitdeferred, t.tgdeferrable); assert.equal(t.function_schema, t.tgisinternal ? 'pg_catalog' : 'public') }
  const indexes = schema.indexes.filter(i => DAY_SCOPE_TABLES.includes(i.tablename))
  const unique = catalog.constraints.filter(c => ['p', 'u'].includes(c.contype))
  assert.equal(indexes.length, 5); assert.deepEqual(indexes.map(i => i.indexname).sort(), unique.map(c => c.conname).sort())
  for (const index of indexes) {
    const c = unique.find(c => c.conname === index.indexname); assert(c); assert.equal(index.tablename, c.table_name)
    assert.equal(index.indexdef, 'CREATE UNIQUE INDEX ' + c.conname + ' ON public.' + c.table_name + ' USING btree (' + c.keys.join(', ') + ')')
    const objects = after.objects.filter(o => o.kind === 'relation' && o.name === index.indexname && o.table_name === index.indexname)
    assert.equal(objects.length, 1); assert.equal(objects[0].oid, c.index_oid)
    assert.deepEqual(after.attributes.filter(a => a.table_name === index.indexname), c.keys.map((key, position) => ({
      table_name: index.indexname, table_oid: c.index_oid, attnum: position + 1, attname: key, attisdropped: false,
      atttypid: key === 'revision' ? '20' : '2950', attnotnull: false, atthasdef: false, attidentity: '', attgenerated: '', attacl: null,
    })), 'Each new constraint-backed index has exactly its validated key attributes/types/flags and native OID')
    assert.deepEqual(schema.columnMetadata.filter(a => a.relname === index.indexname), c.keys.map(key => ({
      relname: index.indexname, attname: key, attacl: null, comment: null,
    })), 'Each new index column metadata row is checked before its exact projection')
  }
  const relations = [...DAY_SCOPE_TABLES, ...indexes.map(i => i.indexname)]
  const types = [...DAY_SCOPE_TABLES, ...DAY_SCOPE_TABLES.map(t => '_' + t)]
  const columnSpecs = {
    deal_day_scope_heads: [['deal_id', 'uuid', 'NO'], ['wedding_id', 'uuid', 'NO'], ['revision', 'int8', 'NO'], ['current_version_id', 'uuid', 'NO']],
    deal_day_scope_versions: [['id', 'uuid', 'NO'], ['wedding_id', 'uuid', 'NO'], ['deal_id', 'uuid', 'NO'], ['slot_id', 'uuid', 'NO'], ['schema_version', 'int2', 'NO'], ['revision', 'int8', 'NO'],
      ['previous_version_id', 'uuid', 'YES'], ['origin_knowledge', 'text', 'YES'], ['operation', 'text', 'NO'], ['recorded_at', 'timestamptz', 'NO'],
      ['context_kind', 'text', 'NO'], ['event_id', 'uuid', 'YES'], ['performer_kind', 'text', 'NO'], ['vendor_id', 'uuid', 'YES'],
      ['binding_state', 'text', 'NO'], ['service_date', 'date', 'YES'], ['time_zone', 'text', 'YES'], ['day_id', 'uuid', 'YES']],
  }
  for (const table of DAY_SCOPE_TABLES) assert.deepEqual(schema.columns.filter(c => c.table_name === table).map(c => [c.column_name, c.udt_name, c.is_nullable]), columnSpecs[table])
  const allowedObjects = new Set([
    ...after.objects.filter(o => o.kind === 'relation' && relations.includes(o.name)),
    ...after.objects.filter(o => o.kind === 'type' && types.includes(o.name)),
    ...catalog.constraints.map(c => ({ kind: 'constraint', oid: c.oid })),
    ...catalog.functions.map(f => ({ kind: 'function', oid: f.oid })), ...catalog.triggers.map(t => ({ kind: 'trigger', oid: t.oid })),
  ].map(o => o.kind + ':' + o.oid))
  assert.equal(allowedObjects.size, 7 + 4 + 12 + 6 + 22)
  assert(before.objects.every(o => !allowedObjects.has(o.kind + ':' + o.oid)))
  const projected = structuredClone(after)
  for (const table of DAY_SCOPE_TABLES) delete projected.snapshot.data[table]
  const newJournal = projected.snapshot.data.pgmigrations.filter(row => row.name === DAY_SCOPE_MIGRATION)
  assert.equal(newJournal.length, 1)
  projected.snapshot.data.pgmigrations = alignCurrencyArray(projected.snapshot.data.pgmigrations.filter(row => row.name !== DAY_SCOPE_MIGRATION), before.snapshot.data.pgmigrations, row => String(row.id))
  const filters = { relations: r => relations.includes(r.relname), columns: r => DAY_SCOPE_TABLES.includes(r.table_name),
    columnMetadata: r => relations.includes(r.relname), constraints: r => DAY_SCOPE_TABLES.includes(r.table_name), indexes: r => DAY_SCOPE_TABLES.includes(r.tablename),
    triggers: r => DAY_SCOPE_TABLES.includes(r.table_name), functions: r => DAY_SCOPE_FUNCTIONS.includes(r.proname), types: r => types.includes(r.typname) }
  for (const [key, isNew] of Object.entries(filters)) projected.snapshot.schema[key] = projected.snapshot.schema[key].filter(row => !isNew(row))
  projected.objects = projected.objects.filter(o => !allowedObjects.has(o.kind + ':' + o.oid))
  projected.attributes = projected.attributes.filter(a => !relations.includes(a.table_name))
  assert.deepEqual(projected, before, 'Only two empty tables, their closed catalogue and RI parent triggers plus one journal row may be added; all old105 rows/OIDs/attributes remain exact')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= DAY_SCOPE_LATEST).map(item => item.name)); return after
}
async function dayScopeEmptyCycle() {
  const before84 = await fr018State(), checks = await currencyChecks()
  await migrate('up', LATEST); const before85 = await currencyInstalled(before84, checks)
  await migrate('up', SOURCE_ERASURE_LATEST); const before86 = await sourceErasureInstalled(before85)
  await migrate('up', DAY_SCOPE_LATEST); const installed = await dayScopeInstalled(before86)
  await migrate('up', DAY_SCOPE_LATEST); assert.deepEqual(await fr018State(), installed)
  await migrate('down', DAY_SCOPE_MIGRATION, undefined, true); assert.deepEqual(await fr018State(), before86)
  await migrate('down', SOURCE_ERASURE_MIGRATION, undefined, true); assert.deepEqual(await fr018State(), before85)
  await migrate('down', CURRENCY_MIGRATION, undefined, true); assert.deepEqual(await fr018State(), before84)
  dayScopeEmptyCycles++; console.log('DAY_SCOPE_EMPTY_CYCLE_PASSED exact87Repeat=true emptyEvidenceDown87=true staging86and85Restored=true')
}
async function dayScopePopulatedCycle(f) {
  const before86 = await fr018State()
  await migrate('up', DAY_SCOPE_LATEST); const installed = await dayScopeInstalled(before86)
  await migrate('up', DAY_SCOPE_LATEST); assert.deepEqual(await fr018State(), installed)
  const root = (await db.query(`select d.state,d.vendor_id,d.external_name,s.program_event_id,s.deal_id,w.date::text,w.tz,e.id event_id,e.date::text event_date,e.time_zone
    from deals d join slots s on s.id=d.slot_id and s.wedding_id=d.wedding_id join weddings w on w.id=d.wedding_id
    join wedding_events e on e.wedding_id=w.id and e.is_main where d.id=$1`, [f.externalDeal])).rows
  assert.equal(root.length, 1); const live = root[0]
  assert.equal(live.state, 'booked'); assert.equal(live.vendor_id, null); assert.equal(live.external_name, 'Synthetic external host')
  assert.equal(live.program_event_id, null); assert.equal(live.deal_id, f.externalDeal); assert.equal(live.event_id, f.mainEvent)
  assert.equal(live.date, live.event_date); assert.equal(live.tz, live.time_zone)
  const first = randomUUID(), next = randomUUID()
  const insert = `insert into deal_day_scope_versions(id,wedding_id,deal_id,slot_id,revision,previous_version_id,origin_knowledge,operation,context_kind,event_id,performer_kind,binding_state,service_date,time_zone)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`
  const unknown = [first, f.wedding, f.externalDeal, f.externalSlot, 1, null, 'legacy_unknown', 'observe', 'unknown', null, 'unknown', 'unknown', null, null]
  const acquire = (id, revision, previous) => [id, f.wedding, f.externalDeal, f.externalSlot, revision, previous, null, 'acquire', 'implicit_main', live.event_id, 'external', 'external', live.date, live.tz]
  await write('begin')
  try {
    await write(insert, unknown)
    await write('insert into deal_day_scope_heads(deal_id,wedding_id,revision,current_version_id) values($1,$2,1,$3)', [f.externalDeal, f.wedding, first])
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  const firstBytes = await rows('deal_day_scope_versions')
  await write('begin')
  try {
    await write(insert, acquire(next, 2, first))
    await write('update deal_day_scope_heads set revision=2,current_version_id=$2 where deal_id=$1', [f.externalDeal, next])
    await write('commit')
  } catch (error) { await db.query('rollback'); throw error }
  assert.deepEqual((await rows('deal_day_scope_versions')).filter(v => v.id === first), firstBytes, 'First unknown observation never becomes a guessed historic binding')
  const history = await fr018State(), expected = structuredClone(installed)
  expected.snapshot.data.deal_day_scope_versions = history.snapshot.data.deal_day_scope_versions
  expected.snapshot.data.deal_day_scope_heads = history.snapshot.data.deal_day_scope_heads
  assert.equal(expected.snapshot.data.deal_day_scope_versions.length, 2); assert.equal(expected.snapshot.data.deal_day_scope_heads.length, 1)
  assert.deepEqual(history, expected, 'Ledger writes do not mutate any old financial/day/order/resource/audit row or metadata')
  const refuse = async (label, sql, values, constraint, atCommit = false) => {
    const before = await fr018State()
    await expectSqlRefusal('day-scope', label, sql, values, '23514', undefined, atCommit, constraint)
    assert.deepEqual(await fr018State(), before); dayScopeSqlRefusals++
  }
  await refuse('immutable version update', 'update deal_day_scope_versions set operation=operation where id=$1', [first], 'deal_day_scope_versions_immutable')
  await refuse('live root cannot erase its head', 'delete from deal_day_scope_heads where deal_id=$1', [f.externalDeal], 'deal_day_scope_versions_immutable')
  await refuse('live root cannot erase its financial parent', 'delete from deal_orders where deal_id=$1', [f.externalDeal], 'deal_day_scope_versions_immutable')
  await refuse('exact predecessor revision', insert, acquire(randomUUID(), 4, next), 'deal_day_scope_chain')
  const badZone = acquire(randomUUID(), 3, next); badZone[13] = 'Invented/Not_A_Zone'
  await refuse('closed real time zone', insert, badZone, 'deal_day_scope_time_zone')
  const badShape = acquire(randomUUID(), 3, next); badShape[8] = null
  await refuse('SQL NULL cannot pass a shape', insert, badShape, 'deal_day_scope_shape')
  const badCurrent = acquire(randomUUID(), 3, next); badCurrent[12] = '2040-01-01'
  await refuse('observed tuple must match current root', insert, badCurrent, 'deal_day_scope_current')
  const foreignEvent = acquire(randomUUID(), 3, next); foreignEvent[8] = 'unknown'; foreignEvent[9] = f.secondEvent
  await refuse('unknown context cannot carry a different current event', insert, foreignEvent, 'deal_day_scope_current')
  let insertedBeforeCommit = false
  await refuse('orphan version reaches actual deferred COMMIT', async () => {
    await write(insert, acquire(randomUUID(), 3, next)); await write('select 1'); insertedBeforeCommit = true
  }, undefined, 'deal_day_scope_chain', true)
  assert.equal(insertedBeforeCommit, true)
  await migrate('up', DAY_SCOPE_LATEST); assert.deepEqual(await fr018State(), history, 'Repeat up preserves populated evidence byte-for-byte')
  const down = await migrate('down', DAY_SCOPE_MIGRATION, 'Day scope evidence exists; use a preserving forward migration', true)
  assert(/code:\s*['"]23514['"]/.test(down.output)); assert(down.output.includes('deal_day_scope_preserving_down'))
  assert.deepEqual(await fr018State(), history, 'Exact native87 down refuses atomically without erasing evidence or touching old105/audit/catalogue')
  dayScopeDownRefusals++
  assert.equal(dayScopeEmptyCycles, 1); assert.equal(dayScopeSqlRefusals, 9); assert.equal(dayScopeDownRefusals, 1)
  console.log('DAY_SCOPE_FOUNDATION_PRESERVATION_PASSED actualUps=2 emptyEvidenceRepeats=2 populatedEvidenceRepeat=1 emptyDown=1 guardedDown=1 namedSQLRefusals=9 deferredCommit=1 finalSchema=87 noBookingOrInventoryAuthority=true')
}

try {
  await safety()
  assert.equal((await db.query("select count(*)::int as count from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'")).rows[0].count, 0, 'Initial public schema must be empty, including pgmigrations')
  assert.equal((await db.query("select count(*)::int as count from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")).rows[0].count, 0, 'Initial public functions must also be empty')
  assert.equal((await db.query("select count(*)::int as count from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public'")).rows[0].count, 0, 'Initial public types must also be empty')
  console.log(`Verified exact isolated database ${DATABASE} on explicit disposable port ${selectedPort}; approved range ${FIRST}..${OSS_PRODUCT_LATEST}`)
  const inheritedNames = manifest.filter(item => Number(item.name.slice(0, 13)) < FIRST).map(item => item.name)
  await migrate('up', Number(inheritedNames.at(-1).slice(0, 13)))
  const inheritedSchema = (await snapshot()).schema
  await migrate('up', PLANB_LATEST)
  assert.deepEqual((await db.query('select singleton,installed_btree_gist from ecosystem_resource_schema')).rows, [{ singleton: true, installed_btree_gist: true }], 'This fresh database has no preexisting btree_gist')
  assert.equal((await db.query("select extversion from pg_extension where extname='btree_gist'")).rows[0].extversion, '1.7', 'Measure the exact local extension version; this is not a production claim')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PLANB_LATEST).map(item => item.name))
  await planbEmptyCycle()
  const clean = await fixture(false)
  assert.deepEqual((await db.query('select attention_mode,attention_version::text,attention_coordinator_user_id from weddings where id=$1', [clean.wedding])).rows[0], { attention_mode: 'essential', attention_version: '1', attention_coordinator_user_id: null })
  assert.equal((await db.query('select urgent_incidents from notification_prefs where user_id=$1', [clean.owner])).rows[0].urgent_incidents, false)
  assert.deepEqual((await db.query('select source,version::text,brief from deal_orders order by deal_id')).rows.map(row => ({ ...row })), [{ source: 'legacy', version: '1', brief: null }, { source: 'legacy', version: '1', brief: null }])
  assert.equal((await db.query('select count(*)::int as count from order_parts')).rows[0].count, 0)
  assert.equal((await db.query('select count(*)::int as count from order_assignments')).rows[0].count, 0)
  assert.deepEqual((await db.query('select resource_plan_revision::text,resource_plan_id from deal_orders order by deal_id')).rows,
    [{ resource_plan_revision: '0', resource_plan_id: null }, { resource_plan_revision: '0', resource_plan_id: null }], 'Clean legacy orders must not infer a plan')
  for (const table of ['deal_resource_commitments', 'deal_resource_commitment_versions', 'deal_resource_commitment_members', 'resource_allocations', 'resource_conflict_keys']) {
    assert.equal((await db.query(`select 1 from ${quote(table)}`)).rowCount, 0, 'Clean legacy deals must not infer resource commitments, membership or allocation')
  }
  await write('delete from weddings where id=$1', [clean.wedding])
  await write('delete from users where id=any($1::uuid[])', [[clean.owner, clean.vendorOwner, clean.coordinator]])
  await assertNoBusinessData()
  const cleanSnapshot = await snapshot()
  await migrate('up', PLANB_LATEST)
  assert.deepEqual(await snapshot(), cleanSnapshot, 'Repeated clean up must be a real no-op')
  await fr011EmptyCycle()
  for (const table of FR011_TABLES) assert.equal((await db.query(`select count(*)::int n from ${table}`)).rows[0].n, 0)
  await currencyCycle('empty')
  await dayScopeEmptyCycle()
  await runCalendarBoundsEmptyCycle({ db, write, migrate, fr018State, assertJournal,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= CALENDAR_BOUNDS_LATEST), migrationsDir })
  // The inherited94 helper deliberately returns to84. Build and measure the
  // actual94 baseline before exercising only the newly introduced95 file.
  await migrate('up', CALENDAR_BOUNDS_LATEST)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= CALENDAR_BOUNDS_LATEST).map(item => item.name))
  const boundsEmptySchema = (await snapshot()).schema
  await migrate('up', ADOPTION_LATEST)
  const adoptionEmpty = await snapshot()
  await migrate('up', ADOPTION_LATEST)
  assert.deepEqual(await snapshot(), adoptionEmpty, 'Repeated adoption up must be a real no-op')
  await migrate('down', '1763930000000_legacy_calendar_adoption', undefined, true)
  assert.deepEqual((await snapshot()).schema, boundsEmptySchema, 'Adoption empty down must restore the exact schema94 definitions')
  await migrate('up', ADOPTION_LATEST)
  await migrate('down', '1763930000000_legacy_calendar_adoption', undefined, true)
  assert.deepEqual((await snapshot()).schema, boundsEmptySchema, 'Repeated adoption empty down must restore the exact schema94 definitions again')
  await runOssProductEmptyCycle({ db, migrate, snapshot })
  await migrate('up', OSS_PRODUCT_LATEST)
  await runCalendarAdoptionAuditCycle({ db, migrate, snapshot }, 'empty')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= AUDIT_LATEST).map(item => item.name))
  await runManagedMediaCycle({ db, migrate, snapshot }, 'empty')
  await runManagedAlbumCycle({ db, migrate, snapshot }, 'empty')
  await runManagedContractCycle({ db, migrate, snapshot })
  await runPlanBBatchCycle({ migrate, snapshot })
  await runPlanBScenarioCycle({ db, migrate, snapshot })
  await migrate('up', PLANB_SCENARIOS_LATEST)
  await runPlanBGuestAddressCycle({ db, migrate, snapshot })
  await migrate('up', PLANB_GUEST_ADDRESS_LATEST)
  await runDayXCoordinationCycle({ db, migrate, snapshot })
  await migrate('up', DAYX_COORDINATION_LATEST)
  await runPlanBUrgentEventCycle({ db, migrate, snapshot })
  await migrate('down', DAYX_COORDINATION_MIGRATION, undefined, true)
  await migrate('down', PLANB_GUEST_ADDRESS_MIGRATION, undefined, true)
  await migrate('down', PLANB_SCENARIOS_MIGRATION, undefined, true)
  await migrate('down', PLANB_BATCH_MIGRATION, undefined, true)
  await migrate('down', CONTRACT_MIGRATION, undefined, true)
  await migrate('down', ALBUM_MIGRATION, undefined, true)
  await migrate('down', MEDIA_MIGRATION, undefined, true)
  await migrate('down', AUDIT_MIGRATION, undefined, true)
  await migrate('down', '1764810000000_tilly_task_actions', undefined, true)
  await migrate('down', '1764800000000_invitation_designs', undefined, true)
  await migrate('down', '1763930000000_legacy_calendar_adoption', undefined, true)
  assert.deepEqual((await snapshot()).schema, boundsEmptySchema, 'OSS empty cycles and adoption down restore exact schema94 before historical populated stages')
  await migrate('down', FIRST)
  await assertJournal(inheritedNames)
  assert.deepEqual((await snapshot()).schema, inheritedSchema, 'Empty rollback must restore inherited definitions, comments and ownership')
  assert.equal((await db.query("select to_regclass('public.deal_orders') as orders,to_regclass('public.notification_push_deliveries') as deliveries")).rows[0].orders, null)
  assert.equal((await columns('weddings')).includes('attention_mode'), false)
  assert.equal((await db.query("select 1 from pg_extension where extname='btree_gist'")).rowCount, 0, 'Only the migration-owned extension must be removed on empty down')
  console.log('Empty own-data rollback passed without touching inherited migration history')

  // A second actual empty cycle checks an extension installed before the
  // migration. It must preserve its definition, identity, ownership and members.
  await write('create extension btree_gist')
  const preexistingSchema = (await snapshot()).schema
  await migrate('up', PLANB_LATEST)
  assert.deepEqual((await db.query('select singleton,installed_btree_gist from ecosystem_resource_schema')).rows, [{ singleton: true, installed_btree_gist: false }])
  await assertNoBusinessData()
  await migrate('down', FIRST)
  await assertJournal(inheritedNames)
  assert.deepEqual((await snapshot()).schema, preexistingSchema, 'Preexisting btree_gist and every inherited metadata record must survive empty rollback')
  console.log('Both extension ownership cycles passed: migration-owned btree_gist 1.7 removed, preexisting btree_gist 1.7 preserved with full metadata')

  const f = await fixture(true)
  const layout = {}
  for (const table of legacyTables) layout[table] = await columns(table)
  const inherited = await legacySnapshot(layout)
  const totalSql = "select coalesce(sum(case when kind='refund' then -amount else amount end),0)::text as paid from payments where status<>'cancelled'"
  assert.equal((await db.query(totalSql)).rows[0].paid, '24000000') // 20,000,000 + 7,000,000 - 3,000,000 kopecks.
  await migrate('up', PREPLAN)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PREPLAN).map(item => item.name))
  assert.deepEqual(await legacySnapshot(layout), inherited, 'Inherited identities, money, occupancy, programs and receipts must remain byte-for-byte equivalent')
  assert.equal((await db.query(totalSql)).rows[0].paid, '24000000')
  assert.deepEqual((await db.query('select id,push_disposition,delivery_time_zone from notifications order by id')).rows,
    [{ id: f.pushedNotification, push_disposition: 'processed', delivery_time_zone: null }, { id: f.plannedNotification, push_disposition: 'planned', delivery_time_zone: null }].sort((a, b) => a.id.localeCompare(b.id)))
  assert.equal((await db.query('select count(*)::int as count from order_assignments')).rows[0].count, 0)
  assert.equal((await db.query('select count(*)::int as count from order_parts')).rows[0].count, 0)
  assert.deepEqual((await db.query('select guest_id,status,source,version::text from event_guest_participation where program_event_id=$1 order by guest_id', [f.mainEvent])).rows,
    [{ guest_id: f.guestYes, status: 'attending', source: 'legacy_main_rsvp', version: '1' }, { guest_id: f.guestNo, status: 'declined', source: 'legacy_main_rsvp', version: '1' }, { guest_id: f.guestUnknown, status: 'unknown', source: 'legacy_main_rsvp', version: '1' }].sort((a, b) => a.guest_id.localeCompare(b.guest_id)))
  assert.equal((await db.query('select count(*)::int as count from event_guest_participation where program_event_id=$1', [f.secondEvent])).rows[0].count, 0, 'No main RSVP may be fabricated for day two; participation remains unknown')
  assert.equal((await db.query('select count(*)::int as count from vendor_program_acknowledgments')).rows[0].count, 1)
  assert.equal((await db.query('select count(*)::int as count from external_program_acknowledgments')).rows[0].count, 1)
  const upgraded = await snapshot()
  await migrate('up', PREPLAN)
  assert.deepEqual(await snapshot(), upgraded, 'Repeated populated up must not duplicate records or alter history')
  console.log('Populated inherited upgrade and repeat passed; net paid 24000000 kopecks, main-only RSVP and both receipt types preserved')

  await write('insert into notification_push_deliveries(notification_id,subscription_id) values($1,$2)', [f.plannedNotification, f.subscription])
  await expectAtomicRefusal('Cannot discard notification delivery history')
  await write('delete from notification_push_deliveries where notification_id=$1 and subscription_id=$2', [f.plannedNotification, f.subscription])
  await write("update deal_orders set source='structured',brief_category_id='photo',brief='{}'::jsonb where deal_id=$1", [f.deal])
  await expectAtomicRefusal('Cannot remove structured order or participation history')
  const assignment = randomUUID()
  await write("insert into order_assignments(id,wedding_id,deal_id,slot_id,program_event_id,source,label,created_by) values($1,$2,$3,$4,$5,'structured','Synthetic ceremony work',$6)", [assignment, f.wedding, f.deal, f.slot, f.mainEvent, f.owner])
  await expectAtomicRefusal('Cannot restore immediate checks with structured order dependencies')
  await termsFixture(f, assignment)
  // Run earlier guard probes before staff seeding so a later staff guard
  // cannot mask them. Empty 355 down then gives a real old schema for legacy
  // fixture creation; no invitation identity history exists at this point.
  assert.equal((await db.query('select count(*)::int as count from vendor_staff_members')).rows[0].count, 0)
  await migrate('down', 1763550000000)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PRE_IDENTITY).map(item => item.name))
  assert.equal((await columns('vendor_staff_members')).includes('invite_binding_known'), false)
  await seedStaffHistoryBeforeIdentity(f)
  const oldStaffColumns = await columns('vendor_staff_members'), oldStaff = await rows('vendor_staff_members', oldStaffColumns)
  const beforeIdentity = await snapshot()
  await migrate('up', PREPLAN)
  const afterIdentity = await snapshot()
  for (const [table, data] of Object.entries(beforeIdentity.data)) {
    if (table !== 'pgmigrations' && table !== 'vendor_staff_members') assert.deepEqual(afterIdentity.data[table], data, `355 upgrade must not change any existing ${table} rows`)
  }
  assert.deepEqual(await rows('vendor_staff_members', oldStaffColumns), oldStaff, 'Existing acceptance/author/session/token/version facts must remain unchanged; migration creates no acceptance or audit')
  assert.deepEqual((await db.query('select id,invite_target_user_id,invite_binding_known from vendor_staff_members order by id')).rows,
    [f.legacyMember, f.legacyInvitation].sort().map(id => ({ id, invite_target_user_id: null, invite_binding_known: false })), 'Never infer original open or targeted addressing from inherited user_id')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= PREPLAN).map(item => item.name))
  console.log('Real populated 351 -> 355 upgrade preserved every existing row/acceptance/audit; historical active and pending invitation addressing explicitly unknown')
  await staffAndResourceFixture(f, assignment)
  await invitationIdentityFixture(f)
  const withTerms = await snapshot()
  await migrate('up', PREPLAN)
  assert.deepEqual(await snapshot(), withTerms, 'Repeated up must preserve immutable terms, synthetic receipts, pointers and every prior history row')
  assert.deepEqual(await legacySnapshot(layout), inherited, 'Terms fixtures and refusal/repeat probes must preserve the inherited financial and program history')
  assert.equal((await db.query(totalSql)).rows[0].paid, '24000000')
  assert.equal(termsNegativeCount + staffNegativeCount + resourceNegativeCount + invitationNegativeCount, 51, 'Preserve all original SQL negative controls')
  assert.equal(atomicDownCount, 9, 'Preserve all original exact CLI guarded-down controls')

  // Upgrade real populated 355 history, including immutable schema1 terms,
  // receipts, known/unknown staff bindings and explicit resource windows.
  const prePlanLayout = {}
  for (const table of Object.keys(withTerms.data)) prePlanLayout[table] = await columns(table)
  await migrate('up', 1763600000000)
  for (const [table, data] of Object.entries(withTerms.data)) {
    if (table !== 'pgmigrations') assert.deepEqual(await rows(table, prePlanLayout[table]), data, `355 -> 360 must preserve all existing ${table} facts`)
  }
  assert.equal((await db.query('select 1 from deal_resource_plan_versions')).rowCount, 0, 'No plan may be inferred from legacy booking or resource policy')
  assert.equal((await db.query('select 1 from deal_orders where resource_plan_id is not null or resource_plan_revision<>0')).rowCount, 0)
  assert.equal((await db.query('select 1 from deal_terms_versions where resource_plan_id is not null')).rowCount, 0, 'Schema1 terms retain unknown resource selection')
  assert.deepEqual(await legacySnapshot(layout), inherited)
  const noPlanUpgrade = await snapshot()
  await migrate('up', 1763600000000)
  assert.deepEqual(await snapshot(), noPlanUpgrade, 'Actual populated no-plan repeat is unchanged')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= 1763600000000).map(item => item.name))
  console.log('Actual populated 355 -> 360 upgrade retained all staff/resources/schema1-terms/receipts with plan head zero and no inferred selection or reservation')
  const plan = await planFixture(f, assignment, true)
  await planTermsFixture(f, plan, true)
  await expectAtomicRefusal('resource plan or acceptance history exists; use a preserving forward migration', 1763600000000)
  const beforeIntegrity = await snapshot(), integrityLayout = {}
  for (const table of Object.keys(beforeIntegrity.data)) integrityLayout[table] = await columns(table)
  await migrate('up', PRECOMMITMENT)
  for (const [table, data] of Object.entries(beforeIntegrity.data)) {
    if (table !== 'pgmigrations') assert.deepEqual(await rows(table, integrityLayout[table]), data, `360 -> 361 must preserve explicit ${table} history`)
  }
  assert.deepEqual((await db.query('select resource_plan_revision::text,resource_plan_id,version::text from deal_orders where deal_id=$1', [f.deal])).rows[0],
    { resource_plan_revision: '1', resource_plan_id: plan.plan, version: plan.nextVersion }, '361 preserves the explicitly created head; it does not fabricate a plan')
  await planIntegrityProbes(plan)
  await expectAtomicRefusal('resource plan integrity protects history; use a preserving forward migration', 1763610000000)
  assert.equal(planNegativeCount, 17, 'All new SQL negative controls must execute')
  assert.equal(atomicDownCount, 11, 'Original nine plus actual independent 360 and 361 guarded downs must execute')
  await planWeddingCascade(f)
  const withPlan = await snapshot()
  await migrate('up', PRECOMMITMENT)
  assert.deepEqual(await snapshot(), withPlan, 'Repeated latest up preserves private plan bytes, safe public projection, scoped schema2 terms and synthetic receipt history')
  assert.deepEqual(await legacySnapshot(layout), inherited)
  assert.equal((await db.query(totalSql)).rows[0].paid, '24000000')

  // Seed an explicit pre-ledger inventory fact under the real 361 schema.
  // This must be copied to legacy_used, never reset to zero or reconstructed
  // from old day bookings, plans, synthetic receipts or guessed concurrency.
  const inheritedWindow = (await db.query(`select w.id,w.used from resource_capacity_windows w join vendor_resources r on r.id=w.resource_id
    where r.vendor_id=$1 and w.starts_at='2027-06-14T08:00:00Z'`, [f.vendor])).rows
  assert.equal(inheritedWindow.length, 1)
  assert.equal(inheritedWindow[0].used, 0)
  await write('update resource_capacity_windows set used=3 where id=$1', [inheritedWindow[0].id])
  const beforeCommitments = await snapshot(), commitmentLayout = {}
  for (const table of Object.keys(beforeCommitments.data)) commitmentLayout[table] = await columns(table)
  await migrate('up', PRE_INVENTORY)
  for (const [table, data] of Object.entries(beforeCommitments.data)) {
    if (table !== 'pgmigrations') assert.deepEqual(await rows(table, commitmentLayout[table]), data, `361 -> 369 must retain every prior ${table} value`)
  }
  const baselineRows = (await db.query('select id,used,legacy_used from resource_capacity_windows order by id')).rows
  assert.deepEqual(baselineRows, beforeCommitments.data.resource_capacity_windows.map(w => ({ id: w.id, used: w.used, legacy_used: w.used })).sort((a, b) => a.id.localeCompare(b.id)),
    '365 copies exact inherited used into baseline, including the positive inventory fact')
  await windowCounter(inheritedWindow[0].id, 3, 3)
  for (const table of ['deal_resource_commitments', 'deal_resource_commitment_versions', 'deal_resource_commitment_members', 'resource_allocations', 'resource_conflict_keys']) {
    assert.equal((await db.query(`select 1 from ${quote(table)}`)).rowCount, 0, 'Existing paid deals/plan/schema2 receipts do not manufacture a resource reservation')
  }
  const scopedHistoryReferences = (await db.query(`select condeferrable,condeferred from pg_constraint where contype='f' and
    ((conrelid='deal_resource_commitment_versions'::regclass and confrelid in
      ('deal_terms_versions'::regclass,'deal_resource_plan_versions'::regclass,'deal_resource_commitment_versions'::regclass)) or
     (conrelid='resource_allocations'::regclass and confrelid='deal_resource_commitment_versions'::regclass))`)).rows
  assert.equal(scopedHistoryReferences.length, 4)
  assert(scopedHistoryReferences.every(c => c.condeferrable && c.condeferred), '368 retains all scoped history references while deferring actual whole-wedding cascade checks')
  console.log('Actual populated 361 -> 369 preserved all prior columns/rows and copied positive inherited used=3 to legacy_used=3 without inferred commitments')
  await commitmentHistoryFixture(f)
  // Exact native CLI file selection tests every down body, including older
  // guards whose timestamp-chain invocation would otherwise be masked by 369.
  for (const [name, message] of [
    ['1763690000000_allocation_release_proof', 'booking evidence exists; use preserving forward migration'],
    ['1763680000000_commitment_history_cascade', 'booking evidence exists; use preserving forward migration'],
    ['1763670000000_commitment_trigger_records', 'booking evidence exists; use preserving forward migration'],
    ['1763660000000_commitment_proof_guard', 'accepted booking proof exists; use preserving forward migration'],
    ['1763650000000_resource_commitments', 'resource booking evidence exists; use a preserving forward migration'],
  ]) await expectAtomicRefusal(message, name, true)
  assert.equal(atomicDownCount, 16, 'All eleven retained and five independently selected actual CLI guards must execute')
  const withCommitments = await snapshot()
  await migrate('up', PRE_INVENTORY)
  assert.deepEqual(await snapshot(), withCommitments, 'Repeated populated latest up preserves private/terms/ledger/version/member/counter/history and full schema/journal')
  const preservedOriginal = await legacySnapshot(layout)
  for (const [table, originalRows] of Object.entries(inherited)) {
    const actual = preservedOriginal[table].map(canonicalFixture)
    for (const row of originalRows) assert(actual.includes(canonicalFixture(row)), `${table}: each original inherited financial/program/notification/identity row must remain after the additional synthetic histories`)
  }
  assert.equal((await db.query(`${totalSql} and deal_id=$1`, [f.deal])).rows[0].paid, '24000000')
  await eventRsvpDeadlineFixture(f)
  await inventoryForwardFixture(f)
  await planbForwardFixture(f)
  await fr018ForwardFixture()
  await fr011ForwardFixture()
  await currencyCycle('retained-legacy')
  const beforeCurrencyFinal = await fr018State(), finalOldChecks = await currencyChecks()
  await migrate('up', LATEST); const finalCurrency = await currencyInstalled(beforeCurrencyFinal, finalOldChecks)
  await migrate('up', LATEST); assert.deepEqual(await fr018State(), finalCurrency)
  assert.equal(currencyCycles, 3); assert.equal(currencyDowns, 6)
  console.log('FR011_CURRENCY_PRESERVATION_PASSED cycles=3 preservingDowns=6 finalSchema=85')
  await sourceErasureCycle()
  await dayScopePopulatedCycle(f)
  await runUndatedDayScopeCycle({ db, write, migrate, fr018State, assertJournal,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= UNDATED_SCOPE_LATEST), migrationsDir, backend, cli,
    databaseUrl, selectedPort, pg, ownedPids, registerOwnedConnection })
  await runAtomicDayScopeCycle({ db, write, migrate, fr018State, assertJournal,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= ATOMIC_SCOPE_LATEST), migrationsDir, backend, cli,
    databaseUrl, selectedPort, pg, ownedPids, registerOwnedConnection, eraseOwnVendorUser })
  const undatedAdditionalContext = { db, write, migrate, fr018State, assertJournal,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= UNDATED_ADDITIONAL_LATEST), migrationsDir, backend, cli,
    databaseUrl, selectedPort, pg, ownedPids, registerOwnedConnection }
  await withHistoricalMoveCancelRuntime(historicalBackend => runAdditionalEventCycle({ ...undatedAdditionalContext, backend: historicalBackend,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= EVENT_MOVE_LATEST),
    afterEmpty92: () => runUndatedAdditionalEmptyCycle(undatedAdditionalContext) }))
  await runUndatedAdditionalPopulatedCycle(undatedAdditionalContext)
  await runCalendarBoundsPopulatedCycle({ ...undatedAdditionalContext,
    manifest: manifest.filter(item => Number(item.name.slice(0, 13)) <= CALENDAR_BOUNDS_LATEST) })
  const populated94 = await snapshot()
  await migrate('up', ADOPTION_LATEST)
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= ADOPTION_LATEST).map(item => item.name))
  const populated95 = await snapshot()
  assert.deepEqual(Object.keys(populated95.data).sort(), [...Object.keys(populated94.data), 'legacy_calendar_adoption_proofs'].sort())
  assert.deepEqual(populated95.data.legacy_calendar_adoption_proofs, [], 'Upgrade must not infer legacy adoption or consent')
  for (const [table, previous] of Object.entries(populated94.data)) {
    if (table === 'pgmigrations') {
      const added = populated95.data[table].filter(row => row.name === '1763930000000_legacy_calendar_adoption')
      assert.equal(added.length, 1)
      assert.deepEqual(populated95.data[table].filter(row => row.name !== '1763930000000_legacy_calendar_adoption'), previous,
        'Preserve actual old journal IDs and timestamps; the canonical snapshot is not journal-ID order')
    } else if (table === 'deal_resource_commitment_versions') {
      assert(populated95.data[table].every(row => row.legacy_adoption_proof_id === null), 'No inferred proof on historical versions')
      assert.deepEqual(populated95.data[table].map(({ legacy_adoption_proof_id, ...row }) => {
        assert.equal(legacy_adoption_proof_id, null); return row
      }), previous, 'Every historical commitment column remains exact')
    } else assert.deepEqual(populated95.data[table], previous, `Populated94 ->95 preserves every ${table} row`)
  }
  const oldColumns = populated95.schema.columns.filter(row => row.table_name !== 'legacy_calendar_adoption_proofs'
    && !(row.table_name === 'deal_resource_commitment_versions' && row.column_name === 'legacy_adoption_proof_id'))
  assert.deepEqual(oldColumns, populated94.schema.columns, 'All old column metadata remains exact')
  await migrate('up', ADOPTION_LATEST)
  assert.deepEqual(await snapshot(), populated95, 'Populated95 repeat preserves all rows, catalogue and journal')
  console.log('ADOPTION372_POPULATED_PRESERVATION_PASSED actualUp=1 exactRepeat=1 inferredProofs=0 allOldRowsAndColumnsExact=true finalSchema=95')
  await runOssProductPopulatedCycle({ db, migrate, snapshot })
  await runCalendarAdoptionAuditCycle({ db, migrate, snapshot }, 'populated')
  await assertJournal(manifest.filter(item => Number(item.name.slice(0, 13)) <= AUDIT_LATEST).map(item => item.name))
  await runManagedMediaCycle({ db, migrate, snapshot }, 'legacy-populated')
  await runManagedMediaGuardedDown({ db, migrate, snapshot })
  await runManagedAlbumCycle({ db, migrate, snapshot }, 'legacy-populated')
  await runManagedAlbumGuardedDown({ db, migrate, snapshot })
  await runManagedContractCycle({ db, migrate, snapshot })
  await runManagedContractGuardedDown({ db, migrate, snapshot }, f.deal)
  await runPlanBBatchCycle({ migrate, snapshot })
  await runPlanBBatchGuardedDown({ db, migrate, snapshot }, f.wedding, f.owner)
  await runPlanBScenarioCycle({ db, migrate, snapshot }, f.wedding)
  await migrate('up', PLANB_SCENARIOS_LATEST)
  await runPlanBGuestAddressCycle({ db, migrate, snapshot }, f.wedding)
  await migrate('up', PLANB_GUEST_ADDRESS_LATEST)
  await runDayXCoordinationCycle({ db, migrate, snapshot }, f.wedding, f.deal)
  await migrate('up', DAYX_COORDINATION_LATEST)
  await runPlanBUrgentEventCycle({ db, migrate, snapshot }, f.wedding)
  await migrate('up', PLANB_URGENT_EVENT_LATEST)
  await runOrderDeliveryCycle({ db, migrate, snapshot }, f.wedding, f.deal, f.owner)
  await runOrderDeliveryFilesCycle({ db, migrate, snapshot }, f.wedding, f.deal, f.vendorOwner)
  await runGuestThanksCycle({ db, migrate, snapshot }, f.wedding, f.owner)
  await runSupportCasesCycle({ db, migrate, snapshot }, f.owner)
  await runComplaintReasonCycle({ db, migrate, snapshot }, f.owner)
  await runComplaintAppealCycle({ db, migrate, snapshot }, f.owner)
  await runHomeTipDecisionsCycle({ db, migrate, snapshot }, f.wedding)
  await runTaskApplicabilityCycle({ db, migrate, snapshot }, f.wedding)
  await runChecklistStagesCycle({ db, migrate, snapshot }, f.wedding)
  await runFinalMenuCycle({ db, migrate, snapshot }, f.wedding)
  await runCoupleDecisionsCycle({ db, migrate, snapshot }, f.wedding, f.owner, f.coordinator)
  await runTaskDelegationsCycle({ db, migrate, snapshot }, f.wedding, f.owner, f.coordinator)
  await runOfferPricingCycle({ db, migrate, snapshot }, f.deal)
  await runOfferFormulaCycle({ db, migrate, snapshot }, f.deal)
  await runFamilyContributionCycle({ db, migrate, snapshot }, f.owner)
  await runBudgetDealLinkCycle({ db, migrate, snapshot }, f.owner)
  await runWeddingPurchasesCycle({ db, migrate, snapshot }, f.owner)
  await runRentalDepositsCycle({ db, migrate, snapshot }, f.owner)
  await runItemSetsCycle({ db, migrate, snapshot }, f.owner)
  await runShuttleTripsCycle({ db, migrate, snapshot }, f.owner)
  await runShuttleChangesCycle({ db, migrate, snapshot }, f.owner)
  await runArrivalBoardingCycle({ db, migrate, snapshot }, f.owner)
  await runPersonLodgingCycle({ db, migrate, snapshot }, f.owner)
  await runWeddingStaffCycle({ db, migrate, snapshot }, f.owner)
  const supportCaseId = randomUUID()
  await db.query("insert into support_cases(id,owner_id,subject) values($1,$2,'Synthetic historical request')", [supportCaseId, f.owner])
  await db.query("insert into support_case_events(id,case_id,actor_id,kind,message) values($1,$2,$3,'opened','Synthetic original history')",
    [randomUUID(), supportCaseId, f.owner])
  const beforeSupportScope = await snapshot()
  await migrate('up', SUPPORT_WEDDING_LATEST)
  const installedSupportScope = await snapshot()
  const { support_cases, pgmigrations, ...unchangedSupportData } = installedSupportScope.data
  const historicalCases = support_cases.map(({ wedding_id, ...record }) => {
    assert.equal(wedding_id, null)
    return record
  })
  assert.deepEqual({ ...unchangedSupportData, support_cases: historicalCases,
    pgmigrations: pgmigrations.filter(row => row.name !== SUPPORT_WEDDING_MIGRATION) }, beforeSupportScope.data)
  await migrate('up', SUPPORT_WEDDING_LATEST)
  assert.deepEqual(await snapshot(), installedSupportScope)
  await migrate('down', SUPPORT_WEDDING_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), beforeSupportScope)
  await migrate('up', SUPPORT_WEDDING_LATEST)
  await db.query('update support_cases set wedding_id=$2 where id=$1', [supportCaseId, f.wedding])
  const linkedSupportScope = await snapshot()
  await migrate('down', SUPPORT_WEDDING_MIGRATION, 'support_case_weddings_preserving_down', true)
  assert.deepEqual(await snapshot(), linkedSupportScope)
  await db.query('delete from support_cases where id=$1', [supportCaseId])
  const draftId = randomUUID()
  await db.query("insert into documents(id,deal_id,template_code,fields) values($1,$2,'universal','{\"fixture\":true}')", [draftId, f.deal])
  const beforeAgreement = await snapshot()
  await migrate('up', CONTRACT_AGREEMENT_LATEST)
  const installedAgreement = await snapshot()
  assert.deepEqual(installedAgreement.data.documents, beforeAgreement.data.documents)
  assert.deepEqual(installedAgreement.data.contract_agreements, [])
  await migrate('up', CONTRACT_AGREEMENT_LATEST)
  assert.deepEqual(await snapshot(), installedAgreement)
  await migrate('down', CONTRACT_AGREEMENT_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), beforeAgreement)
  await migrate('up', CONTRACT_AGREEMENT_LATEST)
  await db.query("insert into contract_agreements(document_id,proposed_side,proposed_by) values($1,'couple',$2)", [draftId, f.owner])
  const proposedAgreement = await snapshot()
  await migrate('down', CONTRACT_AGREEMENT_MIGRATION, 'contract_agreements_preserving_down', true)
  assert.deepEqual(await snapshot(), proposedAgreement)
  await migrate('up', VENDOR_FREE_DATE_LATEST)
  const installedFreeDates = await snapshot()
  assert.deepEqual(installedFreeDates.data.vendor_free_date_confirmations, [])
  assert.deepEqual(installedFreeDates.data.vendor_busy_dates, proposedAgreement.data.vendor_busy_dates)
  await migrate('up', VENDOR_FREE_DATE_LATEST)
  assert.deepEqual(await snapshot(), installedFreeDates)
  await migrate('down', VENDOR_FREE_DATE_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), proposedAgreement)
  await migrate('up', VENDOR_FREE_DATE_LATEST)
  await db.query("insert into vendor_free_date_confirmations(vendor_id,date) values($1,'2030-01-01')", [f.vendor])
  const markedFreeDate = await snapshot()
  await migrate('down', VENDOR_FREE_DATE_MIGRATION, 'Vendor calendar confirmations exist', true)
  assert.deepEqual(await snapshot(), markedFreeDate)
  await migrate('up', EXTERNAL_CALENDAR_LATEST)
  const externalCalendar = await snapshot()
  assert.deepEqual(externalCalendar.data.vendor_external_calendar_periods, [])
  assert.deepEqual(externalCalendar.data.vendor_busy_dates, markedFreeDate.data.vendor_busy_dates)
  await migrate('up', EXTERNAL_CALENDAR_LATEST)
  assert.deepEqual(await snapshot(), externalCalendar)
  await migrate('down', EXTERNAL_CALENDAR_MIGRATION, undefined, true)
  assert.deepEqual(await snapshot(), markedFreeDate)
  await migrate('up', EXTERNAL_CALENDAR_LATEST)
  await db.query(`insert into vendor_external_calendar_periods(vendor_id,source,days,occupied)
    values($1,'ics','[2030-01-01,2030-01-02)'::daterange,'[2030-01-01 00:00Z,2030-01-02 00:00Z)'::tstzrange)`, [f.vendor])
  const populatedExternal = await snapshot()
  await migrate('down', EXTERNAL_CALENDAR_MIGRATION, 'External calendar periods exist', true)
  assert.deepEqual(await snapshot(), populatedExternal)
  const dateTask = randomUUID()
  const customTask = randomUUID()
  const excludedTask = randomUUID()
  await db.query(`insert into tasks(id,wedding_id,title,period,source,kind,sort,excluded_reason)
    values($1,$4,'Synthetic wedding date','9','system','checklist',0,null),
          ($2,$4,'Synthetic custom task','9','user','checklist',0,null),
          ($3,$4,'Synthetic excluded date task','9','system','checklist',0,'Synthetic reason')`,
  [dateTask, customTask, excludedTask, f.wedding])
  const dateTasks = async () => (await db.query(
    'select id,done_at::text,revision::text from tasks where id=any($1::uuid[]) order by id', [[dateTask, customTask, excludedTask]])).rows
  const openDateTasks = await dateTasks()
  assert(openDateTasks.every(row => row.done_at === null))
  await migrate('up', WEDDING_DATE_TASK_LATEST)
  const completedDateTasks = await dateTasks()
  assert(completedDateTasks.find(row => row.id === dateTask).done_at)
  assert.deepEqual(completedDateTasks.filter(row => row.id !== dateTask), openDateTasks.filter(row => row.id !== dateTask))
  await migrate('up', WEDDING_DATE_TASK_LATEST)
  assert.deepEqual(await dateTasks(), completedDateTasks)
  await migrate('down', WEDDING_DATE_TASK_MIGRATION, undefined, true)
  assert.deepEqual(await dateTasks(), completedDateTasks)
  await migrate('up', WEDDING_DATE_TASK_LATEST)
  assert.deepEqual(await dateTasks(), completedDateTasks)
  await runServicePlanPriceCycle(true)
  await runServicePlanManualCycle(f)
  await runGuestNotesCycle(f.guestYes)
  await runVendorCalendarFeedCycle(f.vendor)
  await runWeddingMicrositeCycle(f)
  await runArtistProfileCycle()
  await runReceivedGiftCycle(f)
  await runFamilyContributionSideCycle(f)
  await runTelegramGuestCycle(f)
  await runAccountRecoveryCycle({ snapshot, migrate, assertJournal, manifest, write, db })
  await runAccountRecoveryQueueCycle({ snapshot, migrate, assertJournal, manifest, write })
  await runGuestArrivalsCycle(f)
  await runPrePartyCycle(f)
  await runHallPlansCycle(f.vendor)
  await runHallPlacementCycle(f.wedding)
  await runRentalReturnDetailsCycle(f)
  await runEventMenuCycle(f)
  await runVenueMenuCycle(f)
  await runVendorProfileRevisionCycle()
  await runEventCoordinationScopeCycle(f)
  await runExternalChatRetryCycle(f)
  await runComplaintReasonDetailCycle({ db, migrate, snapshot, expectAtomicRefusal }, f.owner)
  await runVendorVerificationDeclarationsCycle({ db, migrate, snapshot, expectAtomicRefusal }, f.vendor)
  await runVendorSafeDealCycle({ db, migrate, snapshot, expectAtomicRefusal }, f)
  await runVendorVerificationUploadCycle({ db, migrate, snapshot, expectAtomicRefusal }, f)
  await runAlbumPhotoModerationCycle({ db, migrate, snapshot, expectAtomicRefusal }, f)
  await runOfferResourceAgreementCycle({ write, migrate, snapshot, expectAtomicRefusal }, f)
  await runResourceVendorReplacementCycle({ write, migrate, snapshot, expectAtomicRefusal }, f)
  await runChatMessageRevisionsCycle({ migrate, snapshot, write, expectAtomicRefusal })
  const { pgmigrations: beforeReschedulePreviewJournal, ...beforeReschedulePreviewRows } = (await snapshot()).data
  await migrate('up', RESCHEDULE_DATE_PREVIEW_LATEST)
  const reschedulePreview = await snapshot()
  const { pgmigrations: reschedulePreviewJournal, ...reschedulePreviewRows } = reschedulePreview.data
  assert.deepEqual(reschedulePreviewRows, beforeReschedulePreviewRows)
  assert.deepEqual(reschedulePreviewJournal.filter(row => row.name !== RESCHEDULE_DATE_PREVIEW_MIGRATION), beforeReschedulePreviewJournal)
  await migrate('up', RESCHEDULE_DATE_PREVIEW_LATEST)
  assert.deepEqual(await snapshot(), reschedulePreview)
  await runEventArrivalPendingCycle(f.wedding)
  await runVendorPackageComparisonRateCycle(f.vendor)
  // Current application erasure requires the complete schema.
  await eraseCurrentVendorFixture()
  assert.equal((await db.query(`${totalSql} and deal_id=$1`, [f.deal])).rows[0].paid, '24000000', 'Original 20m + 7m - 3m remains intact after the additional erasure fixture')
  await assertJournal(manifest.map(item => item.name))
  assert.equal(termsNegativeCount + staffNegativeCount + resourceNegativeCount + invitationNegativeCount + planNegativeCount + commitmentNegativeCount,
    98, 'Retain all 68 prior SQL refusals and execute all 30 additional ledger invariants before any success marker')
  console.log(`Terms history checks passed: ${termsNegativeCount} actual SQL refusals, one synthetic published version, two synthetic party receipts; no human acceptance or program acknowledgment claim`)
  console.log(`Staff/resource checks passed: ${staffNegativeCount} staff SQL refusals and ${resourceNegativeCount} resource/window/identity SQL refusals; explicit synthetic company membership and capacity facts, not human acceptance or reserved availability`)
  console.log(`Invitation identity checks passed: ${invitationNegativeCount} actual SQL refusals, known open/targeted pending positives, deleted target history preserved, inherited unknown addressing unchanged; no new human membership acceptance`)
  console.log(`Resource-plan checks passed: ${planNegativeCount} actual SQL refusals including deferred orphan COMMIT; immutable bytes, safe projection, scoped heads/schema2 terms, no inferred/reserved capacity and rollback-contained whole-wedding cascade`)
  console.log(`Resource-commitment checks passed: ${commitmentNegativeCount} actual SQL refusals; distinct synthetic historical proof, immutable origin/replacement/member/allocation facts, inherited baseline/shared whole-window counters, one-way matching release, foreign conflict and rollback-contained complete wedding cascade; no real human or public booking acceptance claim`)
  console.log(`Guarded-down checks passed: ${atomicDownCount} actual CLI failures with exact guard messages and complete row/journal/schema preservation`)
  console.log(`Verified ${expectedOwn.length} own migrations through ${VENDOR_PACKAGE_COMPARISON_RATE_LATEST}; all actual clean/upgrade/repeat/empty-down/guarded-down checks passed`)
  console.log(`Evidence source SHA-256: ${createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex')}; migration manifest SHA-256: ${createHash('sha256').update(JSON.stringify(manifest)).digest('hex')}`)
  console.log('Snapshot covers public rows/journal and relation/column/type/constraint/index/trigger/function/sequence-definition metadata, extension ownership/members/operator classes/families/operators, ACLs and comments; runtime sequence counters are nontransactional and excluded')
  console.log('ECOSYSTEM_MIGRATION_DRILL_PASSED')
} finally { await db.end() }
