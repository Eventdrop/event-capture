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
