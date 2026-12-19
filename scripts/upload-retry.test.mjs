import {stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
const src=readFileSync('app/event/[id]/page.tsx','utf8')
const handler=stripTypeScriptTypes(src.slice(src.indexOf('  const handleUpload ='),src.indexOf('  const eventCoverStyle')))
for (const stage of ['storage','record','guestbook','heic','double-click']) test(stage,async()=>{
 const acceptedFiles=[{name:'a'},{name:'b'}]
 const stored=[], recorded=[], messages=[], redirects=[]
 let failed=false
 function interrupt(at){if(stage===at&&!failed){failed=true;throw Error('offline')}}
 const noop=()=>{}
 const ctx={acceptedFiles,uploadBusy:{current:false},uploadProgress:{current:new WeakMap()},
 uploading:false,eventMissing:false,guidanceAccepted:true,resolvedEventId:'demo',
 guestbookEnabled:true,guestName:'guest',guestMessage:'test',limitGuestMessage:x=>x,
 selectedGuestbookPhotoIndex:1,setUploading:noop,setMessage:noop,t:{upload:{}},locale:'tr',
 process:{env:{NEXT_PUBLIC_SUPABASE_URL:'test'}},BUCKET_NAME:'test',
 supabase:{from:()=>({select:()=>({eq:()=>({count:recorded.length})})}),
 storage:{from:()=>({upload:async path=>{if(path==='b')interrupt('storage');stored.push(path);return {}}})}},
 getMediaKind:()=>'photo',getPreparedPhotoForUpload:async f=>{if(f.name==='b')interrupt('heic');return f},
 isHeicPhoto:()=>true,buildStoragePath:f=>({fileName:f.name,storagePath:f.name}),
 getPublicFileUrl:noop,currentEvent:{name:'demo'},buildUploadShareCode:()=>1,
 createUploadRecord:async p=>{if(p.fileName==='b')interrupt('record');recorded.push(p.fileName);return {id:p.fileName}},
 createUploadLinkedGuestbookEntry:async p=>{interrupt('guestbook');messages.push(p.relatedUploadId)},
 resetGuestbookFields:noop,resetSelection:noop,window:{location:{assign:url=>redirects.push(url)}},galleryUrl:'gallery',console:{error:noop}}
 const run=Function(...Object.keys(ctx),handler+';return handleUpload')(...Object.values(ctx))
 if(stage==='double-click')await Promise.all([run(),run()])
 else {await run();assert.equal(failed,true);assert.deepEqual(messages,[]);await run()}
 assert.deepEqual(stored,['a','b']);assert.deepEqual(recorded,['a','b']);assert.deepEqual(messages,['b']);assert.deepEqual(redirects,['gallery'])
})

test('13 photos: retry transient storage errors once and never retry policy rejection', async () => {
  const files = Array.from({length:13}, (_,i)=>({name:String(i)+'.jpg',type:'image/jpeg'}))
  for (const mode of ['network','503','policy','persistent']) {
    const attempts=[], messages=[], records=[]
    const noop=()=>{}
    const ctx={
      acceptedFiles:files, uploadBusy:{current:false}, uploadProgress:{current:new WeakMap()},
      uploading:false,eventMissing:false,guidanceAccepted:true,resolvedEventId:'demo',
      guestbookEnabled:false,selectedGuestbookPhotoIndex:-1,setUploading:noop,setMessage:m=>messages.push(m),
      t:{upload:{uploadFailedFallback:'Failed'}},locale:'tr',
      process:{env:{NEXT_PUBLIC_SUPABASE_URL:'test'}},BUCKET_NAME:'test',
      supabase:{storage:{from:()=>({upload:async (path,file,options)=>{
        assert.equal(options.upsert,false)
        attempts.push(path)
        if(mode==='policy')return {error:{statusCode:'403', message:'row-level security private-detail'}}
        if(mode==='persistent'||(mode==='network'&&attempts.length===1))throw new TypeError('Failed to fetch')
        if(mode==='503'&&attempts.length===1)return {error:{statusCode:'503'}}
        return {}
      }})}},
      getMediaKind:()=>'photo',getPreparedPhotoForUpload:async f=>f,
      isHeicPhoto:()=>false,buildStoragePath:f=>({fileName:f.name,storagePath:f.name}),
      getPublicFileUrl:noop,createUploadRecord:async p=>{records.push(p.shareCode);return {id:p.fileName}},
      resetGuestbookFields:noop,resetSelection:noop,window:{location:{assign:noop}},galleryUrl:'gallery',console:{error:noop},
    }
    const run=Function(...Object.keys(ctx),handler+';return handleUpload')(...Object.values(ctx))
    await run()
    if(mode==='policy'||mode==='persistent'){
      assert.equal(attempts.length,mode==='policy'?1:2)
      assert.equal(records.length,0)
      assert.ok(messages.at(-1).includes(mode==='policy'?'(1/13) [POLICY]':'(1/13) [NETWORK]'))
      assert.ok(!messages.at(-1).includes('private-detail'))
    } else {
      assert.equal(attempts.length,14)
      assert.equal(attempts[0],attempts[1])
      assert.equal(new Set(records).size,13)
      assert.ok(records.every(s=>/^p-[a-f0-9]{32}$/.test(s)))
    }
  }
})
