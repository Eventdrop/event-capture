// Run from the repository root with Node 22+ after npm ci. No network or .env.
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const stagger = process.argv.includes('--stagger')
const sizes = process.argv.slice(2).filter(s => !['--strict-codes', '--stagger'].includes(s)).map(Number)
if (!sizes.length) sizes.push(20, 50, 100, 200, 500)
assert(sizes.length <= 10 && sizes.every(x => Number.isInteger(x) && x >= 5 && x <= 500))
const session = new AsyncLocalStorage()
const event = { id: crypto.randomUUID(), video_messages_enabled: true }
const env = { ADMIN_SESSION_SECRET: crypto.randomUUID(), NEXT_PUBLIC_SUPABASE_URL: 'https://local.invalid' }
const modules = {
  'node:crypto': crypto, 'next/server': { NextResponse: Response },
  'next/headers': { cookies: async () => ({ get: () => ({ value: session.getStore() }) }) },
  '@/lib/supabase-admin': { createAdminSupabaseClient: () => db },
}
function compile(path, wrap = x => x) {
  const src = wrap(readFileSync(path, 'utf8'))
  const js = ts.transpileModule(src, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText
  const exports = {}
  runInNewContext(js, {
    exports, URL, Request, Response, Buffer, console, crypto: crypto.webcrypto, process: { env },
    require(name) { assert(Object.hasOwn(modules, name), name); return modules[name] },
  })
  return exports
}
for (const name of ['video','video-access','video-cleanup','eventdrop']) {
  modules['@/lib/' + name] = compile('lib/' + name + '.ts')
}
const { createVideoAccessGrant } = modules['@/lib/video-access']
const [init, finish, list] = ['initiate','finalize','list'].map(name =>
  compile('app/api/videos/' + name + '/route.ts'))
const { photo } = compile('app/event/[id]/page.tsx', source => {
  const start = source.indexOf('  const createUploadRecord =')
  const end = source.indexOf('  const eventCoverStyle', start)
  assert(start >= 0 && end > start)
  return `export async function photo(context) {
    const {supabase, acceptedFiles, currentEvent, resolvedEventId, getMediaKind,
      buildStoragePath, getPublicFileUrl, buildUploadShareCode, window} = context
    const uploadBusy={current:false}, uploadProgress={current:new WeakMap()}
    const guidanceAccepted=true, guestbookEnabled=false, selectedGuestbookPhotoIndex=-1
    const eventMissing=false, uploading=false, BUCKET_NAME='event-uploads', locale='en', galleryUrl='/'
    const t={upload:{}}, setUploading=()=>{}, setMessage=()=>{}, resetGuestbookFields=()=>{}
    const resetSelection=()=>{}, getPreparedPhotoForUpload=async f=>f, isHeicPhoto=()=>false
    ${source.slice(start,end)}
    await handleUpload()
  }`
})

// Minimal storage/database doubles. Only fresh rows are generated.
const rows = { events:[event], uploads:[], event_videos:[] }
const objects = new Map()
const wait = () => delay(2)
function from(name) {
  assert(Object.hasOwn(rows, name))
  let filters=[], patch, single=false, start=0, stop=Infinity, inserted, order=[]
  return {
    select(){return this},
    eq(k,v){filters.push(r=>r[k]===v);return this},
    lt(k,v){filters.push(r=>r[k]<v);return this},
    maybeSingle(){single=true;return this},
    single(){single=true;return this},
    limit(n){stop=n;return this},
    order(k,opts){order.push([k,opts?.ascending===false?-1:1]);return this},
    range(a,b){start=a;stop=b+1;return this},
    update(values){patch=values;return this},
    insert(value){inserted=Array.isArray(value)?value:[value];return this},
    async then(ok,fail){
      try {
        await wait()
        let data=rows[name].filter(r=>filters.every(f=>f(r)))
        if(inserted){
          data=inserted.map(r=>({id:crypto.randomUUID(),created_at:new Date().toISOString(),...r}))
          rows[name].push(...data)
        }
        if(patch) data.forEach(r=>Object.assign(r,patch))
        for(const [key,dir] of order.reverse()) data.sort((a,b)=>dir*String(a[key]).localeCompare(String(b[key])))
        data=data.slice(start,stop)
        ok({data:single?data[0]??null:data,count:data.length,error:null})
      }catch(e){fail(e)}
    },
  }
}
function bucket(bucketId){
  return {
    async upload(name,file){
      await wait()
      assert(!objects.has(name))
      objects.set(name,{bucketId,name,size:file.size,contentType:file.type})
      return {error:null}
    },
    async createSignedUploadUrl(path){return {data:{token:'local',path,signedUrl:'memory:'+path}}},
    async info(path){return {data:objects.get(path)}},
    async createSignedUrl(path){return {data:{signedUrl:objects.has(path)?'memory:'+path:null}}},
  }
}
const db={from,storage:{from:bucket}}
const root='https://local.invalid/api/videos/'
async function post(route,body){
  const res=await route.POST(new Request(root,{method:'POST',body:JSON.stringify(body)}))
  assert(res.ok,'HTTP '+res.status)
  return res.json()
}
async function gallery(offset=0){
  const response=await list.GET(new Request(root+'list?identifier='+event.id+'&offset='+offset))
  assert.equal(response.status,200)
  const page=await response.json()
  assert(page.videos.every(v=>v.playbackUrl))
  return page
}
async function guest(i){
  if(i%5<3){
    let complete=false
    await photo({...modules['@/lib/eventdrop'],supabase:db, currentEvent:{name:'Benchmark'},
      acceptedFiles:[{name:'fixture.jpg',type:'image/jpeg',size:256000}],
      resolvedEventId:event.id,window:{location:{assign(){complete=true}}}})
    assert(complete,'Photo did not finish')
  }else if(i%5===3){
    const job=await post(init,{identifier:event.id,type:'video_message',extension:'mp4'})
    assert.equal(job.signedUrl,'memory:'+job.path)
    await bucket(job.bucket).upload(job.path,{size:6080000,type:'video/mp4'})
    assert.equal((await post(finish,{videoId:job.videoId})).status,'ready')
  }
  await gallery()
}
for(const guests of sizes){
  rows.uploads.length=rows.event_videos.length=0
  objects.clear()
  const tokens=Array.from({length:guests},()=>createVideoAccessGrant(event.id))
  const elapsed=[]
  const start=performance.now()
  let ticks=0,done=false
  const observer=(async()=>{do{await wait();rows.uploads.forEach(r=>assert(objects.has(r.storage_path)));ticks++}while(!done)})()
  const result=await Promise.allSettled(tokens.map((token,i)=>session.run(token,async()=>{
    if(stagger) await delay(i * 5)
    const t=performance.now()
    await guest(i)
    elapsed.push(performance.now()-t)
  })))
  done=true
  await observer
  const ms=Math.round(performance.now()-start)
  const failures=result.filter(r=>r.status==='rejected')
  elapsed.sort((a,b)=>a-b)
  const ids=new Set()
  await session.run(tokens[0],async()=>{
    for(let offset=0;offset<=guests;offset+=24){
      const page=await gallery(offset)
      page.videos.forEach(v=>ids.add(v.id))
      if(!page.hasMore)break
    }
  })
  const codes=rows.uploads.map(r=>r.share_code)
  assert(codes.every(Boolean))
  const duplicates=codes.length-new Set(codes).size
  console.log(JSON.stringify({stagger,guests,photos:codes.length,videos:ids.size,errors:failures.length,
    duplicateShareCodes:duplicates,observerTicks:ticks,ms,p95ms:Math.ceil(elapsed[Math.ceil(elapsed.length*.95)-1]||0)}))
  if(failures.length)throw failures[0].reason
  assert.equal(ids.size,tokens.filter((_,i)=>i%5===3).length)
  assert.equal(codes.length,tokens.filter((_,i)=>i%5<3).length)
  assert.equal(objects.size,codes.length+ids.size)
  if(duplicates && process.argv.includes('--strict-codes')) process.exitCode=1
}
