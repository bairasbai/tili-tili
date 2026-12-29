import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, readdirSync, lstatSync } from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

export const NAMESPACE=2147483001, QUOTA=4210005
// Native migration seeds are required source inputs, not executable migrations.
export const MIGRATION_DATA=[{"name":"categories.json","sha256":"9FF447728CE1A2C00B681E73407F216C5D4258BC297D8261EC6F81AF776E9212"},{"name":"cities.json","sha256":"3646863DF60BCFB89EB119E5855AF02506C2BFE4EBFC7C5238FA895F43F7F332"}]
export const backend=resolve(dirname(fileURLToPath(import.meta.url)),'..')
export const repo=resolve(backend,'../..')
export const sha=value=>createHash('sha256').update(value).digest('hex').toUpperCase()
export const fileSHA=path=>sha(readFileSync(path))
export const readJSON=path=>JSON.parse(readFileSync(path,'utf8'))

/** pg-pool removes clients from its list before their sockets finish closing. */
export async function waitForOwnedPoolDisconnect(observer, applicationName) {
  assert.match(applicationName, /^(?:c04batch|c05wf)_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  const deadline = performance.now() + 2500
  let remaining
  do {
    remaining = (await observer.query(`select pid from pg_catalog.pg_stat_activity
      where datname=current_database() and pid<>pg_backend_pid() and application_name=$1 order by pid`, [applicationName])).rows
    if (!remaining.length) return
    await delay(25)
  } while (performance.now() < deadline)
  assert.deepEqual(remaining, [], 'Owned test pool did not disconnect: ' + applicationName)
}
const oid=value=>assert.match(value,/^[1-9][0-9]*$/)
const localBase='C:/Тили-тили/.unlazy/codex-planb-20261003'
const localName='tili_ecosystem_c04batch_20261003_test'
const LOOPBACK=['127.0.0.1','::1','::ffff:127.0.0.1']
export function selectProfile(env=process.env){
  const mode=env.C04_C05_NATIVE_PROFILE
  if(mode==='local'){
    assert.notEqual(env.GITHUB_ACTIONS,'true','CI cannot use local admission')
    return {mode,targetName:localName,targetURL:'postgres://codex_test@127.0.0.1:15432/'+localName,username:'codex_test',port:15432,fixedOID:'616406'}
  }
  assert.equal(mode,'github-ci','Explicit closed local or github-ci profile required')
  assert.equal(env.GITHUB_ACTIONS,'true');assert.equal(env.GITHUB_WORKFLOW,'CI');assert.equal(env.GITHUB_JOB,'backend');assert.equal(env.GITHUB_REPOSITORY,'bairasbai/tili-tili')
  for(const key of ['GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT'])assert.match(env[key],/^[1-9][0-9]{0,19}$/)
  assert.match(env.GITHUB_SHA,/^[0-9a-f]{40}$/);assert.match(env.C04_C05_CI_POSTGRES_CONTAINER_ID,/^[0-9a-f]{12,64}$/)
  const targetName=`tili_c04_c05_${env.GITHUB_RUN_ID}_${env.GITHUB_RUN_ATTEMPT}_test`;assert(targetName.length<=63)
  return {mode,targetName,targetURL:'postgres://tili:tili@127.0.0.1:5432/'+targetName,adminURL:'postgres://tili:tili@127.0.0.1:5432/postgres',username:'tili',port:5432,
    context:{workflow:'CI',job:'backend',repository:env.GITHUB_REPOSITORY,runID:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,checkoutSHA:env.GITHUB_SHA,postgresContainerID:env.C04_C05_CI_POSTGRES_CONTAINER_ID}}
}
export function assertTestURLs(env,p){assert.equal(env.DATABASE_URL,p.targetURL);assert.equal(env.TEST_DATABASE_URL,p.targetURL)}
export function assertCreation(c,p){
  assert.equal(c.absentBeforeCreate,true);assert.equal(c.beforeRowCount,0);assert.equal(c.targetName,p.targetName);oid(c.databaseOID)
  if(p.mode==='local'){
    assert.equal(c.kind,'root_actual_absent_before_create');assert.equal(c.targetURL,p.targetURL);assert.equal(c.databaseOID,p.fixedOID)
    assert.equal(c.actualMain,'03f41a0f12bbd369450501fb30e2381972b15b0c');assert.equal(c.actualAdmin.database,'postgres');assert.equal(c.actualAdmin.username,'codex_test');assert.equal(c.actualAdmin.port,15432);assert.equal(c.actualAdmin.address,'127.0.0.1')
  }else{
    assert.equal(c.kind,'c04_c05_ci_absent_before_create_v1');assert.deepEqual(c.context,p.context);assert.equal(c.targetURLSHA256,sha(p.targetURL));assert.equal(c.source.checkoutSHA,p.context.checkoutSHA);assert.match(c.source.inputsSHA256,/^[A-F0-9]{64}$/)
    assert.equal(c.actualAdmin.database,'postgres');assert.equal(c.actualAdmin.username,'tili');assert.equal(c.actualAdmin.port,5432);oid(c.actualAdmin.roleOID);assert.equal(c.targetOwnerRoleOID,c.actualAdmin.roleOID)
    assert.equal(c.actualAdmin.version.startsWith('16.'),true);assert.equal(c.actualAdmin.createPrivilege,true)
    assert.equal(c.service.id,p.context.postgresContainerID);assert.equal(c.service.image,'postgres:16-alpine');assert(c.service.hostBindings.some(b=>b.containerPort===5432&&b.hostPort===5432))
    assert(c.service.addresses.length>0&&c.service.addresses.every(a=>isIP(a)>0));assert(c.service.addresses.includes(c.actualAdmin.address))
    assert(Number.isFinite(Date.parse(c.beforeAt))&&Date.parse(c.createdAt)>=Date.parse(c.beforeAt))
  }
}
export function assertIdentity(row,p,c){assertCreation(c,p);assert.equal(row.name,p.targetName);assert.equal(row.username,p.username);assert.equal(row.port,p.port);assert.equal(row.oid,c.databaseOID);assert(Number.isInteger(row.pid)&&row.pid>0)
  if(p.mode==='local')assert(LOOPBACK.includes(row.address));else assert.equal(row.address,c.actualAdmin.address)
}
export function profileMigrationCount(profile){assert(['local','github-ci'].includes(profile.mode));return profile.mode==='github-ci'?167:83}
export function reviewedMigrationPins(count){
  assert([83,85,86,87,88,89,90,91,92,93,94,95,96,97,98,99,100,101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,123,124,125,126,127,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,159,160,161,162,163,164,165,166,167].includes(count),'Only pinned historical or current schemas are admitted')
  const base=readJSON(join(backend,'test-support/c04-c05-migrations.json'));assert.equal(base.length,83)
  assert.equal(new Set(base.map(f=>f.name)).size,83);assert.equal(base.at(-1).name,'1763825000000_offer_comparison_terms')
  assert.deepEqual(base.map(f=>f.name),base.map(f=>f.name).sort())
  if(count===83)return base
  const tail=readJSON(join(backend,'test-support/c04-c05-fr011-migrations.json'))
  assert.deepEqual(tail,[{"name":"1763830000000_payment_amendment_history","sha256":"CCAE6362830DA438D3A724E4F51DC18601B453CAC1D381747F26D70B0EEA5696"},{"name":"1763835000000_payment_amendment_currency_names","sha256":"C879BA7DA3A2667014640EF792AEE059E7001D2499B3B9FDC5CD25A5AA447E38"}])
  const previous=[...base,...tail];if(count===85)return previous
  const erasure=readJSON(join(backend,'test-support/c04-c05-resource-erasure-migrations.json'))
  assert.deepEqual(erasure,[{"name":"1763840000000_resource_source_erasure","sha256":"7AD0E2BCB420BA2350B587282E62EE6E95DD1CA4F59B59BDC20077B5573490D4"}])
  const historical86=[...previous,...erasure];if(count===86)return historical86
  const dayScope=readJSON(join(backend,'test-support/c04-c05-day-scope-migrations.json'))
  assert.deepEqual(dayScope,[{"name":"1763850000000_deal_day_scope_foundation","sha256":"8BAB0D541D4F545EC87A63B36B35EAF6BC8C3D5C6F8B7D6D84B3E20ACE5069BB"}])
  const historical87=[...historical86,...dayScope];if(count===87)return historical87
  const undatedTerminal=readJSON(join(backend,'test-support/c04-c05-undated-terminal-migrations.json'))
  assert.deepEqual(undatedTerminal,[{"name":"1763860000000_deal_day_scope_undated_terminal","sha256":"91633BBDC3BC20E15573A0BC7304115C386CB9BAACCE7F907F4137164A54BBCC"}])
  const historical88=[...historical87,...undatedTerminal];if(count===88)return historical88
  const atomicDay=readJSON(join(backend,'test-support/c04-c05-atomic-day-migrations.json'))
  // Fail closed until the independently reviewed forward has its final byte pin.
  assert.deepEqual(atomicDay,[{"name":"1763870000000_deal_day_scope_atomic","sha256":"FC8E1AE6E6D62DEBFFE622D36E17DEFBB4C50120DB44C161AB6228264C6644DF"}])
  const historical89=[...historical88,...atomicDay];if(count===89)return historical89
  const additional=readJSON(join(backend,'test-support/c04-c05-additional-event-migrations.json'))
  assert.deepEqual(additional,[{"name":"1763880000000_offer_event_context","sha256":"24B8B831F370E74567B409AB6943236776807AB40D37B46A21FAA2ABC72AF036"},{"name":"1763890000000_event_move_agreements","sha256":"C3A1019F88A798B4DF8802D9C5212EEF01F6F54194A98BA615DCE0C9AC613AFA"}])
  const historical90=[...historical89,additional[0]];if(count===90)return historical90
  // Candidate only: a literal final pin needs owner STOP, independent SOURCE
  // review and Root admission. Never hash/adopt a mutable migration at runtime.
  assert.match(additional[1].sha256,/^[A-F0-9]{64}$/,'Schema91 is UNADMITTED pending its frozen reviewed byte pin')
  const historical91=[...historical90,additional[1]];if(count===91)return historical91
  const snapshotFix=readJSON(join(backend,'test-support/c04-c05-event-move-fix-migrations.json'))
  assert.deepEqual(snapshotFix,[{"name":"1763900000000_event_move_snapshot_operators","sha256":"EC1635C3E1638B18B9330B889C2E456C4009C6E4928E7D9307F95C7C746476CB"}])
  assert.match(snapshotFix[0].sha256,/^[A-F0-9]{64}$/,'Schema92 is UNADMITTED pending its frozen reviewed byte pin')
  const historical92=[...historical91,...snapshotFix];if(count===92)return historical92
  const undatedAdditional=readJSON(join(backend,'test-support/c04-c05-undated-additional-migrations.json'))
  assert.deepEqual(undatedAdditional,[{"name":"1763910000000_additional_event_undated","sha256":"4FF66E47B92954A8DCA6D430925143727B99FC3FD54376FEB24A4B96E6CC59D4"}])
  assert.match(undatedAdditional[0].sha256,/^[A-F0-9]{64}$/,'Schema93 is UNADMITTED without its frozen independently reviewed byte pin')
  const historical93=[...historical92,...undatedAdditional];if(count===93)return historical93
  const calendarBounds=readJSON(join(backend,'test-support/c04-c05-calendar-bounds-migrations.json'))
  assert.deepEqual(calendarBounds,[{"name":"1763920000000_legacy_calendar_bounds","sha256":"29A7F1A69E69FE36013707DB036418159B8D69973BD626017BB5A6926CBC9A6C"}])
  const historical94=[...historical93,...calendarBounds];if(count===94)return historical94
  const adoption=readJSON(join(backend,'test-support/c04-c05-adoption-migrations.json'))
  assert.deepEqual(adoption,[{"name":"1763930000000_legacy_calendar_adoption","sha256":"C957ECB47E8BCBD711FCCD9FA9698E161EFE01D7A9982245EE5676555AC89099"}])
  const historical95=[...historical94,...adoption];if(count===95)return historical95
  const invitation=readJSON(join(backend,'test-support/c04-c05-invitation-design-migrations.json'));assert.deepEqual(invitation,[{name:'1764800000000_invitation_designs',sha256:'751F70916DA4E31284CD6D456D4DDF1BC2D0743C95613054F13CC78829E5327B'}])
  const historical96=[...historical95,...invitation];if(count===96)return historical96
  const actions=readJSON(join(backend,'test-support/c04-c05-tilly-actions-migrations.json'));assert.deepEqual(actions,[{name:'1764810000000_tilly_task_actions',sha256:'25E3AD028D498E1C3C76C256A44B4FFFAE05F51421FC66875146F66FE6161383'}])
  const historical97=[...historical96,...actions];if(count===97)return historical97
  const auditFix=readJSON(join(backend,'test-support/c04-c05-adoption-audit-migrations.json'))
  assert.deepEqual(auditFix,[{name:'1764820000000_calendar_adoption_audit_fixes',sha256:'22F15D21C3FC04AB15FB4C1D55A6F8F16BCC4CAD1A93B6C5E3FC7D8C174C8F45'}])
  const historical98=[...historical97,...auditFix];if(count===98)return historical98
  const managedMedia=readJSON(join(backend,'test-support/c04-c05-managed-media-migrations.json'))
  assert.deepEqual(managedMedia,[{name:'1764830000000_managed_portfolio_media',sha256:'2FCDAA78A7350E8A2C01649B6F500C1FC8A727A3616E440B62BED9C2522F059C'}])
  const historical99=[...historical98,...managedMedia];if(count===99)return historical99
  const managedAlbum=readJSON(join(backend,'test-support/c04-c05-managed-album-migrations.json'))
  assert.deepEqual(managedAlbum,[{name:'1764840000000_managed_guest_album',sha256:'7C6BC9569EFFA42992D23F3EF680D5FDFAB17F56DAE9B954A26B9DC8F8E89700'}])
  const historical100=[...historical99,...managedAlbum];if(count===100)return historical100
  const managedContract=readJSON(join(backend,'test-support/c04-c05-managed-contract-migrations.json'))
  assert.deepEqual(managedContract,[{name:'1764850000000_managed_contract_attachment',sha256:'870F039C20CFB231536BE7F6A51C2AFB431F419A58317144956E7646474EE2C3'}])
  const historical101=[...historical100,...managedContract];if(count===101)return historical101
  const planB=readJSON(join(backend,'test-support/c04-c05-planb-migrations.json'))
  assert.deepEqual(planB,[{name:'1764860000000_planb_notification_batches',sha256:'A741850B56DF5A289675C5F1B57544CF253747F426C96FAAE1ABCEA3024366AA'}])
  const historical102=[...historical101,...planB];if(count===102)return historical102
  const scenarios=readJSON(join(backend,'test-support/c04-c05-planb-scenario-migrations.json'))
  assert.deepEqual(scenarios,[{name:'1764870000000_planb_scenarios',sha256:'A5298A9BBCCE0C7F7B366145C05AD5E1ADAF88C15183CDC29569B4EB803DB61A'}])
  const historical103=[...historical102,...scenarios];if(count===103)return historical103
  const guestAddress=readJSON(join(backend,'test-support/c04-c05-planb-guest-migrations.json'))
  assert.deepEqual(guestAddress,[{name:'1764880000000_planb_guest_address',sha256:'56FA4123CE019C65FD6C13C347CE319FC0B066D490451532045FF268FEA4F4CC'}])
  const historical104=[...historical103,...guestAddress];if(count===104)return historical104
  const coordination=readJSON(join(backend,'test-support/c04-c05-dayx-coordination-migrations.json'))
  assert.deepEqual(coordination,[{name:'1764890000000_dayx_coordination',sha256:'6491A36FF2D04A8D5FE86013DF49C002146CC1CB3A92386A9696E6E97673FE27'}])
  const historical105=[...historical104,...coordination];if(count===105)return historical105
  const urgentEvent=readJSON(join(backend,'test-support/c04-c05-planb-urgent-event-migrations.json'))
  assert.deepEqual(urgentEvent,[{name:'1764900000000_planb_urgent_event',sha256:'6A2527F1E817ECCB6578D1D02252436C654C66A164D27D425E757255EDF9477A'}])
  const historical106=[...historical105,...urgentEvent];if(count===106)return historical106
  const delivery=readJSON(join(backend,'test-support/c04-c05-order-delivery-migrations.json'))
  assert.deepEqual(delivery,[{name:'1764910000000_order_deliveries',sha256:'E6780126E53D415E34D4E5C35E6158354E3B1E1E8D8E720FFD95D2BB78265E47'}])
  const historical107=[...historical106,...delivery];if(count===107)return historical107
  const files=readJSON(join(backend,'test-support/c04-c05-order-delivery-files-migrations.json'))
  assert.deepEqual(files,[{name:'1764920000000_order_delivery_files',sha256:'B5704764CFB03E151C452082554DBDEAFEE16CC43689D01E36184AB2AAD50997'}])
  const historical108=[...historical107,...files];if(count===108)return historical108
  const thanks=readJSON(join(backend,'test-support/c04-c05-guest-thanks-migrations.json'))
  assert.deepEqual(thanks,[{name:'1764930000000_guest_thanks',sha256:'4B19AF0D9F54F669AACB4C848C4C8602631EB358AD15AF8AEE6B69D5BC97A9FD'}])
  const historical109=[...historical108,...thanks];if(count===109)return historical109
  const support=readJSON(join(backend,'test-support/c04-c05-support-cases-migrations.json'))
  assert.deepEqual(support,[{name:'1764940000000_support_cases',sha256:'213E633952717F0F2039B0FED98ADFC5DD7C4A984E1749D4741BC33F786E6BE3'}])
  const historical110=[...historical109,...support];if(count===110)return historical110
  const complaint=readJSON(join(backend,'test-support/c04-c05-complaint-public-reason-migrations.json'))
  assert.deepEqual(complaint,[{name:'1764950000000_complaint_public_reason',sha256:'21AF35487161F8D8C879ED601671203D520BD7C11B66269BF9E54E9F659B453F'}])
  const historical111=[...historical110,...complaint];if(count===111)return historical111
  const appeal=readJSON(join(backend,'test-support/c04-c05-complaint-appeals-migrations.json'))
  assert.deepEqual(appeal,[{name:'1764960000000_complaint_appeals',sha256:'21FCF9B7024E003926411F8818A42D94F167076DE5042F6977444C0C8C0B1E63'}])
  const historical112=[...historical111,...appeal];if(count===112)return historical112
  const tipDecisions=readJSON(join(backend,'test-support/c04-c05-home-tip-decisions-migrations.json'))
  assert.deepEqual(tipDecisions,[{name:'1764970000000_home_tip_decisions',sha256:'3C4E454A94AFC1E6F378DB99D9788A367FA15A29EF8986F8AD1E02D6B503EF70'}])
  const historical113=[...historical112,...tipDecisions];if(count===113)return historical113
  const taskApplicability=readJSON(join(backend,'test-support/c04-c05-task-applicability-migrations.json'))
  assert.deepEqual(taskApplicability,[{name:'1764980000000_task_applicability',sha256:'3AE1BBC8A1671070CC7F24538C25BC67D23EEDACD12C37C7F83A628509C181AD'}])
  const historical114=[...historical113,...taskApplicability];if(count===114)return historical114
  const checklistStages=readJSON(join(backend,'test-support/c04-c05-checklist-plan-stages-migrations.json'))
  assert.deepEqual(checklistStages,[{name:'1764990000000_checklist_plan_stages',sha256:'85EC470F1B13A493F955856F38677C552F1693B5FD7E11B9489AAC668CCDD346'}])
  const historical115=[...historical114,...checklistStages];if(count===115)return historical115
  const finalMenu=readJSON(join(backend,'test-support/c04-c05-checklist-final-menu-migrations.json'))
  assert.deepEqual(finalMenu,[{name:'1765000000000_checklist_final_menu',sha256:'754439AF02B4F9A6A0D45F74DC0FE5663CA930F28AF0B671266DF7A7A03154BD'}])
  const historical116=[...historical115,...finalMenu];if(count===116)return historical116
  const decisions=readJSON(join(backend,'test-support/c04-c05-couple-decisions-migrations.json'))
  assert.deepEqual(decisions,[{name:'1765010000000_couple_decisions',sha256:'8C47C82216ED8309B07E18E98FCCC1CE1EF8D9C6169C4878DEDE9EFCA41608BC'}])
  const historical117=[...historical116,...decisions];if(count===117)return historical117
  const delegations=readJSON(join(backend,'test-support/c04-c05-wedding-task-delegations-migrations.json'))
  assert.deepEqual(delegations,[{name:'1765020000000_wedding_task_delegations',sha256:'8C0553FAA4197E65F028D7FE6F6CD193443D2380C9B8598215CC17539D48132D'}])
  const historical118=[...historical117,...delegations];if(count===118)return historical118
  const pricing=readJSON(join(backend,'test-support/c04-c05-offer-pricing-migrations.json'))
  assert.deepEqual(pricing,[{name:'1765030000000_offer_price_breakdowns',sha256:'1183F6515CB3D8196A74D2B558641016D9D6A80D7C39C4D80BC5E122C77AB783'}])
  const historical119=[...historical118,...pricing];if(count===119)return historical119
  const formula=readJSON(join(backend,'test-support/c04-c05-offer-formula-migrations.json'))
  assert.deepEqual(formula,[{name:'1765040000000_offer_price_formula',sha256:'6120F961D755812781F4C18F45299C58E01F64CA0E4D6FAEA57847188FADCA51'}])
  const historical120=[...historical119,...formula];if(count===120)return historical120
  const family=readJSON(join(backend,'test-support/c04-c05-family-contribution-migrations.json'))
  assert.deepEqual(family,[{name:'1765050000000_budget_family_contributions',sha256:'2A69BF230D9CB3BEC148F18F6AB41208A4AE49B8E45896E97A6046923FD5EDEA'}])
  const historical121=[...historical120,...family];if(count===121)return historical121
  const dealLinks=readJSON(join(backend,'test-support/c04-c05-budget-deal-link-migrations.json'))
  assert.deepEqual(dealLinks,[{name:'1765060000000_budget_deal_links',sha256:'495AE992B7B6B5A5B9E4ECB598E7864FC711A047BD7FDA0C15C844866C34FBF5'}])
  const historical122=[...historical121,...dealLinks];if(count===122)return historical122
  const purchases=readJSON(join(backend,'test-support/c04-c05-wedding-purchases-migrations.json'))
  assert.deepEqual(purchases,[{name:'1765070000000_wedding_purchases',sha256:'FD20D550F8E597AB6DD0315B6628E480D34070BCC033FFAAD86B82AFE37B5B15'}])
  const historical123=[...historical122,...purchases];if(count===123)return historical123
  const rentals=readJSON(join(backend,'test-support/c04-c05-wedding-rental-deposits-migrations.json'))
  assert.deepEqual(rentals,[{name:'1765080000000_wedding_rental_deposits',sha256:'B6E51ACC7CCE069D0C48975CCB951FE3C5931C2AAC20D7BF92715EDC1AC9D804'}])
  const historical124=[...historical123,...rentals];if(count===124)return historical124
  const itemSets=readJSON(join(backend,'test-support/c04-c05-wedding-item-sets-migrations.json'))
  assert.deepEqual(itemSets,[{name:'1765090000000_wedding_item_sets',sha256:'303B3DCF14C9F2DF11EDAB575E74B7D8702EEE8A51EA6113D082F6140F5DB832'}])
  const historical125=[...historical124,...itemSets];if(count===125)return historical125
  const trips=readJSON(join(backend,'test-support/c04-c05-shuttle-trips-migrations.json'))
  assert.deepEqual(trips,[{name:'1765100000000_shuttle_trips',sha256:'8256E88AE9056F6C961C1ECB33BEED209A83EFFE6838BE179ABDEA29512E63F8'}])
  const historical126=[...historical125,...trips];if(count===126)return historical126
  const changes=readJSON(join(backend,'test-support/c04-c05-shuttle-changes-migrations.json'))
  assert.deepEqual(changes,[{name:'1765110000000_shuttle_changes',sha256:'51B3489482A2153F90A3DEC91E056D0CBD89A284A8E837FF68445FAE86A3FC5E'}])
  const historical127=[...historical126,...changes];if(count===127)return historical127
  const arrival=readJSON(join(backend,'test-support/c04-c05-arrival-boarding-migrations.json'))
  assert.deepEqual(arrival,[{name:'1765120000000_arrival_boarding',sha256:'8F360149F3F0A4C9479F0B6628052D5B1C42D10536C3D2AF3E893E8383A646EA'}])
  const historical128=[...historical127,...arrival];if(count===128)return historical128
  const lodging=readJSON(join(backend,'test-support/c04-c05-person-lodging-migrations.json'))
  assert.deepEqual(lodging,[{name:'1765130000000_person_lodging',sha256:'C553F1E9E37C65FCF0E8DE0798201AD0179A8242A6A7F398301906B58A7BDC2F'}])
  const historical129=[...historical128,...lodging];if(count===129)return historical129
  const staff=readJSON(join(backend,'test-support/c04-c05-wedding-staff-migrations.json'))
  assert.deepEqual(staff,[{name:'1765140000000_wedding_staff_delegations',sha256:'BFA5BD3327077122A42D1B06F6E90D7BB6DABC6095C72AB2B10F8E8DBB6B76CA'}])
  const historical130=[...historical129,...staff];if(count===130)return historical130
  const supportWeddings=readJSON(join(backend,'test-support/c04-c05-support-wedding-migrations.json'))
  assert.deepEqual(supportWeddings,[{name:'1765150000000_support_case_weddings',sha256:'D563FCF1E7B8713C162F28EE7AA265F2D266B133B8446B68CCB87BF4259D0E0D'}])
  const historical131=[...historical130,...supportWeddings];if(count===131)return historical131
  const agreements=readJSON(join(backend,'test-support/c04-c05-contract-agreement-migrations.json'))
  assert.deepEqual(agreements,[{name:'1765160000000_contract_agreements',sha256:'A6BE794B6BED98777CBAE9679DFB3DC5321CCFC5E434CEFA87542F853D63B5E3'}])
  const historical132=[...historical131,...agreements];if(count===132)return historical132
  const vendorFreeDates=readJSON(join(backend,'test-support/c04-c05-vendor-free-date-migrations.json'))
  assert.deepEqual(vendorFreeDates,[{name:'1765170000000_vendor_free_date_confirmations',sha256:'278DEAD5854B00F2E21814A3CB1A5A3DB49585FAB7B607063740A81C398F2368'}])
  const historical133=[...historical132,...vendorFreeDates];if(count===133)return historical133
  const externalCalendar=readJSON(join(backend,'test-support/c04-c05-external-calendar-migrations.json'))
  assert.deepEqual(externalCalendar,[{name:'1765180000000_vendor_external_calendar',sha256:'E403EF6C3619EC842BF9F7A3C707AB43FEDCFD98962548C148819D9022984BF1'}])
  const historical134=[...historical133,...externalCalendar];if(count===134)return historical134
  const weddingDateTask=readJSON(join(backend,'test-support/c04-c05-wedding-date-task-migrations.json'))
  assert.deepEqual(weddingDateTask,[{name:'1765190000000_complete_wedding_date_task',sha256:'C9B99DDC88307B31B7B98F9D9A1D55F96F3FC93ADFE3E28C723723D0FDACCDBC'}])
  const historical135=[...historical134,...weddingDateTask];if(count===135)return historical135
  const priceHistory=[...historical135,{name:'1765600000000_service_plan_prices',sha256:'4954F6B3E034EFFC86A0501BEF982796042172688123CAE0A406C2B5A097ABBB'}]
  if(count===136)return priceHistory
  const manualOrderHistory=[...priceHistory,{name:'1765610000000_service_plan_manual_orders',sha256:'870F222DCB889EDFB16D929BBA425B551DFAB011A5676ACFC30EC3762155F1FF'}]
  if(count===137)return manualOrderHistory
  const guestNotesHistory=[...manualOrderHistory,{name:'1765620000000_guest_accommodation_notes',sha256:'A8DA1D24CECA8369A1CF0AB0A8FAE3212ABBF414FBCDD64048000D4CE3E37375'}]
  if(count===138)return guestNotesHistory
  const calendarFeedHistory=[...guestNotesHistory,{name:'1765630000000_vendor_calendar_feeds',sha256:'C480A3A21A5AF3AA798396D41ABFBEC538C6E46F62C421EFD39EEB2DFEE448C4'}]
  if(count===139)return calendarFeedHistory
  const micrositeHistory= [...calendarFeedHistory,{name:'1765640000000_wedding_microsites',sha256:'CFA89BDFC64D16DC885FCB051137B7F18D1BAEB68C12F864031909C03B4578CA'}]
  if(count===140)return micrositeHistory
  const artistHistory=[...micrositeHistory,{name:'1765650000000_vendor_artist_profile',sha256:'28327468756BC3F35673AC7A72EDC31F4BCD87BAEE7550D511C045A389A8CF6C'}]
  if(count===141)return artistHistory
  const giftHistory=[...artistHistory,{name:'1765660000000_received_wedding_gifts',sha256:'78C466E38D2F02035159B82C339847FE8EE4E6C5B77A7B9924F7B72B9E22CC68'}]
  if(count===142)return giftHistory
  const familySideHistory=[...giftHistory,{name:'1765670000000_budget_family_contribution_sides',sha256:'6027BE9662740F8C2FEC1F21987EC7019C7AD59BB710D5C6AF5EB514CC88CCEE'}]
  if(count===143)return familySideHistory
  const telegramHistory=[...familySideHistory,{name:'1765680000000_telegram_guest_notices',sha256:'E5AD82E29D604E00BC8F80DDA402F180A84B8BDB44D2E33508CFE537BF207B80'}]
  if(count===144)return telegramHistory
  const storageHistory = [...telegramHistory,{name:'1765690000000_account_recovery',sha256:'2E583A1C06EAEF25FE171DAFC7F09FCC103BF5D5D0E003F9AA0DE8106BE1660F'}]
  if(count===145)return storageHistory
  const queueHistory=[...storageHistory,{name:'1765720000000_account_recovery_request_queue',sha256:'804F6E7CEC51DE67BD15C5F6654E515CC187A734E72A84C59C01045A6EBEDAC8'}]
  if(count===146)return queueHistory
  const arrivalsHistory=[...queueHistory,{name:'1765730000000_guest_arrivals',sha256:'693EE4FF3E39669C79C10729AD2F51509920A77698FC8287787905CFB3545FF7'}]
  if(count===147)return arrivalsHistory
  const prePartyHistory=[...arrivalsHistory,{name:'1765740000000_wedding_pre_party_plans',sha256:'CDBE85878863514AAF095EE52069B1E302BA75CF8341C7B3F3AE8CC4F16E7CB5'}]
  if(count===148)return prePartyHistory
  const hallPlansHistory=[...prePartyHistory,{name:'1765750000000_vendor_hall_plans',sha256:'8507225C7F8BE092C45734088F5E047513C63FB887CEE3D02513ABC383C03E19'}]
  if(count===149)return hallPlansHistory
  const hallPlacementHistory=[...hallPlansHistory,{name:'1765760000000_seating_hall_placement',sha256:'4E9FCE6D10DCCBAF8138BDEA2FAFBE908F40A926BC3021DD4BCF84AF07E493AA'}]
  if(count===150)return hallPlacementHistory
  const rentalReturnHistory=[...hallPlacementHistory,{name:'1765770000000_wedding_rental_return_details',sha256:'0C5F284CE1E6E79061C2C91AC5AA337BA1F950C3DCDF75AA450D6549E09EB62F'}]
  if(count===151)return rentalReturnHistory
  const eventMenuHistory=[...rentalReturnHistory,{name:'1765780000000_event_banquet_menus',sha256:'3FC290FBAAB43982A52EFEA47AA3FAEA66F89E3CF9C5BF3F19F95708658307C9'}]
  if(count===152)return eventMenuHistory
  const venueMenuHistory=[...eventMenuHistory,{name:'1765790000000_venue_banquet_menu_agreements',sha256:'5A1245C2D095BC8D88899952890CA3231CD8B21C1BD3BE5E0A35E73952C603AA'}]
  if(count===153)return venueMenuHistory
  const vendorProfileHistory=[...venueMenuHistory,{name:'1765800000000_vendor_profile_revision',sha256:'3785A59D7EF730D75842D7F5B363248096699A3DF1D3E7A3A5F19D258D5106EF'}]
  if(count===154)return vendorProfileHistory
  const eventCoordinationHistory=[...vendorProfileHistory,{name:'1765810000000_event_coordination_scope',sha256:'5447FCBCE43BA579078A225266D0E59E1CE6E2A9B08C218E054DFA735DFD8D19'}]
  if(count===155)return eventCoordinationHistory
  const externalChatRetryHistory=[...eventCoordinationHistory,{name:'1765820000000_external_vendor_message_retries',sha256:'E28C0A1B8FCECEBADB990D7D42502E3AA0A146AF762B38FE845F73357E10BFE4'}]
  if(count===156)return externalChatRetryHistory
  const complaintReasonDetailHistory=[...externalChatRetryHistory,{name:'1765830000000_complaint_reason_detail',sha256:'D47ED582D42DC8CE44366072866FC39213376C9783A3CC273BB71D2624109796'}]
  if(count===157)return complaintReasonDetailHistory
  const verificationDeclarationHistory=[...complaintReasonDetailHistory,{name:'1765840000000_vendor_verification_declarations',sha256:'5B6C3CEE40701DA58C34E8D307B0FB964770D922B88FCC4CBFA40C3E0208316B'}]
  if(count===158)return verificationDeclarationHistory
  const safeDealHistory = [...verificationDeclarationHistory,{name:'1765850000000_vendor_safe_deal',sha256:'F754D7383717887BF265C66E55BCB1510E6069B69DB390BF879E6B19B9C987DC'}]
  if(count===159)return safeDealHistory
  const verificationUploadHistory = [...safeDealHistory,{name:'1765860000000_vendor_verification_private_upload',sha256:'9D765B1A0CC67A94CC37B10956009E24EFEE0967CE457920E0D43F720E9DF601'}]
  if(count===160)return verificationUploadHistory
  const albumPhotoModerationHistory = [...verificationUploadHistory,{name:'1765870000000_album_photo_moderation_receipt',sha256:'D5F7804FEB53806C4B56E2F5B78B28BF494E3AB7D28229163098E0E2FD42D104'}]
  if(count===161)return albumPhotoModerationHistory
  const offerResourceAgreementHistory = [...albumPhotoModerationHistory,{name:'1765880000000_offer_resource_agreement',sha256:'948193820B63865F644D225F431FC6A5EAA2AC8FB5E4C15B1E483B99149A2322'}]
  if(count===162)return offerResourceAgreementHistory
  const resourceReplacementHistory = [...offerResourceAgreementHistory,{name:'1765890000000_resource_vendor_replacement',sha256:'52D0336CECF39EB710A23F3A5F7909BACC3B7C9FC6F956C168C234A7371DE2E5'}]
  if(count===163)return resourceReplacementHistory
  const chatMessageRevisionsHistory = [...resourceReplacementHistory,{name:'1765900000000_chat_message_revisions',sha256:'D7105B0D5A559F26425C688E616E4D3D720D9E4A0DEA9C545AF088CF8BB93DD3'}]
  if(count===164)return chatMessageRevisionsHistory
  const rescheduleDatePreviewHistory = [...chatMessageRevisionsHistory,{name:'1765910000000_wedding_reschedule_date_preview',sha256:'5AF3328A22779F2D822438B9B05761E4978A4F203E99E037845896E9D8776A87'}]
  if(count===165)return rescheduleDatePreviewHistory
  const eventArrivalPendingHistory = [...rescheduleDatePreviewHistory,{name:'1765920000000_event_arrival_pending',sha256:'DB390AB93985F53F9B7FC0EE6AE9A4E2DE3FDB7389C2686C0B79A3A1E665719B'}]
  if(count===166)return eventArrivalPendingHistory
  return [...eventArrivalPendingHistory,{name:'1765930000000_vendor_package_comparison_rate',sha256:'63466C90A6A1D1DD98BAB15223D9E074E76404CACA7D9CC588A01B511095FFA1'}]
}
export function assertJournal(actual,expected){const pins=reviewedMigrationPins(expected.length);assert.equal(new Set(expected).size,pins.length);assert.deepEqual(expected,pins.map(f=>f.name));assert.deepEqual(actual,expected)}
export function inside(root,name){assert.equal(typeof name,'string');assert(!isAbsolute(name));const path=resolve(root,name),rel=relative(realpathSync(root),realpathSync(path));assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel));return path}
export function verifySource(source){
  const kinds={c04_c05_current_source83_v1:83,c04_c05_current_source85_v1:85,c04_c05_current_source86_v1:86,c04_c05_current_source87_v1:87,c04_c05_current_source88_v1:88,c04_c05_current_source89_v1:89,c04_c05_current_source90_v1:90,c04_c05_current_source91_v1:91,c04_c05_current_source92_v1:92,c04_c05_current_source93_v1:93,c04_c05_current_source94_v1:94,c04_c05_current_source95_v1:95,c04_c05_current_source96_v1:96,c04_c05_current_source97_v1:97,c04_c05_current_source98_v1:98,c04_c05_current_source99_v1:99,c04_c05_current_source100_v1:100,c04_c05_current_source101_v1:101,c04_c05_current_source102_v1:102,c04_c05_current_source103_v1:103,c04_c05_current_source104_v1:104,c04_c05_current_source105_v1:105,c04_c05_current_source106_v1:106,c04_c05_current_source107_v1:107,c04_c05_current_source108_v1:108,c04_c05_current_source109_v1:109,c04_c05_current_source110_v1:110,c04_c05_current_source111_v1:111,c04_c05_current_source112_v1:112,c04_c05_current_source113_v1:113,c04_c05_current_source114_v1:114,c04_c05_current_source115_v1:115,c04_c05_current_source116_v1:116,c04_c05_current_source117_v1:117,c04_c05_current_source118_v1:118,c04_c05_current_source119_v1:119,c04_c05_current_source120_v1:120,c04_c05_current_source121_v1:121,c04_c05_current_source122_v1:122,c04_c05_current_source123_v1:123,c04_c05_current_source124_v1:124,c04_c05_current_source125_v1:125,c04_c05_current_source126_v1:126,c04_c05_current_source127_v1:127,c04_c05_current_source128_v1:128,c04_c05_current_source129_v1:129,c04_c05_current_source130_v1:130,c04_c05_current_source131_v1:131,c04_c05_current_source132_v1:132,c04_c05_current_source133_v1:133,c04_c05_current_source134_v1:134,c04_c05_current_source135_v1:135,c04_c05_current_source136_v1:136,c04_c05_current_source137_v1:137,c04_c05_current_source138_v1:138,c04_c05_current_source139_v1:139,c04_c05_current_source140_v1:140,c04_c05_current_source141_v1:141,c04_c05_current_source142_v1:142,c04_c05_current_source143_v1:143,c04_c05_current_source144_v1:144,c04_c05_current_source145_v1:145,c04_c05_current_source146_v1:146,c04_c05_current_source147_v1:147,c04_c05_current_source148_v1:148,c04_c05_current_source149_v1:149,c04_c05_current_source150_v1:150,c04_c05_current_source151_v1:151,c04_c05_current_source152_v1:152,c04_c05_current_source153_v1:153,c04_c05_current_source154_v1:154,c04_c05_current_source155_v1:155,c04_c05_current_source156_v1:156,c04_c05_current_source157_v1:157,c04_c05_current_source158_v1:158,c04_c05_current_source159_v1:159,c04_c05_current_source160_v1:160,c04_c05_current_source161_v1:161,c04_c05_current_source162_v1:162,c04_c05_current_source163_v1:163,c04_c05_current_source164_v1:164,c04_c05_current_source165_v1:165,c04_c05_current_source166_v1:166,c04_c05_current_source167_v1:167};assert(Object.hasOwn(kinds,source.kind));const count=kinds[source.kind];assert.equal(source.backend,realpathSync(backend));assert.equal(source.repo,realpathSync(repo));assert(source.files.length>100)
  const paths=new Set()
  for(const f of source.files){assert(!paths.has(f.path));paths.add(f.path)}
  for(const path of ['Тили-тили/backend/test-support/c04-c05-native-admission.mjs','Тили-тили/backend/test-support/c04-c05-native-admission.d.mts','Тили-тили/backend/test-support/c04-c05-migrations.json','Тили-тили/backend/test-support/c04-c05-test-inverse.json','Тили-тили/backend/vitest.c04-isolated.config.ts','Тили-тили/backend/vitest.c05-worker-isolated.config.ts','Тили-тили/backend/scripts/c04-c05-isolated-lane.mjs','Тили-тили/backend/scripts/c04-c05-receipt-barrier-control.mjs','Тили-тили/backend/test-isolated/c04FanoutAdmission.test.ts','Тили-тили/backend/test-isolated/c05WorkerFinalBatch.test.ts','.github/workflows/ci.yml','init.sh'])assert(paths.has(path))
  if(count>=85)for(const path of ['Тили-тили/backend/test-support/c04-c05-fr011-migrations.json','Тили-тили/backend/test/c04C05MigrationAdmission.test.ts'])assert(paths.has(path))
  if(count>=86)for(const path of ['Тили-тили/backend/test-support/c04-c05-resource-erasure-migrations.json','Тили-тили/backend/migrations/1763840000000_resource_source_erasure.cjs'])assert(paths.has(path))
  if(count>=87)for(const path of ['Тили-тили/backend/test-support/c04-c05-day-scope-migrations.json','Тили-тили/backend/migrations/1763850000000_deal_day_scope_foundation.cjs','Тили-тили/backend/test/c04C05DayScopeAdmission.test.ts'])assert(paths.has(path))
  if(count>=88)for(const path of ['Тили-тили/backend/test-support/c04-c05-undated-terminal-migrations.json','Тили-тили/backend/migrations/1763860000000_deal_day_scope_undated_terminal.cjs','Тили-тили/backend/test/c04C05UndatedTerminalAdmission.test.ts'])assert(paths.has(path))
  if(count>=89)for(const path of ['Тили-тили/backend/test-support/c04-c05-atomic-day-migrations.json','Тили-тили/backend/migrations/1763870000000_deal_day_scope_atomic.cjs','Тили-тили/backend/test/c04C05AtomicDayAdmission.test.ts','Тили-тили/backend/test-support/deal-day-scope-atomic-drill.mjs','Тили-тили/backend/src/deals/day-scope-write.ts','Тили-тили/backend/src/resources/day-groups.ts','Тили-тили/backend/src/resources/legacy-source.ts'])assert(paths.has(path))
  if(count>=90)for(const path of ['Тили-тили/backend/test-support/c04-c05-additional-event-migrations.json','Тили-тили/backend/migrations/1763880000000_offer_event_context.cjs','Тили-тили/backend/test/c04C05AdditionalEventAdmission.test.ts','Тили-тили/backend/src/deals/program-event-context.ts','Тили-тили/backend/src/offers/event-context.ts'])assert(paths.has(path))
  if(count>=91)for(const path of ['Тили-тили/backend/migrations/1763890000000_event_move_agreements.cjs','Тили-тили/backend/src/orders/event-moves.ts','Тили-тили/backend/src/orders/event-move-token.ts'])assert(paths.has(path))
  if(count>=92)for(const path of ['Тили-тили/backend/test-support/c04-c05-event-move-fix-migrations.json','Тили-тили/backend/migrations/1763900000000_event_move_snapshot_operators.cjs','Тили-тили/backend/test/additionalEventSnapshotValidation.test.ts'])assert(paths.has(path))
  if(count>=93)for(const path of ['Тили-тили/backend/test-support/c04-c05-undated-additional-migrations.json','Тили-тили/backend/migrations/1763910000000_additional_event_undated.cjs','Тили-тили/backend/test/additionalEventUndated.test.ts','Тили-тили/backend/test/additionalEventUndatedMove.test.ts','Тили-тили/backend/test/helpers/additionalEventUndatedFixture.ts','Тили-тили/backend/test-support/additional-event-undated-migration-drill.mjs'])assert(paths.has(path))
  if(count>=94)for(const path of ['Тили-тили/backend/test-support/c04-c05-calendar-bounds-migrations.json','Тили-тили/backend/migrations/1763920000000_legacy_calendar_bounds.cjs','Тили-тили/backend/test-support/calendar-bounds-migration-drill.mjs'])assert(paths.has(path))
  if(count>=95)for(const path of ['Тили-тили/backend/test-support/c04-c05-adoption-migrations.json','Тили-тили/backend/migrations/1763930000000_legacy_calendar_adoption.cjs'])assert(paths.has(path))
  if(count>=96)for(const path of ['Тили-тили/backend/test-support/c04-c05-invitation-design-migrations.json','Тили-тили/backend/migrations/1764800000000_invitation_designs.cjs','Тили-тили/backend/src/invitations/design.ts','Тили-тили/backend/src/routes/invitationDesign.ts','Тили-тили/backend/test/invitationDesign.test.ts','Тили-тили/backend/test/ossProductMigrations.test.ts','Тили-тили/backend/test-support/oss-product-migration-drill.mjs','Тили-тили/backend/test/fixtures/oss031-animated.png','Тили-тили/backend/test/fixtures/oss031-animated.webp'])assert(paths.has(path))
  if(count>=97)for(const path of ['Тили-тили/backend/test-support/c04-c05-tilly-actions-migrations.json','Тили-тили/backend/migrations/1764810000000_tilly_task_actions.cjs','Тили-тили/backend/src/tilly/actions.ts','Тили-тили/backend/test/tillyActions.test.ts','Тили-тили/backend/test/c04C05OssProductAdmission.test.ts'])assert(paths.has(path))
  if(count>=98)for(const path of ['Тили-тили/backend/test-support/c04-c05-adoption-audit-migrations.json','Тили-тили/backend/migrations/1764820000000_calendar_adoption_audit_fixes.cjs','Тили-тили/backend/test-support/calendar-adoption-audit-migration-drill.mjs','Тили-тили/backend/test-support/ecosystem-snapshot.mjs','Тили-тили/backend/src/orders/terms.ts','Тили-тили/backend/src/routes/orders.ts','Тили-тили/backend/test/resourceAdoption372.test.ts','Тили-тили/backend/test/ecosystemDelivery.test.ts','Тили-тили/backend/test/orderResourcePlan.test.ts','Тили-тили/app/src/components/OrderTerms.tsx','Тили-тили/app/src/components/OrderTerms.test.tsx'])assert(paths.has(path))
  if(count>=99)for(const path of ["Тили-тили/backend/test-support/c04-c05-managed-media-migrations.json", "Тили-тили/backend/test/c04C05ManagedMediaAdmission.test.ts", "Тили-тили/app/src/lib/dictionary.test.ts", "Тили-тили/app/src/lib/mediaErrorTranslations.test.ts", "Тили-тили/backend/test-support/managed-media-migration-drill.mjs", "Тили-тили/backend/migrations/1764830000000_managed_portfolio_media.cjs", "Тили-тили/backend/src/media/config.ts", "Тили-тили/backend/src/media/storage.ts", "Тили-тили/backend/src/media/scanner.ts", "Тили-тили/backend/src/media/photo.ts", "Тили-тили/backend/src/media/service.ts", "Тили-тили/backend/src/media/portfolio.ts", "Тили-тили/backend/src/media/routes.ts", "Тили-тили/backend/src/app.ts", "Тили-тили/backend/src/routes/vendor.ts", "Тили-тили/backend/src/routes/users.ts", "Тили-тили/backend/src/jobs/index.ts", "Тили-тили/backend/src/vendor/profile-locks.ts", "Тили-тили/backend/src/auth/consent.ts", "Тили-тили/backend/test/mediaManagedApi.test.ts", "Тили-тили/backend/test/mediaConfig.test.ts", "Тили-тили/backend/test/mediaStorage.test.ts", "Тили-тили/backend/test/mediaScanner.test.ts", "Тили-тили/backend/test/mediaPhoto.test.ts", "Тили-тили/backend/test/helpers/managedMediaFixture.ts", "Тили-тили/backend/test/helpers/mediaTransportFixture.ts", "Тили-тили/backend/vitest.serial.json", "Тили-тили/backend/src/contract/api.generated.ts", "Тили-тили/backend/src/contract/paths.generated.ts", "Тили-тили/backend/src/contract/schemas.generated.ts", "Тили-тили/Тили-тили_API_openapi.yaml", "Тили-тили/app/src/components/PortfolioPhotos.tsx", "Тили-тили/app/src/components/PortfolioPhotos.test.tsx", "Тили-тили/app/src/pages/VendorApp.tsx", "Тили-тили/app/src/lib/api/client.ts", "Тили-тили/app/src/lib/api/vendor.ts", "Тили-тили/app/src/lib/api/media.ts", "Тили-тили/app/src/lib/api/media.test.ts", "Тили-тили/app/src/lib/api/schema.ts", "Тили-тили/app/src/lib/i18n.en.media.ts", "Тили-тили/app/src/lib/i18n.en.ts"])assert(paths.has(path))
  if(count>=100)for(const path of [
    'Тили-тили/backend/migrations/1764840000000_managed_guest_album.cjs',
    'Тили-тили/backend/test-support/c04-c05-managed-album-migrations.json',
    'Тили-тили/backend/test-support/managed-album-migration-drill.mjs',
    'Тили-тили/backend/test/helpers/albumGrantConfig.ts',
    'Тили-тили/backend/src/routes/day.ts',
    'Тили-тили/app/src/pages/GuestAlbum.tsx',
    'Тили-тили/app/src/components/AlbumPhotoImage.tsx',
    'Тили-тили/app/src/lib/api/album.ts',
  ])assert(paths.has(path))
  if(count>=101)for(const path of [
    'Тили-тили/backend/migrations/1764850000000_managed_contract_attachment.cjs',
    'Тили-тили/backend/test-support/c04-c05-managed-contract-migrations.json',
    'Тили-тили/backend/test-support/managed-contract-migration-drill.mjs',
    'Тили-тили/backend/src/media/contractPdf.ts',
    'Тили-тили/backend/src/routes/documents.ts',
    'Тили-тили/app/src/components/ContractAttachments.tsx',
    'Тили-тили/app/src/lib/api/contractAttachments.ts',
    'Тили-тили/app/src/pages/VendorExtras.tsx',
    'Тили-тили/app/src/pages/Wedding.tsx',
  ])assert(paths.has(path))
  if(count>=102)for(const path of [
    'Тили-тили/backend/migrations/1764860000000_planb_notification_batches.cjs',
    'Тили-тили/backend/test-support/c04-c05-planb-migrations.json',
    'Тили-тили/backend/test-support/planb-notification-migration-drill.mjs',
    'Тили-тили/backend/src/routes/dayx.ts',
    'Тили-тили/backend/src/notify/delivery-status.ts',
    'Тили-тили/backend/src/notify/enrolled.ts',
    'Тили-тили/backend/test/planbInitialization.test.ts',
    'Тили-тили/app/src/pages/Smart.tsx',
  ])assert(paths.has(path))
  if(count>=103)for(const path of [
    'Тили-тили/backend/migrations/1764870000000_planb_scenarios.cjs',
    'Тили-тили/backend/test-support/c04-c05-planb-scenario-migrations.json',
    'Тили-тили/backend/src/planb/scenarios.ts',
    'Тили-тили/backend/src/planb/preview.ts',
    'Тили-тили/backend/src/wedding/access.ts',
  ])assert(paths.has(path))
  if(count>=104)for(const path of [
    'Тили-тили/backend/migrations/1764880000000_planb_guest_address.cjs',
    'Тили-тили/backend/test-support/c04-c05-planb-guest-migrations.json',
    'Тили-тили/backend/src/routes/day.ts',
    'Тили-тили/app/src/pages/Invite.tsx',
  ])assert(paths.has(path))
  if(count>=105)for(const path of [
    'Тили-тили/backend/migrations/1764890000000_dayx_coordination.cjs',
    'Тили-тили/backend/test-support/c04-c05-dayx-coordination-migrations.json',
    'Тили-тили/backend/src/routes/dayxCoordination.ts',
    'Тили-тили/app/src/components/DayXCoordination.tsx',
    'Тили-тили/app/src/lib/api/weddingWrite.ts',
  ])assert(paths.has(path))
  if(count>=106)for(const path of [
    'Тили-тили/backend/migrations/1764900000000_planb_urgent_event.cjs',
    'Тили-тили/backend/test-support/c04-c05-planb-urgent-event-migrations.json',
    'Тили-тили/backend/src/notify/planb-urgency.ts',
    'Тили-тили/backend/src/notify/preflight.ts',
    'Тили-тили/backend/src/notify/notice-transactions.ts',
    'Тили-тили/backend/src/notify/notify.ts',
    'Тили-тили/app/src/components/PlanBPreviewDetails.tsx',
  ])assert(paths.has(path))
  if(count>=107)for(const path of [
    'Тили-тили/backend/migrations/1764910000000_order_deliveries.cjs',
    'Тили-тили/backend/test-support/c04-c05-order-delivery-migrations.json',
    'Тили-тили/backend/src/orders/delivery.ts',
    'Тили-тили/backend/src/routes/orders.ts',
    'Тили-тили/app/src/components/OrderDelivery.tsx',
    'Тили-тили/app/src/lib/api/orders.ts',
  ])assert(paths.has(path))
  if(count>=108)for(const path of [
    'Тили-тили/backend/migrations/1764920000000_order_delivery_files.cjs',
    'Тили-тили/backend/test-support/c04-c05-order-delivery-files-migrations.json',
    'Тили-тили/backend/test-support/order-delivery-files-migration-drill.mjs',
    'Тили-тили/backend/src/media/service.ts',
    'Тили-тили/backend/test/mediaManagedApi.test.ts',
    'Тили-тили/app/src/lib/api/orderDeliveryFiles.ts',
  ])assert(paths.has(path))
  if(count>=109)for(const path of [
    'Тили-тили/backend/migrations/1764930000000_guest_thanks.cjs',
    'Тили-тили/backend/test-support/c04-c05-guest-thanks-migrations.json',
    'Тили-тили/backend/test-support/guest-thanks-migration-drill.mjs',
    'Тили-тили/backend/src/guests/thanks.ts',
    'Тили-тили/backend/src/routes/thanks.ts',
    'Тили-тили/app/src/components/GuestThanks.tsx',
    'Тили-тили/app/src/lib/api/thanks.ts',
  ])assert(paths.has(path))
  if(count>=110)for(const path of [
    'Тили-тили/backend/migrations/1764940000000_support_cases.cjs',
    'Тили-тили/backend/test-support/c04-c05-support-cases-migrations.json',
    'Тили-тили/backend/test-support/support-cases-migration-drill.mjs',
    'Тили-тили/backend/src/routes/support.ts',
    'Тили-тили/backend/test/stage8.test.ts',
  ])assert(paths.has(path))
  if(count>=111)for(const path of [
    'Тили-тили/backend/migrations/1764950000000_complaint_public_reason.cjs',
    'Тили-тили/backend/test-support/c04-c05-complaint-public-reason-migrations.json',
    'Тили-тили/backend/test-support/complaint-public-reason-migration-drill.mjs',
    'Тили-тили/backend/src/reviews/complaint-history.ts',
    'Тили-тили/app/src/pages/OwnComplaints.tsx',
  ])assert(paths.has(path))
  if(count>=112)for(const path of [
    'Тили-тили/backend/migrations/1764960000000_complaint_appeals.cjs',
    'Тили-тили/backend/test-support/c04-c05-complaint-appeals-migrations.json',
    'Тили-тили/backend/test-support/complaint-appeals-migration-drill.mjs',
    'Тили-тили/backend/src/routes/complaintAppeals.ts',
    'Тили-тили/backend/src/reviews/complaint-decisions.ts',
  ])assert(paths.has(path))
  if(count>=113)for(const path of [
    'Тили-тили/backend/migrations/1764970000000_home_tip_decisions.cjs',
    'Тили-тили/backend/test-support/c04-c05-home-tip-decisions-migrations.json',
    'Тили-тили/backend/test-support/home-tip-decisions-migration-drill.mjs',
    'Тили-тили/backend/src/routes/budget.ts',
    'Тили-тили/backend/src/wedding/tips.ts',
  ])assert(paths.has(path))
  if(count>=114)for(const path of [
    'Тили-тили/backend/migrations/1764980000000_task_applicability.cjs',
    'Тили-тили/backend/test-support/c04-c05-task-applicability-migrations.json',
    'Тили-тили/backend/test-support/task-applicability-migration-drill.mjs',
    'Тили-тили/backend/src/routes/tasks.ts',
    'Тили-тили/backend/test/taskPlanning.test.ts',
  ])assert(paths.has(path))
  if(count>=115)for(const path of [
    'Тили-тили/backend/migrations/1764990000000_checklist_plan_stages.cjs',
    'Тили-тили/backend/test-support/c04-c05-checklist-plan-stages-migrations.json',
    'Тили-тили/backend/test-support/checklist-plan-stages-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/checklist-dates.ts',
    'Тили-тили/backend/src/wedding/templates.ts',
  ])assert(paths.has(path))
  if(count>=116)for(const path of [
    'Тили-тили/backend/migrations/1765000000000_checklist_final_menu.cjs',
    'Тили-тили/backend/test-support/c04-c05-checklist-final-menu-migrations.json',
    'Тили-тили/backend/test-support/checklist-final-menu-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/checklist-dependencies.ts',
    'Тили-тили/backend/src/tilly/actions.ts',
  ])assert(paths.has(path))
  if(count>=117)for(const path of [
    'Тили-тили/backend/migrations/1765010000000_couple_decisions.cjs',
    'Тили-тили/backend/test-support/c04-c05-couple-decisions-migrations.json',
    'Тили-тили/backend/test-support/couple-decisions-migration-drill.mjs',
    'Тили-тили/backend/src/routes/coupleDecisions.ts',
    'Тили-тили/backend/test/coupleDecisions.test.ts',
  ])assert(paths.has(path))
  if(count>=118)for(const path of [
    'Тили-тили/backend/migrations/1765020000000_wedding_task_delegations.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-task-delegations-migrations.json',
    'Тили-тили/backend/test-support/task-delegations-migration-drill.mjs',
    'Тили-тили/backend/src/routes/taskDelegations.ts',
    'Тили-тили/backend/test/taskDelegations.test.ts',
    'Тили-тили/app/src/pages/TaskDelegations.tsx',
    'Тили-тили/app/src/lib/api/taskDelegations.ts',
  ])assert(paths.has(path))
  if(count>=119)for(const path of [
    'Тили-тили/backend/migrations/1765030000000_offer_price_breakdowns.cjs',
    'Тили-тили/backend/test-support/c04-c05-offer-pricing-migrations.json',
    'Тили-тили/backend/test-support/offer-pricing-migration-drill.mjs',
    'Тили-тили/backend/src/offers/price-breakdown.ts',
    'Тили-тили/backend/test/offerPriceBreakdown.test.ts',
    'Тили-тили/app/src/components/OfferPriceBreakdown.tsx',
    'Тили-тили/app/src/lib/offerPriceComponents.ts',
  ])assert(paths.has(path))
  if(count>=120)for(const path of [
    'Тили-тили/backend/migrations/1765040000000_offer_price_formula.cjs',
    'Тили-тили/backend/test-support/c04-c05-offer-formula-migrations.json',
    'Тили-тили/backend/test-support/offer-formula-migration-drill.mjs',
    'Тили-тили/app/src/lib/offerPriceBreakdown.test.tsx',
  ])assert(paths.has(path))
  if(count>=121)for(const path of [
    'Тили-тили/backend/migrations/1765050000000_budget_family_contributions.cjs',
    'Тили-тили/backend/test-support/c04-c05-family-contribution-migrations.json',
    'Тили-тили/backend/test-support/family-contribution-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/family-contributions.ts',
    'Тили-тили/backend/test/budgetControlsReceipts.test.ts',
    'Тили-тили/app/src/components/FamilyContributions.tsx',
    'Тили-тили/app/src/lib/budgetControls.test.tsx',
  ])assert(paths.has(path))
  if(count>=122)for(const path of [
    'Тили-тили/backend/migrations/1765060000000_budget_deal_links.cjs',
    'Тили-тили/backend/test-support/c04-c05-budget-deal-link-migrations.json',
    'Тили-тили/backend/test-support/budget-deal-link-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/budget.ts',
    'Тили-тили/backend/src/routes/budget.ts',
    'Тили-тили/app/src/pages/Wedding.tsx',
  ])assert(paths.has(path))
  if(count>=123)for(const path of [
    'Тили-тили/backend/migrations/1765070000000_wedding_purchases.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-purchases-migrations.json',
    'Тили-тили/backend/test-support/wedding-purchases-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/purchases.ts',
    'Тили-тили/backend/src/wedding/purchase-budget.ts',
    'Тили-тили/backend/src/routes/weddingPurchases.ts',
    'Тили-тили/backend/test/budgetControlsReceipts.test.ts',
    'Тили-тили/app/src/pages/WeddingPurchases.tsx',
    'Тили-тили/app/src/lib/api/purchases.ts',
  ])assert(paths.has(path))
  if(count>=124)for(const path of [
    'Тили-тили/backend/migrations/1765080000000_wedding_rental_deposits.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-rental-deposits-migrations.json',
    'Тили-тили/backend/test-support/wedding-rental-deposits-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/rental-deposits.ts',
  ])assert(paths.has(path))
  if(count>=125)for(const path of [
    'Тили-тили/backend/migrations/1765090000000_wedding_item_sets.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-item-sets-migrations.json',
    'Тили-тили/backend/test-support/wedding-item-sets-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/item-sets.ts',
    'Тили-тили/backend/src/wedding/member-options.ts',
    'Тили-тили/backend/src/routes/weddingItemSets.ts',
    'Тили-тили/backend/test/budgetControlsReceipts.test.ts',
    'Тили-тили/app/src/pages/WeddingItemSets.tsx',
    'Тили-тили/app/src/lib/api/itemSets.ts',
  ])assert(paths.has(path))
  if(count>=126)for(const path of [
    'Тили-тили/backend/migrations/1765100000000_shuttle_trips.cjs',
    'Тили-тили/backend/test-support/c04-c05-shuttle-trips-migrations.json',
    'Тили-тили/backend/test-support/shuttle-trips-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/shuttle.ts',
    'Тили-тили/backend/src/routes/day.ts',
    'Тили-тили/backend/src/routes/guests.ts',
    'Тили-тили/backend/test/family020.test.ts',
    'Тили-тили/app/src/pages/Logistics.tsx',
    'Тили-тили/app/src/pages/Invite.tsx',
  ])assert(paths.has(path))
  if(count>=127)for(const path of [
    'Тили-тили/backend/migrations/1765110000000_shuttle_changes.cjs',
    'Тили-тили/backend/test-support/c04-c05-shuttle-changes-migrations.json',
    'Тили-тили/backend/test-support/shuttle-changes-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/shuttle-changes.ts',
    'Тили-тили/app/src/components/ShuttleRequests.tsx',
    'Тили-тили/app/src/lib/api/shuttleChanges.ts',
  ])assert(paths.has(path))
  if(count>=128)for(const path of [
    'Тили-тили/backend/migrations/1765120000000_arrival_boarding.cjs',
    'Тили-тили/backend/test-support/c04-c05-arrival-boarding-migrations.json',
    'Тили-тили/backend/test-support/arrival-boarding-migration-drill.mjs',
    'Тили-тили/backend/src/wedding/arrival.ts',
    'Тили-тили/backend/src/wedding/shuttle-notices.ts',
    'Тили-тили/app/src/components/ArrivalDetails.tsx',
    'Тили-тили/app/src/pages/WeddingEvents.tsx',
  ])assert(paths.has(path))
  if(count>=129)for(const path of [
    'Тили-тили/backend/migrations/1765130000000_person_lodging.cjs',
    'Тили-тили/backend/test-support/c04-c05-person-lodging-migrations.json',
    'Тили-тили/backend/test-support/person-lodging-migration-drill.mjs',
    'Тили-тили/backend/src/routes/lodging.ts',
    'Тили-тили/app/src/components/LodgingPanel.tsx',
    'Тили-тили/app/src/lib/api/lodging.ts',
  ])assert(paths.has(path))
  if(count>=130)for(const path of [
    'Тили-тили/backend/migrations/1765140000000_wedding_staff_delegations.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-staff-migrations.json',
    'Тили-тили/backend/test-support/wedding-staff-migration-drill.mjs',
    'Тили-тили/backend/src/routes/taskDelegations.ts',
    'Тили-тили/backend/test/taskDelegations.test.ts',
    'Тили-тили/app/src/pages/TaskDelegations.tsx',
  ])assert(paths.has(path))
  if(count>=131)for(const path of [
    'Тили-тили/backend/migrations/1765150000000_support_case_weddings.cjs',
    'Тили-тили/backend/test-support/c04-c05-support-wedding-migrations.json',
    'Тили-тили/backend/src/routes/support.ts',
    'Тили-тили/backend/src/routes/admin.ts',
    'Тили-тили/app/src/pages/SupportCases.tsx',
  ])assert(paths.has(path))
  if(count>=132)for(const path of [
    'Тили-тили/backend/migrations/1765160000000_contract_agreements.cjs',
    'Тили-тили/backend/test-support/c04-c05-contract-agreement-migrations.json',
    'Тили-тили/backend/src/routes/documents.ts',
    'Тили-тили/backend/test/mediaManagedApi.test.ts',
    'Тили-тили/app/src/components/ContractAttachments.tsx',
  ])assert(paths.has(path))
  if(count>=133)for(const path of [
    'Тили-тили/backend/migrations/1765170000000_vendor_free_date_confirmations.cjs',
    'Тили-тили/backend/test-support/c04-c05-vendor-free-date-migrations.json',
    'Тили-тили/backend/src/routes/vendor.ts',
    'Тили-тили/backend/test/prod14.test.ts',
    'Тили-тили/app/src/pages/VendorApp.tsx',
  ])assert(paths.has(path))
  if(count>=134)for(const path of [
    'Тили-тили/backend/migrations/1765180000000_vendor_external_calendar.cjs',
    'Тили-тили/backend/test-support/c04-c05-external-calendar-migrations.json',
    'Тили-тили/backend/src/catalog/calendar-import.ts',
    'Тили-тили/backend/src/catalog/external-calendar.ts',
    'Тили-тили/backend/test/calendarImport.test.ts',
  ])assert(paths.has(path))
  if(count>=135)for(const path of [
    'Тили-тили/backend/migrations/1765190000000_complete_wedding_date_task.cjs',
    'Тили-тили/backend/test-support/c04-c05-wedding-date-task-migrations.json',
    'Тили-тили/backend/src/routes/weddings.ts',
    'Тили-тили/backend/src/wedding/reschedule.ts',
    'Тили-тили/backend/test/weddingReschedulePreview.test.ts',
  ])assert(paths.has(path))
  if(count>=136)for(const path of [
    'Тили-тили/backend/migrations/1765600000000_service_plan_prices.cjs',
    'Тили-тили/backend/src/service-plans/pricedCatalog.ts',
  ])assert(paths.has(path))
  if(count>=137)for(const path of [
    'Тили-тили/backend/migrations/1765610000000_service_plan_manual_orders.cjs',
    'Тили-тили/backend/src/routes/servicePlanBilling.ts',
    'Тили-тили/backend/src/service-plans/manualOrders.ts',
    'Тили-тили/backend/test/servicePlanBilling.test.ts',
  ])assert(paths.has(path))
  if(count>=138)assert(paths.has('Тили-тили/backend/migrations/1765620000000_guest_accommodation_notes.cjs'))
  if(count>=139)assert(paths.has('Тили-тили/backend/migrations/1765630000000_vendor_calendar_feeds.cjs'))
  if(count>=140)assert(paths.has('Тили-тили/backend/migrations/1765640000000_wedding_microsites.cjs'))
  if(count>=141)assert(paths.has('Тили-тили/backend/migrations/1765650000000_vendor_artist_profile.cjs'))
  if(count>=142)assert(paths.has('Тили-тили/backend/migrations/1765660000000_received_wedding_gifts.cjs'))
  if(count>=143)assert(paths.has('Тили-тили/backend/migrations/1765670000000_budget_family_contribution_sides.cjs'))
  if(count>=144)assert(paths.has('Тили-тили/backend/migrations/1765680000000_telegram_guest_notices.cjs'))
  if(count>=145)assert(paths.has('Тили-тили/backend/migrations/1765690000000_account_recovery.cjs'))
  if(count>=146)assert(paths.has('Тили-тили/backend/migrations/1765720000000_account_recovery_request_queue.cjs'))
  if(count>=147)assert(paths.has('Тили-тили/backend/migrations/1765730000000_guest_arrivals.cjs'))
  if(count>=148)assert(paths.has('Тили-тили/backend/migrations/1765740000000_wedding_pre_party_plans.cjs'))
  if(count>=149)assert(paths.has('Тили-тили/backend/migrations/1765750000000_vendor_hall_plans.cjs'))
  if(count>=150)assert(paths.has('Тили-тили/backend/migrations/1765760000000_seating_hall_placement.cjs'))
  if(count>=151)assert(paths.has('Тили-тили/backend/migrations/1765770000000_wedding_rental_return_details.cjs'))
  if(count>=152)assert(paths.has('Тили-тили/backend/migrations/1765780000000_event_banquet_menus.cjs'))
  if(count>=153)assert(paths.has('Тили-тили/backend/migrations/1765790000000_venue_banquet_menu_agreements.cjs'))
  if(count>=154)assert(paths.has('Тили-тили/backend/migrations/1765800000000_vendor_profile_revision.cjs'))
  if(count>=155)assert(paths.has('Тили-тили/backend/migrations/1765810000000_event_coordination_scope.cjs'))
  if(count>=156)assert(paths.has('Тили-тили/backend/migrations/1765820000000_external_vendor_message_retries.cjs'))
  if(count>=157)assert(paths.has('Тили-тили/backend/migrations/1765830000000_complaint_reason_detail.cjs'))
  if(count>=158)assert(paths.has('Тили-тили/backend/migrations/1765840000000_vendor_verification_declarations.cjs'))
  if(count>=159)assert(paths.has('Тили-тили/backend/migrations/1765850000000_vendor_safe_deal.cjs'))
  if(count>=160)for(const path of ['Тили-тили/backend/migrations/1765860000000_vendor_verification_private_upload.cjs','Тили-тили/backend/test-support/vendor-verification-migration-drill.mjs'])assert(paths.has(path))
  if(count>=161)for(const path of ['Тили-тили/backend/migrations/1765870000000_album_photo_moderation_receipt.cjs','Тили-тили/backend/test-support/album-photo-moderation-migration-drill.mjs'])assert(paths.has(path))
  if(count>=162)for(const path of ['Тили-тили/backend/migrations/1765880000000_offer_resource_agreement.cjs','Тили-тили/backend/test-support/offer-resource-agreement-migration-drill.mjs'])assert(paths.has(path))
  if(count>=163)for(const path of ['Тили-тили/backend/migrations/1765890000000_resource_vendor_replacement.cjs','Тили-тили/backend/test-support/resource-vendor-replacement-migration-drill.mjs'])assert(paths.has(path))
  if(count>=164)for(const path of ['Тили-тили/backend/migrations/1765900000000_chat_message_revisions.cjs','Тили-тили/backend/test-support/chat-message-revisions-migration-drill.mjs'])assert(paths.has(path))
  if(count>=165)assert(paths.has('Тили-тили/backend/migrations/1765910000000_wedding_reschedule_date_preview.cjs'))
  if(count>=166)assert(paths.has('Тили-тили/backend/migrations/1765920000000_event_arrival_pending.cjs'))
  if(count>=167)assert(paths.has('Тили-тили/backend/migrations/1765930000000_vendor_package_comparison_rate.cjs'))
  const expected=reviewedMigrationPins(count)
  verifyMigrationDirectory(join(backend,'migrations'),expected)
  // Reject incomplete or mismatched schema receipts before hashing the whole checkout.
  for(const f of source.files)assert.equal(fileSHA(inside(repo,f.path)),f.sha256)
  verifyTestInverses()
  return expected.map(f=>f.name)
}
// Local83 requires one independently root-qualified preserving transition; no82/83 runtime union.
export function assertLocalUpgrade83(u,before,after,upgradeSource,portable82,currentSource,p,creation){
  assert.equal(p.mode,'local');assertCreation(creation,p)
  assert.equal(u.kind,'root_actual_preserving_C04_C05_local_82_to_83_v1');assert.equal(u.runtime,'ACTUAL_NATIVE');assert.equal(u.overall,'PASSED')
  assert.equal(u.targetURL,p.targetURL);assert.equal(u.targetName,p.targetName);assert.equal(u.databaseOID,p.fixedOID);assert.equal(u.creationSHA256,fileSHA(localBase+'/a12-c04-root-createdb.json'))
  assert.equal(u.migration.name,'1763825000000_offer_comparison_terms');assert.equal(u.migration.sha256,'F682B9156C28792A70F4539BBCF1799E39FED0BE71D7CFA741BAB53D2A9275BA')
  assert.equal(u.nativeMigration.exitCode,0);assert.equal(u.nativeMigration.signal,null);assert.equal(u.nativeMigration.timedOut,false);assert.equal(u.nativeMigration.spawnError,null);assert.equal(u.nativeMigration.checkOrder,true)
  assert.deepEqual(u.nativeMigration.argv,['node_modules/node-pg-migrate/bin/node-pg-migrate.js','-m','migrations','up'])
  assert(Number.isFinite(Date.parse(u.startedAt))&&Date.parse(u.finishedAt)>=Date.parse(u.startedAt))
  assert.equal(upgradeSource.kind,'c04_c05_current_source83_v1');for(const field of ['backend','repo','checkoutSHA','files'])assert.deepEqual(upgradeSource[field],currentSource[field])
  assert.equal(u.sourceSHA256,sha(JSON.stringify(upgradeSource,null,2)+'\n'))
  assert.equal(u.beforeSHA256,sha(JSON.stringify(before,null,2)+'\n'));assert.equal(u.afterSHA256,sha(JSON.stringify(after,null,2)+'\n'))
  assert.equal(u.portable82FinalProofSHA256,sha(JSON.stringify(portable82,null,2)+'\n'))
  assertIdentity(before.identity,p,creation);assertIdentity(after.identity,p,creation)
  for(const key of ['journalNames','triggers','schemaCatalog','counts','audits','otherSessions','locks'])assert.deepEqual(before[key],portable82[key])
  assert.equal(before.journalNames.length,82);assert.equal(before.journalNames.at(-1),'1763820000000_planb_system_template_keys')
  assertJournal(after.journalNames,currentSource.files.filter(f=>/^Тили-тили\/backend\/migrations\/[0-9]{13}_[^/]+\.cjs$/.test(f.path)).map(f=>f.path.split('/').at(-1).slice(0,-4)).sort())
  assert.deepEqual(after.journalNames.slice(0,-1),before.journalNames);assertFKs(before.triggers);assert.deepEqual(after.triggers,before.triggers)
  assert.equal(before.audits.length,6);assert.deepEqual(after.audits,before.audits);assert.deepEqual(after.counts,before.counts);assert(Object.values(before.counts).every(v=>v==='0'))
  for(const snapshot of [before,after]){assert.deepEqual(snapshot.otherSessions,[]);assert.deepEqual(snapshot.locks,[]);assert.deepEqual(snapshot.ownedCatalog,[])}
  const newColumns=[['offers','comparison_terms'],['deals','offer_comparison_terms_snapshot']]
  const addedColumns=after.schemaCatalog.columns.filter(c=>newColumns.some(([table,name])=>c.table_name===table&&c.column_name===name));assert.equal(addedColumns.length,2);assert(addedColumns.every(c=>c.udt_name==='jsonb'&&c.is_nullable==='YES'))
  assert.deepEqual(after.schemaCatalog.columns.filter(c=>!newColumns.some(([table,name])=>c.table_name===table&&c.column_name===name)),before.schemaCatalog.columns)
  const expectedChecks=[{"table":"deals","name":"deals_offer_comparison_terms_canonical","definitionSHA256":"E0C885165E8E315F1B7FAF686F8B7BC7308068B124BF9E22545F3A9F753415B9"},{"table":"offers","name":"offers_comparison_terms_canonical","definitionSHA256":"0D3F1D0D8B9792075D35D12E4DC4B62669565139A020B217BAB1061934E804CE"},{"table":"offers","name":"offers_decline_no_comparison_terms","definitionSHA256":"66816F719D0ECC9BDADA271ADE5D85F6DA0107CA4B8F4A0CB7B2C455AFC38614"}];const newChecks=expectedChecks.map(c=>c.name);const addedChecks=after.schemaCatalog.constraints.filter(c=>newChecks.includes(c.name));assert.deepEqual(addedChecks.map(c=>({table:c.table,name:c.name,definitionSHA256:sha(c.definition)})).sort((a,b)=>(a.table+'/'+a.name).localeCompare(b.table+'/'+b.name)),expectedChecks)
  assert.deepEqual(after.schemaCatalog.constraints.filter(c=>!newChecks.includes(c.name)),before.schemaCatalog.constraints);assert.deepEqual(after.schemaCatalog.indexes,before.schemaCatalog.indexes)
  assert.equal(before.publicTables.length,after.publicTables.length);assert.equal(new Set(before.publicTables.map(t=>t.table)).size,before.publicTables.length)
  assert(before.publicTables.some(t=>t.table==='audit_log'));assert(before.publicTables.some(t=>t.table==='pgmigrations'))
  for(const snapshot of [before,after]){const names=[...new Set(snapshot.schemaCatalog.columns.map(c=>c.table_name))].sort();assert.deepEqual(snapshot.publicTables.map(t=>t.table).sort(),names);for(const table of snapshot.publicTables){assert.deepEqual(table.columns,snapshot.schemaCatalog.columns.filter(c=>c.table_name===table.table).sort((a,b)=>a.ordinal_position-b.ordinal_position).map(c=>c.column_name));for(const row of table.rows)assert.deepEqual(Object.keys(row).sort(),[...table.columns].sort())}}
  for(const old of before.publicTables){const next=after.publicTables.find(t=>t.table===old.table);assert(next);assert.deepEqual(next.columns.filter(c=>!newColumns.some(([table,name])=>table===old.table&&name===c)),old.columns)
    const rows=next.rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!newColumns.some(([table,name])=>table===old.table&&name===key))))
    if(old.table==='pgmigrations'){const added=rows.filter(r=>r.name==='1763825000000_offer_comparison_terms');assert.equal(added.length,1);assert.deepEqual(rows.filter(r=>r.name!=='1763825000000_offer_comparison_terms'),old.rows)}else assert.deepEqual(rows,old.rows)
  }
  assert.equal(u.publicRowsPreserved,true);assert.equal(u.auditCountBefore,6);assert.equal(u.auditCountAfter,6)
  return after
}
export function loadLocalUpgrade83(env=process.env){
  const path=env.C04_C05_LOCAL83_UPGRADE,expected=env.C04_C05_LOCAL83_UPGRADE_SHA256;assert(path&&expected,'A NEW actual root preserving83 receipt is mandatory')
  assert.match(expected,/^[A-F0-9]{64}$/);assert.equal(dirname(realpathSync(path)),realpathSync(localBase));assert(/^a12-c04-schema83-preserving-root-[a-z0-9_-]+\.json$/.test(path.slice(path.lastIndexOf('/')+1).split('\\').at(-1)));assert(!lstatSync(path).isSymbolicLink());assert.equal(fileSHA(path),expected)
  const upgrade=readJSON(path),load=key=>{const ref=upgrade.files[key];assert(ref);const rel=relative(realpathSync(localBase),realpathSync(ref.path));assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel));assert(!lstatSync(ref.path).isSymbolicLink());assert.equal(fileSHA(ref.path),ref.sha256);return readJSON(ref.path)}
  for(const name of ['migrationStdout','migrationStderr']){const ref=upgrade.files[name];assert(ref);const rel=relative(realpathSync(localBase),realpathSync(ref.path));assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel));assert(!lstatSync(ref.path).isSymbolicLink());assert.equal(fileSHA(ref.path),ref.sha256)}
  return {upgrade,before:load('before'),after:load('after'),source:load('source')}
}

