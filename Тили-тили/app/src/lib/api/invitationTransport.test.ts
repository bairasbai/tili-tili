import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginLocalSessionAction, saveTokens } from './client'
import { getInvitationDesign, publishInvitationDesign, saveInvitationDesign } from './invitationDesign'
const token=(sub:string,sid:string)=>`e30.${btoa(JSON.stringify({sub,sid,exp:2100000000}))}.synthetic-invitation`
const document={schemaVersion:1,content:[{type:'Text',props:{id:'a',heading:'Synthetic',body:'Body'}}]}
beforeEach(()=>{localStorage.clear();saveTokens({accessToken:token('A','S'),refreshToken:'synthetic-A'})})
afterEach(()=>{vi.unstubAllGlobals();saveTokens(null)})

it('saves and reads a draft with one cleared photo and an unchanged second block', async () => {
  const photo = { type: 'Photo', props: { id: 'b', image: 'data:image/png;base64,AA==', caption: 'Photo B' } }
  const cleared = { schemaVersion: 1, content: [{ type: 'Photo', props: { id: 'a', image: '', caption: 'Photo A' } }, photo] }
  const fetch = vi.fn(async (_input: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      expect(new Headers(options.headers).get('if-match')).toBe('"invitation-1"')
      expect(JSON.parse(String(options.body))).toEqual(cleared)
    }
    return new Response(JSON.stringify({ draft: cleared, published: document, version: '2', publishedAt: null }), {
      headers: { 'content-type': 'application/json', etag: '"invitation-2"' },
    })
  })
  vi.stubGlobal('fetch', fetch)
  const action = beginLocalSessionAction()
  try {
    const saved = await saveInvitationDesign('w1', cleared, '"invitation-1"', action.assertCurrent)
    const reopened = await getInvitationDesign('w1')
    expect(saved.data.draft).toEqual(cleared)
    expect(reopened.data.draft).toEqual(cleared)
    expect(reopened.data.published).toEqual(document)
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    action.close()
  }
})

for(const mode of ['account','session','away-back'] as const)it.each(['save','publish'] as const)(`${mode}: old %s never refreshes or retries under another action owner`,async operation=>{
  let finish!:(response:Response)=>void
  const fetch=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve}));vi.stubGlobal('fetch',fetch)
  const action=beginLocalSessionAction()
  try{
    const pending=operation==='save'?saveInvitationDesign('w1',document,'"invitation-1"',action.assertCurrent):publishInvitationDesign('w1','"invitation-1"',action.assertCurrent)
    expect(fetch).toHaveBeenCalledTimes(1)
    saveTokens({accessToken:token(mode==='session'?'A':'B',mode==='session'?'T':'S'),refreshToken:'synthetic-B'})
    if(mode==='away-back')saveTokens({accessToken:token('A','S'),refreshToken:'synthetic-A'})
    finish(new Response(JSON.stringify({error:{code:'token_expired',message:'Synthetic original token expired'}}),{status:401,headers:{'content-type':'application/json'}}))
    await expect(pending).rejects.toThrow('Аккаунт или сессия изменились');expect(fetch).toHaveBeenCalledTimes(1)
  }finally{action.close()}
})
