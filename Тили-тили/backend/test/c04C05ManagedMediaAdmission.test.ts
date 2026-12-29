import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { assertJournal, assertMigrationFiles, fileSHA, profileMigrationCount, reviewedMigrationPins, verifyMigrationDirectory, verifySource } from '../test-support/c04-c05-native-admission.mjs'

const backend = realpathSync(resolve('.')), repo = realpathSync(resolve('../..')), directory = join(backend, 'migrations')
const current = reviewedMigrationPins(99), names = current.map(p => p.name)
const history = reviewedMigrationPins(100), historyNames = history.map(p => p.name)
const latest = reviewedMigrationPins(101), latestNames = latest.map(p => p.name)
const planB = reviewedMigrationPins(102), planBNames = planB.map(p => p.name)
const scenarios = reviewedMigrationPins(103), scenarioNames = scenarios.map(p => p.name)
const guestAddress = reviewedMigrationPins(104), guestAddressNames = guestAddress.map(p => p.name)
const coordination = reviewedMigrationPins(105), coordinationNames = coordination.map(p => p.name)
const urgent = reviewedMigrationPins(106), urgentNames = urgent.map(p => p.name)
const delivery = reviewedMigrationPins(107), deliveryNames = delivery.map(p => p.name)
const deliveryFiles = reviewedMigrationPins(108), deliveryFileNames = deliveryFiles.map(p => p.name)
const thanks = reviewedMigrationPins(109), thanksNames = thanks.map(p => p.name)
const support = reviewedMigrationPins(110)
const complaints = reviewedMigrationPins(111)
const appeals = reviewedMigrationPins(112), appealNames = appeals.map(p => p.name)
const tipDecisions = reviewedMigrationPins(113)
const taskApplicability = reviewedMigrationPins(114)
const checklistStages = reviewedMigrationPins(115)
const finalMenu = reviewedMigrationPins(116)
const decisions = reviewedMigrationPins(117)
const delegations = reviewedMigrationPins(118)
const pricing = reviewedMigrationPins(119)
const formula = reviewedMigrationPins(120)
const family = reviewedMigrationPins(121)
const dealLinks = reviewedMigrationPins(122)
const purchases = reviewedMigrationPins(123)
const rentals = reviewedMigrationPins(124)
const itemSets = reviewedMigrationPins(125)
const trips = reviewedMigrationPins(126)
const changes = reviewedMigrationPins(127)
const arrival = reviewedMigrationPins(128)
const lodging = reviewedMigrationPins(129)
const staff = reviewedMigrationPins(130)
const supportScope = reviewedMigrationPins(131), agreementScope = reviewedMigrationPins(132), availabilityScope = reviewedMigrationPins(133), externalScope = reviewedMigrationPins(134)
const weddingDateScope = reviewedMigrationPins(135), priceScope = reviewedMigrationPins(136)
const currentScope = reviewedMigrationPins(167), currentNames = currentScope.map(p => p.name)
const media = { name: '1764830000000_managed_portfolio_media', sha256: '2FCDAA78A7350E8A2C01649B6F500C1FC8A727A3616E440B62BED9C2522F059C' }
const album = { name: '1764840000000_managed_guest_album', sha256: '7C6BC9569EFFA42992D23F3EF680D5FDFAB17F56DAE9B954A26B9DC8F8E89700' }
const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean)
const contract = { name: '1764850000000_managed_contract_attachment', sha256: '870F039C20CFB231536BE7F6A51C2AFB431F419A58317144956E7646474EE2C3' }
const batch = { name: '1764860000000_planb_notification_batches', sha256: 'A741850B56DF5A289675C5F1B57544CF253747F426C96FAAE1ABCEA3024366AA' }
const source = { kind: 'c04_c05_current_source167_v1' as const, backend, repo, files: paths.map(path => ({ path, sha256: fileSHA(join(repo, path)) })) }
const required = [
  'test-support/c04-c05-managed-media-migrations.json', 'test-support/managed-media-migration-drill.mjs', 'test/c04C05ManagedMediaAdmission.test.ts',
  'migrations/1764830000000_managed_portfolio_media.cjs', 'src/media/config.ts', 'src/media/storage.ts', 'src/media/scanner.ts', 'src/media/photo.ts',
  'src/media/service.ts', 'src/media/portfolio.ts', 'src/media/routes.ts', 'src/app.ts', 'src/routes/vendor.ts', 'src/routes/users.ts', 'src/jobs/index.ts',
  'src/vendor/profile-locks.ts', 'src/auth/consent.ts', 'test/mediaManagedApi.test.ts', 'test/mediaConfig.test.ts', 'test/mediaStorage.test.ts',
  'test/mediaScanner.test.ts', 'test/mediaPhoto.test.ts', 'test/helpers/managedMediaFixture.ts', 'test/helpers/mediaTransportFixture.ts', 'vitest.serial.json',
  'src/contract/api.generated.ts', 'src/contract/paths.generated.ts', 'src/contract/schemas.generated.ts',
  'migrations/1764860000000_planb_notification_batches.cjs', 'test-support/c04-c05-planb-migrations.json',
  'test-support/planb-notification-migration-drill.mjs', 'src/routes/dayx.ts', 'src/notify/delivery-status.ts',
  'src/notify/enrolled.ts', 'test/planbInitialization.test.ts',
  'migrations/1764870000000_planb_scenarios.cjs', 'test-support/c04-c05-planb-scenario-migrations.json',
  'src/planb/scenarios.ts', 'src/planb/preview.ts', 'src/wedding/access.ts',
  'migrations/1764880000000_planb_guest_address.cjs', 'test-support/c04-c05-planb-guest-migrations.json', 'src/routes/day.ts',
  'migrations/1764890000000_dayx_coordination.cjs', 'test-support/c04-c05-dayx-coordination-migrations.json', 'src/routes/dayxCoordination.ts',
  'migrations/1764900000000_planb_urgent_event.cjs', 'test-support/c04-c05-planb-urgent-event-migrations.json',
  'src/notify/planb-urgency.ts', 'src/notify/preflight.ts', 'src/notify/notice-transactions.ts', 'src/notify/notify.ts',
  'migrations/1764940000000_support_cases.cjs', 'test-support/c04-c05-support-cases-migrations.json',
  'test-support/support-cases-migration-drill.mjs', 'src/routes/support.ts', 'test/stage8.test.ts',
  'migrations/1764950000000_complaint_public_reason.cjs', 'test-support/c04-c05-complaint-public-reason-migrations.json',
  'test-support/complaint-public-reason-migration-drill.mjs', 'src/reviews/complaint-history.ts',
  'migrations/1764960000000_complaint_appeals.cjs', 'test-support/c04-c05-complaint-appeals-migrations.json',
  'test-support/complaint-appeals-migration-drill.mjs', 'src/routes/complaintAppeals.ts', 'src/reviews/complaint-decisions.ts',
  'migrations/1764970000000_home_tip_decisions.cjs', 'test-support/c04-c05-home-tip-decisions-migrations.json',
  'test-support/home-tip-decisions-migration-drill.mjs', 'src/routes/budget.ts', 'src/wedding/tips.ts',
  'migrations/1764980000000_task_applicability.cjs', 'test-support/c04-c05-task-applicability-migrations.json',
  'test-support/task-applicability-migration-drill.mjs', 'src/routes/tasks.ts', 'test/taskPlanning.test.ts',
  'migrations/1764990000000_checklist_plan_stages.cjs', 'test-support/c04-c05-checklist-plan-stages-migrations.json',
  'test-support/checklist-plan-stages-migration-drill.mjs', 'src/wedding/checklist-dates.ts', 'src/wedding/templates.ts',
  'migrations/1765050000000_budget_family_contributions.cjs', 'test-support/c04-c05-family-contribution-migrations.json',
  'migrations/1765060000000_budget_deal_links.cjs', 'test-support/c04-c05-budget-deal-link-migrations.json',
  'test-support/budget-deal-link-migration-drill.mjs', 'src/wedding/budget.ts',
  'migrations/1765070000000_wedding_purchases.cjs', 'test-support/c04-c05-wedding-purchases-migrations.json', 'test-support/wedding-purchases-migration-drill.mjs',
  'src/wedding/purchases.ts', 'src/wedding/purchase-budget.ts', 'src/routes/weddingPurchases.ts',
  'migrations/1765080000000_wedding_rental_deposits.cjs', 'test-support/c04-c05-wedding-rental-deposits-migrations.json',
  'test-support/wedding-rental-deposits-migration-drill.mjs', 'src/wedding/rental-deposits.ts',
  'migrations/1765090000000_wedding_item_sets.cjs', 'test-support/c04-c05-wedding-item-sets-migrations.json',
  'test-support/wedding-item-sets-migration-drill.mjs', 'src/wedding/item-sets.ts', 'src/wedding/member-options.ts',
  'src/routes/weddingItemSets.ts',
  'migrations/1765100000000_shuttle_trips.cjs', 'test-support/c04-c05-shuttle-trips-migrations.json',
  'test-support/shuttle-trips-migration-drill.mjs', 'src/wedding/shuttle.ts', 'test/family020.test.ts',
  'migrations/1765110000000_shuttle_changes.cjs', 'test-support/c04-c05-shuttle-changes-migrations.json',
  'test-support/shuttle-changes-migration-drill.mjs', 'src/wedding/shuttle-changes.ts',
  'migrations/1765120000000_arrival_boarding.cjs', 'test-support/c04-c05-arrival-boarding-migrations.json',
  'migrations/1765140000000_wedding_staff_delegations.cjs', 'test-support/c04-c05-wedding-staff-migrations.json',
  'test-support/wedding-staff-migration-drill.mjs',
  'migrations/1765150000000_support_case_weddings.cjs', 'test-support/c04-c05-support-wedding-migrations.json',
  'migrations/1765160000000_contract_agreements.cjs', 'test-support/c04-c05-contract-agreement-migrations.json',
  'migrations/1765170000000_vendor_free_date_confirmations.cjs', 'test-support/c04-c05-vendor-free-date-migrations.json',
  'migrations/1765180000000_vendor_external_calendar.cjs', 'test-support/c04-c05-external-calendar-migrations.json',
  'migrations/1765190000000_complete_wedding_date_task.cjs', 'test-support/c04-c05-wedding-date-task-migrations.json',
  'migrations/1765600000000_service_plan_prices.cjs',
  'src/service-plans/pricedCatalog.ts',
  'migrations/1765610000000_service_plan_manual_orders.cjs',
  'migrations/1765620000000_guest_accommodation_notes.cjs',
  'migrations/1765630000000_vendor_calendar_feeds.cjs',
  'migrations/1765640000000_wedding_microsites.cjs',
  'migrations/1765650000000_vendor_artist_profile.cjs',
  'migrations/1765660000000_received_wedding_gifts.cjs',
  'migrations/1765670000000_budget_family_contribution_sides.cjs',
  'migrations/1765680000000_telegram_guest_notices.cjs',
  'migrations/1765690000000_account_recovery.cjs',
  'migrations/1765720000000_account_recovery_request_queue.cjs',
  'migrations/1765730000000_guest_arrivals.cjs',
  'migrations/1765740000000_wedding_pre_party_plans.cjs',
  'migrations/1765750000000_vendor_hall_plans.cjs',
  'migrations/1765760000000_seating_hall_placement.cjs',
  'migrations/1765770000000_wedding_rental_return_details.cjs',
  'migrations/1765780000000_event_banquet_menus.cjs',
  'migrations/1765790000000_venue_banquet_menu_agreements.cjs',
  'migrations/1765800000000_vendor_profile_revision.cjs',
  'migrations/1765810000000_event_coordination_scope.cjs',
  'migrations/1765820000000_external_vendor_message_retries.cjs',
  'migrations/1765830000000_complaint_reason_detail.cjs',
  'migrations/1765840000000_vendor_verification_declarations.cjs',
  'migrations/1765850000000_vendor_safe_deal.cjs', 'migrations/1765860000000_vendor_verification_private_upload.cjs',
  'test-support/vendor-verification-migration-drill.mjs',
  'migrations/1765870000000_album_photo_moderation_receipt.cjs',
  'test-support/album-photo-moderation-migration-drill.mjs',
  'migrations/1765880000000_offer_resource_agreement.cjs',
  'migrations/1765890000000_resource_vendor_replacement.cjs', 'test-support/resource-vendor-replacement-migration-drill.mjs',
  'migrations/1765900000000_chat_message_revisions.cjs', 'test-support/chat-message-revisions-migration-drill.mjs',
  'migrations/1765910000000_wedding_reschedule_date_preview.cjs',
  'migrations/1765920000000_event_arrival_pending.cjs',
  'migrations/1765930000000_vendor_package_comparison_rate.cjs',
  'test-support/offer-resource-agreement-migration-drill.mjs',
  'src/routes/servicePlanBilling.ts',
  'src/service-plans/manualOrders.ts',
  'test/servicePlanBilling.test.ts',
  'src/routes/documents.ts',
  'src/routes/support.ts', 'src/routes/admin.ts',
  'migrations/1765130000000_person_lodging.cjs', 'test-support/c04-c05-person-lodging-migrations.json',
  'test-support/person-lodging-migration-drill.mjs', 'src/routes/lodging.ts',
  'test-support/arrival-boarding-migration-drill.mjs', 'src/wedding/arrival.ts', 'src/wedding/shuttle-notices.ts',
  'test-support/family-contribution-migration-drill.mjs', 'src/wedding/family-contributions.ts', 'test/budgetControlsReceipts.test.ts',
  'migrations/1765040000000_offer_price_formula.cjs', 'test-support/c04-c05-offer-formula-migrations.json',
  'test-support/offer-formula-migration-drill.mjs',
  'migrations/1765030000000_offer_price_breakdowns.cjs', 'test-support/c04-c05-offer-pricing-migrations.json',
  'test-support/offer-pricing-migration-drill.mjs', 'src/offers/price-breakdown.ts', 'test/offerPriceBreakdown.test.ts',
  'migrations/1765020000000_wedding_task_delegations.cjs', 'test-support/c04-c05-wedding-task-delegations-migrations.json',
  'test-support/task-delegations-migration-drill.mjs', 'src/routes/taskDelegations.ts', 'test/taskDelegations.test.ts',
  'migrations/1765000000000_checklist_final_menu.cjs', 'test-support/c04-c05-checklist-final-menu-migrations.json',
  'test-support/checklist-final-menu-migration-drill.mjs', 'src/wedding/checklist-dependencies.ts', 'src/tilly/actions.ts',
].map(p => 'Тили-тили/backend/' + p).concat(['Тили-тили/Тили-тили_API_openapi.yaml'], [
  'src/components/PortfolioPhotos.tsx', 'src/components/PortfolioPhotos.test.tsx', 'src/pages/VendorApp.tsx', 'src/lib/api/client.ts',
  'src/components/AlbumPhotoImage.tsx', 'src/pages/GuestAlbum.tsx', 'src/lib/api/album.ts',
  'src/components/FamilyContributions.tsx', 'src/lib/budgetControls.test.tsx', 'src/pages/Wedding.tsx', 'src/pages/WeddingPurchases.tsx', 'src/lib/api/purchases.ts',
  'src/pages/WeddingItemSets.tsx', 'src/lib/api/itemSets.ts', 'src/pages/Logistics.tsx', 'src/pages/Invite.tsx',
  'src/components/ShuttleRequests.tsx', 'src/lib/api/shuttleChanges.ts',
  'src/components/ArrivalDetails.tsx', 'src/pages/WeddingEvents.tsx',
  'src/lib/offerPriceBreakdown.test.tsx', 'src/components/OfferPriceBreakdown.tsx', 'src/lib/offerPriceComponents.ts',
  'src/pages/SupportCases.tsx', 'src/pages/TaskDelegations.tsx', 'src/lib/api/taskDelegations.ts',
  'src/pages/Smart.tsx', 'src/pages/OwnComplaints.tsx', 'src/components/DayXCoordination.tsx', 'src/components/PlanBPreviewDetails.tsx', 'src/lib/api/weddingWrite.ts',
  'src/lib/api/vendor.ts', 'src/lib/api/media.ts', 'src/lib/api/media.test.ts', 'src/lib/api/schema.ts', 'src/lib/i18n.en.media.ts', 'src/lib/i18n.en.ts', 'src/lib/dictionary.test.ts', 'src/lib/mediaErrorTranslations.test.ts',
].map(p => 'Тили-тили/app/' + p))
const parent = realpathSync(tmpdir()), owned = new Set<string>()
function fixture(pins = current) {
  const root = mkdtempSync(join(parent, 'c04c05-media99-')); owned.add(root)
  writeFileSync(join(root, 'owner.json'), JSON.stringify({ owner: 'c04C05ManagedMediaAdmission', root,
    purpose: 'byte-exact media schema negative controls', result: 'Vitest', cleanup: 'afterEach' }), { flag: 'wx' })
  const target = join(root, 'migrations'); mkdirSync(target); mkdirSync(join(target, 'data'))
  for (const p of pins) copyFileSync(join(directory, p.name + '.cjs'), join(target, p.name + '.cjs'))
  for (const name of ['categories.json', 'cities.json']) copyFileSync(join(directory, 'data', name), join(target, 'data', name))
  return target
}
afterEach(() => {
  for (const root of owned) {
    expect(dirname(root)).toBe(parent); expect(root.slice(parent.length + 1)).toMatch(/^c04c05-media99-[A-Za-z0-9]+$/)
    expect(realpathSync(root)).toBe(root); rmSync(root, { recursive: true }); owned.delete(root)
  }
})
describe('independently pinned managed-media admissions', () => {
  it('preserves the reviewed physical SQL of schemas 99 through 103', () => {
    expect(current.slice(0, 98)).toEqual(reviewedMigrationPins(98)); expect(current.at(-1)).toEqual(media)
    expect(fileSHA(join(directory, media.name + '.cjs'))).toBe(media.sha256)
    expect(verifyMigrationDirectory(fixture(), current)).toEqual(names)
    expect(history.slice(0, 99)).toEqual(current); expect(history.at(-1)).toEqual(album)
    expect(fileSHA(join(directory, album.name + '.cjs'))).toBe(album.sha256)
    expect(latest.slice(0, 100)).toEqual(history); expect(latest.at(-1)).toEqual(contract)
    expect(fileSHA(join(directory, contract.name + '.cjs'))).toBe(contract.sha256)
    expect(verifyMigrationDirectory(fixture(latest), latest)).toEqual(latestNames)
    expect(planB.slice(0, 101)).toEqual(latest); expect(planB.at(-1)).toEqual(batch)
    expect(fileSHA(join(directory, batch.name + '.cjs'))).toBe(batch.sha256)
    expect(verifyMigrationDirectory(fixture(planB), planB)).toEqual(planBNames)
    expect(scenarios.slice(0, 102)).toEqual(planB)
    expect(verifyMigrationDirectory(fixture(scenarios), scenarios)).toEqual(scenarioNames)
  })
  it('preserves the reviewed physical SQL of schemas 104 through 109', () => {
    expect(guestAddress.slice(0, 103)).toEqual(scenarios)
    const target = fixture(guestAddress)
    expect(verifyMigrationDirectory(target, guestAddress)).toEqual(guestAddressNames)

    // Each later schema is an exact extension. Add its new file before
    // validating the directory, including all previously reviewed bytes.
    let previous = guestAddress
    for (const [pins, expectedNames] of [
      [coordination, coordinationNames],
      [urgent, urgentNames],
      [delivery, deliveryNames],
      [deliveryFiles, deliveryFileNames],
      [thanks, thanksNames],
    ] as const) {
      expect(pins.slice(0, -1)).toEqual(previous)
      const migration = pins.at(-1)!.name + '.cjs'
      copyFileSync(join(directory, migration), join(target, migration))
      expect(verifyMigrationDirectory(target, pins)).toEqual(expectedNames)
      previous = pins
    }
  })
  it('admits the current migration inventory and complete source', () => {
    expect(profileMigrationCount({ mode: 'github-ci' })).toBe(currentNames.length)
    expect(profileMigrationCount({ mode: 'local' })).toBe(83)
    expect(support.slice(0, 109)).toEqual(thanks)
    expect(complaints.slice(0, 110)).toEqual(support)
    expect(appeals.slice(0, 111)).toEqual(complaints)
    expect(verifyMigrationDirectory(fixture(appeals), appeals)).toEqual(appealNames)
    expect(tipDecisions.slice(0, 112)).toEqual(appeals)
    expect(taskApplicability.slice(0, 113)).toEqual(tipDecisions)
    expect(checklistStages.slice(0, 114)).toEqual(taskApplicability)
    expect(finalMenu.slice(0, 115)).toEqual(checklistStages)
    expect(decisions.slice(0, 116)).toEqual(finalMenu)
    expect(delegations.slice(0, 117)).toEqual(decisions)
    expect(pricing.slice(0, 118)).toEqual(delegations)
    expect(formula.slice(0, 119)).toEqual(pricing)
    expect(family.slice(0, 120)).toEqual(formula)
    expect(dealLinks.slice(0, 121)).toEqual(family)
    expect(purchases.slice(0, 122)).toEqual(dealLinks)
    expect(rentals.slice(0, 123)).toEqual(purchases)
    expect(itemSets.slice(0, 124)).toEqual(rentals)
    expect(trips.slice(0, 125)).toEqual(itemSets)
    expect(changes.slice(0, 126)).toEqual(trips)
    expect(arrival.slice(0, 127)).toEqual(changes)
    expect(lodging.slice(0, 128)).toEqual(arrival)
    expect(staff.slice(0, 129)).toEqual(lodging)
    expect(supportScope.slice(0, 130)).toEqual(staff)
    expect(agreementScope.slice(0, 131)).toEqual(supportScope)
    expect(availabilityScope.slice(0, 132)).toEqual(agreementScope)
    expect(externalScope.slice(0, 133)).toEqual(availabilityScope)
    expect(weddingDateScope.slice(0, 134)).toEqual(externalScope)
    expect(priceScope.slice(0, 135)).toEqual(weddingDateScope)
    expect(currentScope.slice(0, 136)).toEqual(priceScope)
    expect(currentScope.slice(0, 137)).toEqual(reviewedMigrationPins(137))
    expect(verifySource(source)).toEqual(currentNames)
    expect(() => assertJournal(planBNames, planBNames)).not.toThrow()
    expect(() => verifyMigrationDirectory(directory, reviewedMigrationPins(98))).toThrow()
    for (const count of [141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166]) {
      expect(reviewedMigrationPins(count)).toEqual(currentScope.slice(0, count))
    }
    expect(() => reviewedMigrationPins(168)).toThrow()
    expect(() => reviewedMigrationPins(84)).toThrow()
  })
  it.each([98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166] as const)(
    'refuses to admit current physical SQL as schema %i', count => {
      expect(() => verifySource({ ...source, kind: `c04_c05_current_source${count}_v1` })).toThrow()
    })
  it.each(required)('refuses incomplete current source missing %s', path => {
    expect(source.files.some(f => f.path === path)).toBe(true)
    expect(() => verifySource({ ...source, files: source.files.filter(f => f.path !== path) })).toThrow()
  })
  it.each(['1765820000000_external_vendor_message_retries', '1765830000000_complaint_reason_detail', '1765840000000_vendor_verification_declarations', '1765850000000_vendor_safe_deal', '1765860000000_vendor_verification_private_upload', '1765870000000_album_photo_moderation_receipt', '1765880000000_offer_resource_agreement', '1765890000000_resource_vendor_replacement', '1765900000000_chat_message_revisions', '1765910000000_wedding_reschedule_date_preview', '1765920000000_event_arrival_pending', '1765930000000_vendor_package_comparison_rate'])(
    'requires the reviewed migration bytes for %s', name => {
      expect(currentNames).toContain(name)
      expect(verifyMigrationDirectory(directory, currentScope)).toEqual(currentNames)
      const modified = currentScope.map(pin => pin.name === name ? { ...pin, sha256: '0'.repeat(64) } : pin)
      expect(() => verifyMigrationDirectory(directory, modified)).toThrow()
    })
  it('rejects SQL tampering even with caller-rehashed99 and retains its positive exact-byte fixture', () => {
    const target = fixture(), file = join(target, media.name + '.cjs')
    expect(verifyMigrationDirectory(target, current)).toEqual(names)
    writeFileSync(file, readFileSync(file, 'utf8') + '\n// tampered\n')
    expect(() => verifyMigrationDirectory(target, current)).toThrow()
    expect(() => verifyMigrationDirectory(target, [...current.slice(0, 98), { ...media, sha256: fileSHA(file) }])).toThrow()
  })
  it('rejects SQL tampering of schema100 even with a caller-rehashed pin', () => {
    const target = fixture(history), file = join(target, album.name + '.cjs')
    expect(verifyMigrationDirectory(target, history)).toEqual(historyNames)
    writeFileSync(file, readFileSync(file, 'utf8') + '\n// tampered\n')
    expect(() => verifyMigrationDirectory(target, history)).toThrow()
    expect(() => verifyMigrationDirectory(target, [...history.slice(0, 99), { ...album, sha256: fileSHA(file) }])).toThrow()
  })
  it('rejects SQL tampering of schema101 even with a caller-rehashed pin', () => {
    const target = fixture(latest), file = join(target, contract.name + '.cjs')
    expect(verifyMigrationDirectory(target, latest)).toEqual(latestNames)
    writeFileSync(file, readFileSync(file, 'utf8') + '\n// tampered\n')
    expect(() => verifyMigrationDirectory(target, latest)).toThrow()
    expect(() => verifyMigrationDirectory(target, [...latest.slice(0, 100), { ...contract, sha256: fileSHA(file) }])).toThrow()
  })
  it('rejects missing99, duplicate entries, nonregular SQL, extra migration and mutated data seed', () => {
    const entries = readdirSync(directory, { withFileTypes: true })
    expect(() => assertMigrationFiles(entries, currentScope)).not.toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== media.name + '.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764910000000_order_deliveries.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764920000000_order_delivery_files.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764930000000_guest_thanks.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764940000000_support_cases.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764950000000_complaint_public_reason.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764960000000_complaint_appeals.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764970000000_home_tip_decisions.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764980000000_task_applicability.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1764990000000_checklist_plan_stages.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765000000000_checklist_final_menu.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765010000000_couple_decisions.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765020000000_wedding_task_delegations.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765030000000_offer_price_breakdowns.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765040000000_offer_price_formula.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765050000000_budget_family_contributions.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765060000000_budget_deal_links.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765070000000_wedding_purchases.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765080000000_wedding_rental_deposits.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765090000000_wedding_item_sets.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765100000000_shuttle_trips.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765110000000_shuttle_changes.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765120000000_arrival_boarding.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765130000000_person_lodging.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765140000000_wedding_staff_delegations.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765150000000_support_case_weddings.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765160000000_contract_agreements.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765170000000_vendor_free_date_confirmations.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765180000000_vendor_external_calendar.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765190000000_complete_wedding_date_task.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765600000000_service_plan_prices.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.filter(e => e.name !== '1765610000000_service_plan_manual_orders.cjs'), currentScope)).toThrow()
    expect(() => assertMigrationFiles([...entries, entries[0]!], currentScope)).toThrow()
    expect(() => assertMigrationFiles(entries.map(e => e.name === media.name + '.cjs'
      ? { name: e.name, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true } : e), currentScope)).toThrow()
    const target = fixture(currentScope), seed = join(target, 'data', 'cities.json')
    writeFileSync(join(target, '1764840000000_unknown.cjs'), 'throw Error("not admitted")')
    expect(() => verifyMigrationDirectory(target, currentScope)).toThrow()
    rmSync(join(target, '1764840000000_unknown.cjs'))
    writeFileSync(seed, readFileSync(seed, 'utf8') + '\n')
    expect(() => verifyMigrationDirectory(target, currentScope)).toThrow()
  })
})