export function assertFKs(rows){assert.equal(rows.length,2);for(const r of rows){assert.equal(r.tgenabled,'O');assert.equal(r.tgisinternal,true);assert(r.definition.includes('RI_FKey_check_'))}}
const entryShape=entry=>({name:entry.name,kind:entry.isSymbolicLink()?'symlink':entry.isFile()?'file':entry.isDirectory()?'directory':'other'})
const sortedEntries=entries=>entries.map(entryShape).sort((a,b)=>a.name.localeCompare(b.name))
export function assertMigrationFiles(actual,expected){
  assertJournal(expected.map(f=>f.name),expected.map(f=>f.name))
  const entries=[...expected.map(f=>({name:f.name+'.cjs',kind:'file'})),{name:'data',kind:'directory'}].sort((a,b)=>a.name.localeCompare(b.name))
  assert.deepEqual(sortedEntries(actual),entries,'Only the exact selected83/85/86/87/88/89/90/91/92/93/94/95/96/97/98 reviewed migration files and the required data directory are admitted')
}
export function verifyMigrationDirectory(directory,expected){
  assert.deepEqual(expected,reviewedMigrationPins(expected.length),'Caller must supply the exact reviewed names and frozen hashes')
  const root=lstatSync(directory);assert(root.isDirectory()&&!root.isSymbolicLink(),'Migration root must be a real directory')
  assertMigrationFiles(readdirSync(directory,{withFileTypes:true}),expected)
  for(const f of expected)assert.equal(fileSHA(join(directory,f.name+'.cjs')),f.sha256)
  const data=join(directory,'data'),stat=lstatSync(data);assert(stat.isDirectory()&&!stat.isSymbolicLink(),'Migration data must be a real directory')
  assert.deepEqual(sortedEntries(readdirSync(data,{withFileTypes:true})),MIGRATION_DATA.map(f=>({name:f.name,kind:'file'})),'Only the two reviewed regular seed data files are admitted')
  for(const f of MIGRATION_DATA)assert.equal(fileSHA(join(data,f.name)),f.sha256)
  return expected.map(f=>f.name)
}
export function verifyTestInverses(){
  const ledger=readJSON(join(backend,'test-support/c04-c05-test-inverse.json')).ledger
  assert.equal(ledger.length,4)
  const expected=['E7D300AEE242A3249382A09AC602667B4B828E6F11A0F369256CF22605436629','53B81479D2FBBE6EC6507A561B336F5E0EAB02DE515375FDE16DEA9C7538DF96','A6E04C24385EB3956B2688749057C67C11B3EEB109E4CEAE715A4574CADDBB0B','A7ED2624198A76367260F7325962835AE827E49BF219ABB5B680F998117305D1']
  const targets=['backend/test-isolated/c04FanoutAdmission.test.ts','backend/test-isolated/c05WorkerFinalBatch.test.ts','backend/vitest.c04-isolated.config.ts','backend/vitest.c05-worker-isolated.config.ts']
  for(let i=0;i<ledger.length;i++){
    const row=ledger[i];assert.equal(row.target,targets[i]);assert.equal(row.originalSHA256,expected[i]);let bytes=readFileSync(join(backend,row.target.slice('backend/'.length)),'utf8');assert.equal(sha(bytes),row.candidateSHA256)
    for(const r of [...row.replacements].reverse()){assert(r.new);assert.equal(bytes.split(r.new).length,2);bytes=bytes.replace(r.new,r.old)}assert.equal(sha(bytes),expected[i])
  }
}
export function assertControl(control,admission){
  assert.equal(control.kind,'root_actual_C04_conditional_receipt_barrier_control');assert.equal(control.runtime,'ACTUAL_NATIVE');assert.equal(control.overall,'PASSED');assert.equal(control.status,'PASSED');assert.equal(control.targetOID,admission.creation.databaseOID);assert.equal(control.namespace,NAMESPACE)
  assert.equal(control.targetURLSHA256,sha(admission.profile.targetURL))
  assert.equal(control.gates.length,8);assert.deepEqual(control.cleanupErrors,[]);assert.equal(control.primaryError,null);assert.deepEqual(control.ownedConnectedClients,[]);assert.equal(control.unrelatedReceiptPassedWhileHeld,true);assert.equal(control.automaticNamespaceAdmission,false)
  assertIdentity(control.identity,admission.profile,admission.creation)
  const w=control.directWait;assert(Number.isInteger(w.applicationPID)&&Number.isInteger(w.controllerPID)&&w.applicationPID!==w.controllerPID);assert.deepEqual(w.blockers,[w.controllerPID]);assert.equal(w.state,'active');assert.equal(w.waitEventType,'Lock')
  assert(w.locks.some(l=>l.pid===w.applicationPID&&!l.granted&&l.database===control.targetOID&&l.classid===String(NAMESPACE)&&l.objid==='1'&&l.objsubid===2));assert(w.locks.some(l=>l.pid===w.controllerPID&&l.granted&&l.database===control.targetOID&&l.classid===String(NAMESPACE)&&l.objid==='1'&&l.objsubid===2))
  assert.deepEqual(control.before.counts,control.after.counts);assert.deepEqual(control.before.nativeTriggers,control.after.nativeTriggers);assert.deepEqual(control.after.barrierLocks,[]);assert.deepEqual(control.after.otherSessions,[]);assert.deepEqual(control.after.ownedCatalogRemaining,[])
  assert.deepEqual(control.retainedAuditsBefore,control.retainedAuditsAfter);assert.equal(control.sourceSHA256,admission.sourceSHA256)
  assert.match(control.runId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  const names=['owned-identities','preflight','committed-owned-catalog','actual-matching-wait','actual-unrelated-control','actual-matching-completion','postflight'];assert.equal(control.ledger.length,names.length)
  const raw={};for(let i=0;i<names.length;i++){const entry=control.ledger[i];assert.equal(entry.path,'barrier/'+control.runId+'/'+names[i]+'.json');const file=inside(admission.directory,entry.path);assert.equal(fileSHA(file),entry.sha256);raw[names[i]]=readJSON(file)}
  assert.deepEqual(raw.preflight,control.before);assert.deepEqual(raw.postflight,control.after);assert.deepEqual(raw['actual-matching-wait'],control.directWait)
  assert(Array.isArray(control.peerObservations),'Current control must retain typed peer observations')
  assert.deepEqual(control.peerObservations.map(o=>o.phase),['preflight','before-setup','after-owned-connects','before-own-cleanup','postflight'])
  let previousPeerEnd=-Infinity
  for(const observation of control.peerObservations){
    assert.equal(observation.kind,'c04_c05_peer_observation_v1');assert.equal(observation.locus,'barrier-sessions');assert.equal(observation.atomicSnapshot,false)
    assert.deepEqual(observation.identity,{name:admission.profile.targetName,oid:admission.creation.databaseOID})
    for(const query of [observation.refusalQuery,observation.maintenanceQuery]){
      assert(query);assert.equal(query.error,null);assert(Array.isArray(query.rows))
      const start=Date.parse(query.startedAt),end=Date.parse(query.endedAt);assert(Number.isFinite(start)&&Number.isFinite(end)&&end>=start&&start>=previousPeerEnd);previousPeerEnd=end
    }
    assert.deepEqual(observation.refusalQuery.rows,[])
    for(const row of observation.maintenanceQuery.rows){
      assert.deepEqual(Object.keys(row).sort(),['application_name','backend_start','backend_type','datname','pid','state'])
      assert(Number.isInteger(row.pid)&&row.pid>0);assert.equal(row.backend_type,'autovacuum worker');assert.equal(row.datname,admission.profile.targetName)
      for(const key of ['application_name','state','backend_start'])assert(row[key]===null||typeof row[key]==='string')
    }
  }
  assert.deepEqual(control.before.peerObservations,control.peerObservations.slice(0,1))
  assert.deepEqual(control.after.peerObservations,control.peerObservations)
  assertJournal(raw.preflight.journal,admission.schema.journalNames)
  assertFKs(raw.preflight.nativeTriggers);assertFKs(raw.postflight.nativeTriggers)
  assert.deepEqual(raw.preflight.nativeTriggers,admission.schema.triggers);assert.deepEqual(raw.postflight.nativeTriggers,admission.schema.triggers)
  const own=raw['owned-identities'];assert.equal(own.runId,control.runId);assert.equal(own.targetOID,admission.creation.databaseOID);assert.equal(own.namespace,NAMESPACE);assert.match(own.schema,/^c04b_[0-9a-f]{32}$/);assert.match(own.trigger,/^c04bt_[0-9a-f]{32}$/)
  assert.equal(own.targetURLSHA256,sha(admission.profile.targetURL))
  const unrelated=raw['actual-unrelated-control'];assert.equal(unrelated.matchingStillUnsettled,true);assert.equal(unrelated.controllerStillHeld,true);assert.deepEqual(unrelated.rows,[{key:own.otherKey,status:200,body:{barrierControlRun:control.runId,kind:'unrelated'}}])
  assert.deepEqual(raw['actual-matching-completion'].rows,[{key:own.matchingKey,status:200,body:{barrierControlRun:control.runId,kind:'matching'}}])
  const catalog=raw['committed-owned-catalog'].catalog;assert.deepEqual(catalog.map(r=>r.kind),['schema','function','trigger']);for(const r of catalog){oid(r.oid);oid(r.owner)}assert.equal(catalog[2].tgenabled,'O');assert.equal(catalog[2].tgisinternal,false);assert(catalog[2].definition.includes(own.matchingKey));assert(catalog[1].definition.includes('pg_advisory_xact_lock('+NAMESPACE+',1)'))
}
export function readAdmission(stage,env=process.env){
  assert(['barrier','tests'].includes(stage));const profile=selectProfile(env),file=env.C04_C05_ADMISSION
  assert(file,'Parent-generated admission bundle required');const phase=stage==='barrier'?'barrier':env.C04_C05_ADMISSION_PHASE;assert(['barrier','c04','worker'].includes(phase));const directory=realpathSync(dirname(resolve(file)));assert.equal(resolve(file),join(directory,phase+'-admission.json'))
  if(profile.mode==='github-ci')assert.equal(directory,realpathSync(join(backend,'.ci/c04-c05-native',profile.context.runID+'-'+profile.context.attempt)))
  else{assert.equal(realpathSync(backend),realpathSync('C:/Тили-тили/tili-orchestrate-publish-20261003/Тили-тили/backend'));assert.equal(dirname(directory),realpathSync(localBase));assert.match(directory.slice(dirname(directory).length+1),/^c04-c05-ported-local-[0-9a-f-]{36}$/)}
  const bundle=readJSON(file);assert.equal(bundle.kind,`c04_c05_native_admission${profileMigrationCount(profile)}_v1`);assert.equal(bundle.stage,stage);assert.equal(bundle.phase,phase);assert.equal(bundle.profile,profile.mode)
  const load=name=>{const f=bundle.files[name];assert(f);assert.equal(fileSHA(inside(directory,f.path)),f.sha256);return readJSON(inside(directory,f.path))}
  const creation=load('creation'),schema=load('schema'),source=load('source'),sourceSHA256=bundle.files.source.sha256
  assert.equal(schema.kind,`c04_c05_actual_schema${profileMigrationCount(profile)}_v1`);assert.equal(source.kind,`c04_c05_current_source${profileMigrationCount(profile)}_v1`)
  assertCreation(creation,profile);const names=verifySource(source);assert.equal(schema.sourceSHA256,sourceSHA256);assert.equal(schema.creationSHA256,bundle.files.creation.sha256);assertJournal(schema.journalNames,names);assert.equal(schema.migrationCount,profileMigrationCount(profile));assertFKs(schema.triggers)
  assert.equal(schema.identity.oid,creation.databaseOID);assert.equal(schema.identity.name,profile.targetName);assert.equal(schema.identity.username,profile.username);assert.equal(schema.identity.port,profile.port)
  if(profile.mode==='github-ci'){assert.equal(creation.source.inputsSHA256,sourceSHA256);assert.equal(schema.identity.address,creation.actualAdmin.address);assert.equal(schema.identity.ownerRoleOID,creation.targetOwnerRoleOID);assert.equal(source.checkoutSHA,profile.context.checkoutSHA)}
  if(profile.mode==='local'){const upgrade=load('upgrade'),before=load('upgradeBefore'),after=load('upgradeAfter'),upgradeSource=load('upgradeSource'),portable=load('portable82');assertLocalUpgrade83(upgrade,before,after,upgradeSource,portable,source,profile,creation);assert.deepEqual(schema.catalog,after.schemaCatalog);assert.deepEqual(schema.triggers,after.triggers);for(const audit of after.audits)assert.deepEqual(schema.retainedAudits.find(r=>r.id===audit.id),audit)}
  const admission={profile,creation,schema,source,sourceSHA256,directory,files:bundle.files,targetName:profile.targetName,targetURL:profile.targetURL,oid:creation.databaseOID,stage}
  if(stage==='tests'){const control=load('control');assertControl(control,admission);admission.control=control;assertTestURLs(env,profile);assert.equal(env.C04_BATCH_BARRIER_NAMESPACE_ADMITTED,String(NAMESPACE))}
  return admission
}
export const IDENTITY=`select current_database() as name,current_user as username,inet_server_port() as port,host(inet_server_addr()) as address,pg_backend_pid() as pid,
  (select oid::text from pg_database where datname=current_database()) as oid,(select datdba::text from pg_database where datname=current_database()) as "ownerRoleOID"`
export const TRIGGERS=`select t.oid::text,t.tgname,t.tgenabled,t.tgisinternal,pg_get_triggerdef(t.oid) as definition from pg_trigger t where t.tgrelid='public.idempotency_keys'::regclass order by t.tgname`
export const AUDITS='select id::text,actor_id,action,entity,entity_id,at from audit_log order by id'
export const SCHEMA_CATALOG=`select
  (select coalesce(jsonb_agg(to_jsonb(c) order by c.table_name,c.ordinal_position),'[]'::jsonb) from information_schema.columns c where c.table_schema='public') as columns,
  (select coalesce(jsonb_agg(jsonb_build_object('oid',c.oid::text,'name',c.conname,'table',c.conrelid::regclass::text,'definition',pg_get_constraintdef(c.oid)) order by c.oid),'[]'::jsonb) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public') as constraints,
  (select coalesce(jsonb_agg(jsonb_build_object('oid',i.indexrelid::text,'definition',pg_get_indexdef(i.indexrelid)) order by i.indexrelid),'[]'::jsonb) from pg_index i join pg_class c on c.oid=i.indrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public') as indexes`
export async function inspectNative(client,admission,allowedTags=[]){
  const identity=(await client.query(IDENTITY)).rows[0];assertIdentity(identity,admission.profile,admission.creation)
  const peerObservation={kind:'c04_c05_peer_observation_v1',locus:'inspectNative',phase:'native-inspection',identity:{name:identity.name,oid:identity.oid},atomicSnapshot:false,
    refusalQuery:{startedAt:new Date().toISOString(),endedAt:null,rows:null,error:null},maintenanceQuery:{startedAt:null,endedAt:null,rows:null,error:null}}
  let peerQuery=peerObservation.refusalQuery
  try{
    peerQuery.rows=(await client.query('select pid,application_name,state,backend_type,backend_start::text as backend_start,datname from pg_catalog.pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and not coalesce(application_name=any($1::text[]),false) and backend_type is distinct from \'autovacuum worker\' order by pid',[allowedTags])).rows
    peerQuery.endedAt=new Date().toISOString();peerQuery=peerObservation.maintenanceQuery;peerQuery.startedAt=new Date().toISOString()
    peerQuery.rows=(await client.query('select pid,application_name,state,backend_type,backend_start::text as backend_start,datname from pg_catalog.pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type=\'autovacuum worker\' order by pid')).rows
  }catch(error){peerQuery.error={name:error.name,code:error.code??null};throw error}
  finally{peerQuery.endedAt=new Date().toISOString();process.stdout.write('C04_C05_PEER_OBSERVATION '+JSON.stringify(peerObservation)+'\n')}
  const otherSessions=peerObservation.refusalQuery.rows;assert.deepEqual(otherSessions,[],'Unexpected native peer sessions: '+JSON.stringify(peerObservation))
  const journalNames=(await client.query('select name from pgmigrations order by name')).rows.map(r=>r.name);assertJournal(journalNames,verifySource(admission.source))
  const triggers=(await client.query(TRIGGERS)).rows;assertFKs(triggers);assert.deepEqual(triggers,admission.schema.triggers)
  const schemaCatalog=(await client.query(SCHEMA_CATALOG)).rows[0];assert.deepEqual(schemaCatalog,admission.schema.catalog)
  assert.deepEqual((await client.query("select oid from pg_namespace where left(nspname,5)='c04b_' order by nspname")).rows,[])
  assert.deepEqual((await client.query("select oid from pg_trigger where left(tgname,6)='c04bt_' order by tgname")).rows,[])
  const locks=(await client.query('select pid,classid::text,objid::text,granted from pg_locks where locktype=\'advisory\' and database=$1::oid and classid=any($2::oid[]) order by pid,classid,objid',[admission.oid,[String(NAMESPACE),String(QUOTA)]])).rows;assert.deepEqual(locks,[])
  const counts=(await client.query(`select (select count(*)::text from users) as users,(select count(*)::text from weddings) as weddings,(select count(*)::text from vendors) as vendors,
    (select count(*)::text from sessions) as sessions,(select count(*)::text from consents) as consents,(select count(*)::text from notification_prefs) as prefs,
    (select count(*)::text from idempotency_keys) as keys,(select count(*)::text from notifications) as notices,(select count(*)::text from push_subscriptions) as subscriptions,
    (select count(*)::text from notification_push_deliveries) as deliveries${profileMigrationCount(admission.profile)>=99?',(select count(*)::text from media_uploads) as media_uploads,(select count(*)::text from media_objects) as media_objects':''}`)).rows[0];assert(Object.values(counts).every(v=>v==='0'))
  const audits=(await client.query(AUDITS)).rows.map(r=>({...r,at:r.at.toISOString()}))
  return {identity,journalNames,triggers,schemaCatalog,counts,audits,otherSessions,peerObservation,locks,ownedCatalog:[]}
}
export async function assertNativeAdmission(client,a,allowedTags=[]){const current=await inspectNative(client,a,allowedTags);assert.deepEqual(current.audits,a.schema.retainedAudits);return current}
