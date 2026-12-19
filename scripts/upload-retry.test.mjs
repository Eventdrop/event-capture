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

test('19 photos: continue after item 2, retry safely, stop on policy rejection', async () => {
  const files = Array.from({length:19}, (_,i)=>({name:String(i)+'.jpg',type:'image/jpeg'}))
  for (const mode of ['network','503','policy','persistent','read','last-round']) {
    const attempts=[], messages=[], records=[], delays=[], linked=[]
    let recovered=false
    const noop=()=>{}
    const ctx={
      acceptedFiles:files, uploadBusy:{current:false}, uploadProgress:{current:new WeakMap()},
      uploading:false,eventMissing:false,guidanceAccepted:true,resolvedEventId:'demo',
      guestbookEnabled:true,selectedGuestbookPhotoIndex:1,guestName:'guest',guestMessage:'test',limitGuestMessage:s=>s,
      setTimeout:(fn,ms)=>{delays.push(ms);fn()},createUploadLinkedGuestbookEntry:async p=>linked.push(p.relatedUploadId),setUploading:noop,setMessage:m=>messages.push(m),
      t:{upload:{uploadFailedFallback:'Failed'}},locale:'tr',
      process:{env:{NEXT_PUBLIC_SUPABASE_URL:'test'}},BUCKET_NAME:'test',
      supabase:{storage:{from:()=>({upload:async (path,file,options)=>{
        assert.equal(options.upsert,false)
        attempts.push(path)
        if(mode==='policy')return {error:{statusCode:'403', message:'row-level security private-detail'}}
        const n=attempts.filter(x=>x==='1.jpg').length
        if(path==='1.jpg'&&!recovered&&(mode==='persistent'||(mode==='network'&&n===1)||(mode==='last-round'&&n<4)))throw new TypeError('Failed to fetch')
        if(mode==='503'&&path==='1.jpg'&&n===1)return {error:{statusCode:'503'}}
        return {}
      }})}},
      getMediaKind:()=>'photo',getPreparedPhotoForUpload:async f=>f,
      isHeicPhoto:()=>false,buildStoragePath:f=>({fileName:f.name,storagePath:f.name}),
      getPublicFileUrl:noop,createUploadRecord:async p=>{records.push(p.shareCode);return {id:p.fileName}},
      resetGuestbookFields:noop,resetSelection:noop,window:{location:{assign:noop}},galleryUrl:'gallery',console:{error:noop},
    }
    if(mode==='read')files[1].arrayBuffer=async()=>{if(!recovered)throw new Error('unreadable');return new ArrayBuffer(16)}
    else delete files[1].arrayBuffer
    const run=Function(...Object.keys(ctx),handler+';return handleUpload')(...Object.values(ctx))
    await run()
    if(mode==='policy'){
      assert.equal(attempts.length,1)
      assert.equal(records.length,0)
      assert.ok(messages.at(-1).includes('#1 [POLICY]'))
      assert.ok(!messages.at(-1).includes('private-detail'))
      continue
    }
    if(mode==='persistent'||mode==='read'){
      assert.equal(records.length,18)
      assert.deepEqual(linked,[])
      assert.ok(messages.at(-1).includes('Kaydedilen: 18/19 · Başarısız: 1'))
      assert.ok(messages.at(-1).includes(mode==='read'?'#2 [PREPARE]':'#2 [NETWORK]'))
      recovered=true
      await run()
    }
    assert.deepEqual(delays,mode==='read'?[]:mode==='persistent'||mode==='last-round'?[1000,3000,7000]:[1000])
    assert.equal(new Set(records).size,19)
    assert.equal(records.length,19)
    assert.deepEqual(linked,['1.jpg'])
    assert.ok(records.every(s=>/^p-[a-f0-9]{32}$/.test(s)))
    assert.equal(attempts.at(-1),'1.jpg')
    assert.ok(messages.at(-1).startsWith('100%'))
  }
})
