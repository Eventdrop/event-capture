'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import { QRCodeSVG } from 'qrcode.react'
import { useLanguage } from '@/app/_components/language-provider'
import { SiteFooter } from '@/app/_components/site-footer'
import { SiteHeader } from '@/app/_components/site-header'
import {
  buildStoragePath,
  getMediaKind,
  getPublicFileUrl,
} from '@/lib/eventdrop'
import {
  getEventRoute,
  normalizeEventRecord,
  type NormalizedEvent,
} from '@/lib/events'
import { supabase } from '@/lib/supabase'
import { type Locale } from '@/lib/i18n'

const BUCKET_NAME = 'event-uploads'
const MAX_SELECTION_FILES = 30
const PHOTO_MAX_BYTES = 20 * 1024 * 1024
const PHOTO_COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024
const PHOTO_COMPRESS_MAX_DIMENSION = 3000
const PHOTO_COMPRESS_QUALITY = 0.9
const PHOTO_MAX_ASPECT_RATIO = 2.2
const PHOTO_STRIP_MIN_ASPECT_RATIO = 2.4
const PHOTO_STRIP_MAX_ASPECT_RATIO = 3.4
const GUEST_MESSAGE_MAX_LENGTH = 500

function limitGuestMessage(value: string) {
  return value.slice(0, GUEST_MESSAGE_MAX_LENGTH)
}

function formatEventDateForShell(value: string | null, locale: Locale) {
  if (!value) return ''

  const dateParts = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const date = dateParts
    ? new Date(Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]))
    : new Date(value)

  if (Number.isNaN(date.getTime())) return value

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date)
}

function getCompressedPhotoName(fileName: string) {
  const baseName = fileName.replace(/\.[^.]+$/, '') || 'photo'
  return `${baseName}.jpg`
}

function isHeicPhoto(file: File) {
  const lowerName = file.name.toLowerCase()
  return (
    lowerName.endsWith('.heic') ||
    lowerName.endsWith('.heif') ||
    file.type.includes('heic') ||
    file.type.includes('heif')
  )
}

function loadImageFromFile(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    const objectUrl = URL.createObjectURL(file)

    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(image)
    }

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Image could not be prepared for upload.'))
    }

    image.src = objectUrl
  })
}

async function isPhotoAspectRatioAllowed(file: File) {
  const lowerName = file.name.toLowerCase()

  if (lowerName.endsWith('.heic') || lowerName.endsWith('.heif')) {
    return true
  }

  try {
    const image = await loadImageFromFile(file)
    const width = image.naturalWidth || image.width
    const height = image.naturalHeight || image.height

    if (!width || !height) return true

    const normalPhotoRatio = Math.max(width / height, height / width)
    const verticalPhotoStripRatio = height / width

    return (
      normalPhotoRatio <= PHOTO_MAX_ASPECT_RATIO ||
      (
        verticalPhotoStripRatio >= PHOTO_STRIP_MIN_ASPECT_RATIO &&
        verticalPhotoStripRatio <= PHOTO_STRIP_MAX_ASPECT_RATIO
      )
    )
  } catch {
    return true
  }
}

async function compressPhotoForUpload(file: File, forceProcessing = false) {
  const lowerName = file.name.toLowerCase()
  const canCompress =
    file.type === 'image/jpeg' ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg')

  if (!canCompress || (!forceProcessing && file.size <= PHOTO_COMPRESS_THRESHOLD_BYTES)) {
    return file
  }

  try {
    const image = await loadImageFromFile(file)
    const scale = Math.min(
      1,
      PHOTO_COMPRESS_MAX_DIMENSION / image.naturalWidth,
      PHOTO_COMPRESS_MAX_DIMENSION / image.naturalHeight
    )
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')

    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')?.drawImage(image, 0, 0, width, height)

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', PHOTO_COMPRESS_QUALITY)
    })

    const requiresResize = scale < 1

    if (!blob || (blob.size >= file.size && !(forceProcessing && requiresResize))) {
      return file
    }

    return new File([blob], getCompressedPhotoName(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    })
  } catch (error) {
    console.error('Photo compression failed, uploading original file', error)
    return file
  }
}

async function preparePhotoForUpload(file: File) {
  if (!isHeicPhoto(file)) {
    return compressPhotoForUpload(file)
  }

  const { heicTo } = await import('heic-to/next')
  const jpegBlob = await heicTo({
    blob: file,
    type: 'image/jpeg',
    quality: PHOTO_COMPRESS_QUALITY,
  })
  const jpegFile = new File([jpegBlob], getCompressedPhotoName(file.name), {
    type: 'image/jpeg',
    lastModified: file.lastModified,
  })

  return compressPhotoForUpload(jpegFile, true)
}

export default function Page() {
  const { t, locale, resolveEventLocale } = useLanguage()
  const params = useParams()
  const eventIdentifier = params.id as string
  const consentStorageKey = useMemo(
    () => `eventdrop-upload-consent:${eventIdentifier}`,
    [eventIdentifier]
  )
  const inputRef = useRef<HTMLInputElement | null>(null)
  const initializedLocaleForEventRef = useRef('')

  const [resolvedEventId, setResolvedEventId] = useState('')
  const [currentEvent, setCurrentEvent] = useState<NormalizedEvent | null>(null)
  const [eventName, setEventName] = useState(t.upload.defaultAlbumName)
  const [photoCount, setPhotoCount] = useState(0)
  const [message, setMessage] = useState(t.upload.chooseStart)
  const [uploading, setUploading] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [selectedUploadPhotoPreviews, setSelectedUploadPhotoPreviews] = useState<
    Array<{ index: number; name: string; url: string }>
  >([])
  // Preserve confirmed work across retries of this selection, scoped to the event.
  const uploadProgress = useRef(new WeakMap<File, {
    eventId: string
    fileName: string
    storagePath: string
    mimeType: string
    shareCode: string
    id?: string
  }>())
  const uploadBusy = useRef(false)
  const preparedHeicFilesRef = useRef(new Map<File, Promise<File>>())
  const [eventMissing, setEventMissing] = useState(false)
  const [guidanceAccepted, setGuidanceAccepted] = useState(false)
  const [selectedGuestbookPhotoIndex, setSelectedGuestbookPhotoIndex] = useState(-1)
  const [guestName, setGuestName] = useState('')
  const [guestMessage, setGuestMessage] = useState('')
  const [clientOrigin, setClientOrigin] = useState('')

  useEffect(() => {
    setClientOrigin(window.location.origin)
  }, [])

  useEffect(() => {
    if (!currentEvent) return
    if (initializedLocaleForEventRef.current === eventIdentifier) return

    resolveEventLocale(currentEvent.defaultLocale)
    initializedLocaleForEventRef.current = eventIdentifier
  }, [currentEvent, eventIdentifier, resolveEventLocale])


  useEffect(() => {
    try {
      setGuidanceAccepted(localStorage.getItem(consentStorageKey) === 'true')
    } catch (error) {
      console.error('Failed to load upload consent preference', error)
    }
  }, [consentStorageKey])

  const handleGuidanceAcceptedChange = (checked: boolean) => {
    setGuidanceAccepted(checked)

    try {
      localStorage.setItem(consentStorageKey, checked ? 'true' : 'false')
    } catch (error) {
      console.error('Failed to save upload consent preference', error)
    }
  }

  useEffect(() => {
    if (selectedFiles.length === 0 && !resolvedEventId && !eventMissing) {
      setMessage(t.upload.chooseStart)
    }
  }, [eventMissing, resolvedEventId, selectedFiles.length, t.upload.chooseStart])

  useEffect(() => {
    const loadEvent = async () => {
      if (!eventIdentifier) return

      const idLookup = await supabase
        .from('events')
        .select('*')
        .eq('id', eventIdentifier)
        .single()

      const slugLookup =
        idLookup.error && !idLookup.data
          ? await supabase
              .from('events')
              .select('*')
              .eq('slug', eventIdentifier)
              .single()
          : null

      const event = idLookup.data || slugLookup?.data || null
      const error = event ? null : slugLookup?.error || idLookup.error

      if (error) {
        console.error('Failed to load event', error)
        setEventMissing(true)
        setMessage(t.upload.eventNotFound)
        return
      }

      setEventMissing(false)
      const normalizedEvent = normalizeEventRecord(event)
      setCurrentEvent(normalizedEvent)
      setEventName(normalizedEvent?.albumName || normalizedEvent?.name || t.upload.defaultAlbumName)
      setResolvedEventId(normalizedEvent?.id || '')
      setMessage(t.upload.intro)

      if (normalizedEvent?.id) {
        const { count, error: countError } = await supabase
          .from('uploads')
          .select('id', { count: 'exact', head: true })
          .eq('event_id', normalizedEvent.id)

        if (countError) {
          console.error('Failed to load upload count', countError)
        } else {
          setPhotoCount(count || 0)
        }
      }
    }

    void loadEvent()
  }, [eventIdentifier, t.upload.eventNotFound, t.upload.intro])

  useEffect(() => {
    const loadBranding = async () => {
      if (!currentEvent?.id) return
      if (currentEvent.coverImageUrl && currentEvent.backgroundImageUrl) return

      try {
        const response = await fetch(
          `/api/public-events/branding?identifier=${encodeURIComponent(eventIdentifier)}`,
          { cache: 'no-store' }
        )

        if (!response.ok) return

        const payload = (await response.json()) as {
          coverImageUrl?: string
          backgroundImageUrl?: string
          posterTemplateUrl?: string
          storyTemplateUrl?: string
        }

        if (!payload.coverImageUrl && !payload.backgroundImageUrl && !payload.posterTemplateUrl && !payload.storyTemplateUrl) return

        setCurrentEvent((prev) =>
          prev
            ? {
                ...prev,
                coverImageUrl: payload.coverImageUrl || prev.coverImageUrl,
                backgroundImageUrl:
                  payload.backgroundImageUrl || prev.backgroundImageUrl,
                posterTemplateUrl:
                  payload.posterTemplateUrl || prev.posterTemplateUrl,
                storyTemplateUrl:
                  payload.storyTemplateUrl || prev.storyTemplateUrl,
              }
            : prev
        )
      } catch (error) {
        console.error('Failed to load event branding', error)
      }
    }

    void loadBranding()
  }, [currentEvent?.backgroundImageUrl, currentEvent?.coverImageUrl, currentEvent?.id, eventIdentifier])

  const uploadPath = useMemo(() => getEventRoute(eventIdentifier), [eventIdentifier])
  const uploadUrl = useMemo(() => {
    if (!clientOrigin) return uploadPath

    return new URL(uploadPath, clientOrigin).toString()
  }, [clientOrigin, uploadPath])

  const galleryUrl = useMemo(
    () => `/event/${eventIdentifier}/gallery?lang=${locale}`,
    [eventIdentifier, locale]
  )


  const acceptedFiles = useMemo(
    () => selectedFiles.filter((file) => getMediaKind(file) !== null),
    [selectedFiles]
  )
  const hasSelectedPhotos = acceptedFiles.length > 0
  const guestbookEnabled = currentEvent?.guestbookEnabled !== false

  const selectionSummary = useMemo(() => {
    if (acceptedFiles.length === 0) return null

    const photoCount = acceptedFiles.filter(
      (file) => getMediaKind(file) === 'photo'
    ).length

    return {
      total: acceptedFiles.length,
      photoCount,
    }
  }, [acceptedFiles])
  const getPreparedPhotoForUpload = useCallback((file: File) => {
    if (!isHeicPhoto(file)) {
      return preparePhotoForUpload(file)
    }

    const cachedFile = preparedHeicFilesRef.current.get(file)

    if (cachedFile) return cachedFile

    const preparedFile = preparePhotoForUpload(file).catch((error) => {
      preparedHeicFilesRef.current.delete(file)
      throw error
    })
    preparedHeicFilesRef.current.set(file, preparedFile)
    return preparedFile
  }, [])

  useEffect(() => {
    let cancelled = false
    const objectUrls: string[] = []

    const buildPreviews = async () => {
      const previews: Array<{ index: number; name: string; url: string }> = []

      for (const [index, file] of acceptedFiles.entries()) {
        try {
          const previewFile = isHeicPhoto(file)
            ? await getPreparedPhotoForUpload(file)
            : file

          if (cancelled) break

          const url = URL.createObjectURL(previewFile)

          objectUrls.push(url)
          previews.push({ index, name: previewFile.name, url })
        } catch (error) {
          console.error('Photo preview preparation failed', error)
        }
      }

      if (!cancelled) {
        setSelectedUploadPhotoPreviews(previews)
      }
    }

    for (const file of preparedHeicFilesRef.current.keys()) {
      if (!acceptedFiles.includes(file)) {
        preparedHeicFilesRef.current.delete(file)
      }
    }

    setSelectedUploadPhotoPreviews([])
    void buildPreviews()

    return () => {
      cancelled = true
      objectUrls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [acceptedFiles, getPreparedPhotoForUpload])

  const selectedFilePreviews = selectedUploadPhotoPreviews.slice(0, 8)

  const handleKeepLink = async () => {
    const shareData = {
      title: eventName,
      text: t.upload.keepLinkText,
      url: uploadUrl,
    }

    try {
      if (navigator.share) {
        await navigator.share(shareData)
        setMessage(t.upload.keepLinkReady)
        return
      }

      await navigator.clipboard.writeText(uploadUrl)
      setMessage(t.upload.keepLinkCopied)
    } catch (error) {
      console.error('Could not share upload link', error)

      try {
        await navigator.clipboard.writeText(uploadUrl)
        setMessage(t.upload.keepLinkCopied)
      } catch {
        setMessage(t.upload.keepLinkError)
      }
    }
  }

  const resetGuestbookFields = () => {
    setSelectedGuestbookPhotoIndex(-1)
    setGuestName('')
    setGuestMessage('')
  }

  const resetSelection = (options?: { keepMessage?: boolean }) => {
    if (inputRef.current) {
      inputRef.current.value = ''
    }

    setSelectedFiles([])
    resetGuestbookFields()
    if (!options?.keepMessage) {
      setMessage(t.upload.selectionCleared)
    }
  }

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || [])
    const limitedFiles = files.slice(0, MAX_SELECTION_FILES)
    const validFiles: File[] = []
    let unsupportedFiles = 0
    let oversizedPhotos = 0
    let awkwardRatioPhotos = 0

    for (const file of limitedFiles) {
      const mediaKind = getMediaKind(file)

      if (!mediaKind || mediaKind !== 'photo') {
        unsupportedFiles += 1
        continue
      }

      if (file.size > PHOTO_MAX_BYTES) {
        oversizedPhotos += 1
        continue
      }

      if (!(await isPhotoAspectRatioAllowed(file))) {
        awkwardRatioPhotos += 1
        continue
      }

      validFiles.push(file)
    }

    setSelectedFiles(validFiles)
    setSelectedGuestbookPhotoIndex(-1)

    const notes = [
      unsupportedFiles > 0 ? `${unsupportedFiles} ${t.upload.unsupportedIgnored}` : '',
      oversizedPhotos > 0 ? `${oversizedPhotos} ${t.upload.photoTooLarge}` : '',
      awkwardRatioPhotos > 0 ? `${awkwardRatioPhotos} ${t.upload.photoBadRatio}` : '',
      files.length > MAX_SELECTION_FILES ? t.upload.selectionLimit : '',
    ].filter(Boolean)

    if (validFiles.length === 0) {
      resetGuestbookFields()
      setMessage([t.upload.chooseSupported, ...notes].join(' • '))
      return
    }

    const photoCount = validFiles.filter(
      (file) => getMediaKind(file) === 'photo'
    ).length

    const parts = [
      `${validFiles.length} ${t.upload.filesSelected}`,
      photoCount ? `${photoCount} ${photoCount > 1 ? t.upload.photos : t.upload.photos}` : '',
    ].filter(Boolean)

    setMessage([parts.join(' • '), ...notes].join(' • '))
  }

  const createUploadRecord = async (payload: {
    eventId: string
    fileUrl: string
    storagePath: string
    fileName: string
    shareCode: string
    mediaType: 'photo'
    mimeType: string
    guestMessage: string | null
  }) => {
    const richInsert = {
      event_id: payload.eventId,
      file_url: payload.fileUrl,
      storage_path: payload.storagePath,
      file_name: payload.fileName,
      share_code: payload.shareCode,
      media_type: payload.mediaType,
      mime_type: payload.mimeType,
      guest_message: payload.guestMessage,
      type: payload.mediaType,
    }

    const fallbackInsert = {
      event_id: payload.eventId,
      file_url: payload.fileUrl,
      type: payload.mediaType,
    }

    const compatibleInsert = {
      ...fallbackInsert,
      share_code: payload.shareCode,
      guest_message: payload.guestMessage,
    }

    const legacyMessageInsert = {
      ...fallbackInsert,
      message: payload.guestMessage,
    }

    const { data: richData, error: richError } = await supabase
      .from('uploads')
      .insert([richInsert])
      .select('*')
      .single()

    if (!richError) return richData as { id?: string } | null

    const message = richError.message.toLowerCase()
    const needsFallback =
      message.includes('column') ||
      message.includes('schema cache') ||
      message.includes('could not find')

    if (!needsFallback) {
      throw new Error(`Database error: ${richError.message}`)
    }

    const fallbackAttempts = payload.guestMessage
      ? [compatibleInsert, legacyMessageInsert, fallbackInsert]
      : [compatibleInsert, fallbackInsert]

    let lastFallbackError = richError

    for (const insertPayload of fallbackAttempts) {
      const { data: fallbackData, error: fallbackError } = await supabase
        .from('uploads')
        .insert([insertPayload])
        .select('*')
        .single()

      if (!fallbackError) return fallbackData as { id?: string } | null

      if (!/column|schema cache|could not find/i.test(fallbackError.message)) {
        throw new Error(fallbackError.message)
      }
      lastFallbackError = fallbackError
    }

    throw new Error(`Database error: ${lastFallbackError.message}`)
  }

  const createUploadLinkedGuestbookEntry = async (input: {
    guestName: string
    message: string
    relatedUploadId: string
  }) => {
    const response = await fetch('/api/guestbook-messages', {
      body: JSON.stringify({
        event: resolvedEventId || eventIdentifier,
        guestName: input.guestName,
        message: input.message,
        relatedUploadId: input.relatedUploadId,
      }),
      headers: {
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: string }
        | null

      throw new Error(payload?.error || t.upload.guestbookPostError)
    }
  }

  const handleUpload = async () => {
    if (uploadBusy.current || uploading || eventMissing) return

    if (!guidanceAccepted) {
      setMessage(t.upload.consentRequired)
      return
    }

    if (acceptedFiles.length === 0) {
      setMessage(t.upload.chooseSupported)
      return
    }

    if (!resolvedEventId) {
      setMessage(t.upload.eventNotReady)
      return
    }

    const uploadGuestName = guestbookEnabled ? guestName.trim() : ''
    const uploadGuestMessage = guestbookEnabled
      ? limitGuestMessage(guestMessage).trim()
      : ''
    const selectedGuestbookFile =
      selectedGuestbookPhotoIndex >= 0
        ? acceptedFiles[selectedGuestbookPhotoIndex] || null
        : null
    let firstSuccessfulUploadId = ''
    let selectedGuestbookUploadId = ''
    let heicConversionFailures = 0
    let stage: 'connect' | 'prepare' | 'transfer' | 'record' | 'guestbook' = 'connect'
    let position = 0
    let transferCode = ''

    uploadBusy.current = true
    setUploading(true)
    setMessage(t.upload.uploadInProgress)

    try {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL

      if (!supabaseUrl) {
        throw new Error(t.upload.uploadEnvironmentError)
      }

      for (const file of acceptedFiles) {
        position += 1
        stage = 'prepare'
        const mediaType = getMediaKind(file)

        if (!mediaType) continue

        setMessage(`${t.upload.uploadInProgress} ${file.name}`)

        let progress = uploadProgress.current.get(file)
        if (!progress || progress.eventId !== resolvedEventId) {
          let uploadFile: File

          try {
            uploadFile = await getPreparedPhotoForUpload(file)
          } catch (error) {
            if (!isHeicPhoto(file)) throw error

            heicConversionFailures += 1
            console.error('HEIC/HEIF conversion failed', error)
            continue
          }
          const now = new Date()
          const { fileName, storagePath } = buildStoragePath(uploadFile, now)

          // Keep the storage key compatible with existing album folders.
          // Public links get an independent identifier, stable across DB retries.
          const shareCode = 'p-' + Array.from(crypto.getRandomValues(new Uint8Array(16)),
            byte => byte.toString(16).padStart(2, '0')).join('')
          const mimeType = uploadFile.type || ''
          stage = 'transfer'
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const { error } = await supabase.storage
                .from(BUCKET_NAME)
                .upload(storagePath, uploadFile, {
                  cacheControl: '3600',
                  upsert: false,
                  contentType: mimeType || undefined,
                })
              if (error) throw error
              transferCode = ''
              break
            } catch (failure) {
              const err = failure as { status?: number; statusCode?: string; message?: string; originalError?: { message?: string } }
              const status = Number(err?.statusCode || err?.status)
              const detail = String(err?.originalError?.message || err?.message || '')
              const network = /failed to fetch|networkerror|network request failed|load failed|timeout/i.test(detail)
              // Do not surface raw provider errors, signed URLs or file names.
              transferCode = /row.level security|permission denied/i.test(detail) ? 'POLICY'
                : /invalid (key|path)/i.test(detail) ? 'PATH'
                : /mime|content.type/i.test(detail) ? 'TYPE'
                : /already exists|duplicate/i.test(detail) ? 'EXISTS'
                : status >= 400 && status < 600 ? 'HTTP ' + status
                : network ? 'NETWORK' : 'STORAGE'
              const retryable = [408, 500, 502, 503, 504].includes(status) || (!status && network)
              if (attempt || !retryable) throw failure
              // Retry the same object without overwriting an existing photo.
              await new Promise(resolve => setTimeout(resolve, 750))
            }
          }

          progress = { eventId: resolvedEventId, fileName, storagePath, mimeType, shareCode }
          uploadProgress.current.set(file, progress)
        }

        if (progress.id) {
          if (!firstSuccessfulUploadId) firstSuccessfulUploadId = progress.id
          if (selectedGuestbookFile === file) selectedGuestbookUploadId = progress.id
          continue
        }

        const { fileName, storagePath, mimeType, shareCode } = progress
        const fileUrl = getPublicFileUrl(supabaseUrl, BUCKET_NAME, storagePath)
        stage = 'record'
        const uploadRecord = await createUploadRecord({
          eventId: resolvedEventId,
          fileUrl,
          storagePath,
          fileName,
          shareCode,
          mediaType,
          mimeType,
          guestMessage: null,
        })

        if (!uploadRecord?.id) throw new Error(t.upload.uploadFailedFallback)
        progress.id = uploadRecord.id
        if (!firstSuccessfulUploadId) {
          firstSuccessfulUploadId = uploadRecord.id
        }

        if (selectedGuestbookFile === file && uploadRecord?.id) {
          selectedGuestbookUploadId = uploadRecord.id
        }
      }

      // Never attach a message to another photo if the chosen HEIC failed.
      if (heicConversionFailures && uploadGuestMessage && (!firstSuccessfulUploadId ||
        (selectedGuestbookFile && !selectedGuestbookUploadId))) {
        setMessage(`${heicConversionFailures} ${t.upload.heicConversionFailed} ${t.upload.guestbookPostError}`)
        return
      }

      if (uploadGuestMessage && firstSuccessfulUploadId) {
        stage = 'guestbook'
        await createUploadLinkedGuestbookEntry({
          guestName: uploadGuestName,
          message: uploadGuestMessage,
          relatedUploadId: selectedGuestbookUploadId || firstSuccessfulUploadId,
        })
      }

      setMessage(
        heicConversionFailures > 0
          ? `${heicConversionFailures} ${t.upload.heicConversionFailed}`
          : t.upload.uploadComplete
      )
      resetGuestbookFields()
      resetSelection({ keepMessage: true })
      if (heicConversionFailures === 0) {
        window.location.assign(galleryUrl)
      }
    } catch (error) {
      console.error('Upload failed', stage, position, error)
      const labels = {
        tr: { connect: 'Albüm bağlantısı', prepare: 'Fotoğraf hazırlama', transfer: 'Fotoğraf gönderme', record: 'Albüme kaydetme', guestbook: 'Anı defteri' },
        nl: { connect: 'Albumverbinding', prepare: 'Foto voorbereiden', transfer: 'Foto verzenden', record: 'Opslaan in album', guestbook: 'Gastenboek' },
        en: { connect: 'Album connection', prepare: 'Preparing photo', transfer: 'Sending photo', record: 'Saving to album', guestbook: 'Guestbook' },
        de: { connect: 'Albumverbindung', prepare: 'Foto vorbereiten', transfer: 'Foto senden', record: 'Im Album speichern', guestbook: 'Gästebuch' },
        fr: { connect: 'Connexion à l’album', prepare: 'Préparation de la photo', transfer: 'Envoi de la photo', record: 'Enregistrement dans l’album', guestbook: 'Livre d’or' },
      }
      const index = stage === 'guestbook' || !position ? '' : ` (${position}/${acceptedFiles.length})`
      const reason = stage === 'guestbook' ? t.upload.guestbookPostError : t.upload.uploadFailedFallback
      setMessage(
        `${labels[locale][stage]}${index}${transferCode ? ` [${transferCode}]` : ''} — ${reason} ` + ({
          tr: 'Aynı seçimle tekrar dene. Kaydedilen fotoğraflar atlanacak.',
          nl: 'Probeer het opnieuw met dezelfde selectie. Opgeslagen foto’s worden overgeslagen.',
          en: 'Retry with the same selection. Saved photos will be skipped.',
          de: 'Mit derselben Auswahl erneut versuchen. Gespeicherte Fotos werden übersprungen.',
          fr: 'Réessayez avec la même sélection. Les photos enregistrées seront ignorées.',
        })[locale]
      )
    } finally {
      uploadBusy.current = false
      setUploading(false)
    }
  }

  const eventCoverStyle = currentEvent?.coverImageUrl
    ? { backgroundImage: `url(${currentEvent.coverImageUrl})` }
    : undefined
  const eventDateLabel = formatEventDateForShell(currentEvent?.eventDate || null, locale)
  const photoCountLabel = `${photoCount} ${t.gallery.photosTab.toLowerCase()}`
  const eventMetaLabel = eventDateLabel
    ? `${eventDateLabel} · ${photoCountLabel}`
    : photoCountLabel

  return (
    <div className="flex min-h-screen flex-col bg-[#FAFAF8] text-[#161616]">
      <SiteHeader
        currentLabel={t.upload.badge}
        brandHref={uploadPath}
      />

      <main className="relative flex-1 px-3 py-3 sm:px-6 sm:py-5">
        <section className="mx-auto w-full max-w-4xl">
          <div
            className="relative h-[155px] overflow-hidden rounded-[13px] bg-[#f3f4f6] bg-cover bg-center sm:h-[290px]"
            style={eventCoverStyle}
          >
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/72 via-black/34 to-transparent sm:h-auto sm:px-5 sm:pb-5 sm:pt-16" />
            <div className="contents sm:absolute sm:inset-x-0 sm:bottom-0 sm:flex sm:flex-row sm:items-end sm:justify-between sm:gap-5 sm:px-5 sm:pb-5">
              <h1 className="absolute bottom-[10px] left-3 min-w-0 max-w-[70%] text-left text-[12px] font-black leading-[13px] text-white [text-shadow:0_2px_10px_rgba(0,0,0,0.55)] sm:static sm:max-w-none sm:flex-1 sm:text-[1.75rem] sm:leading-none">
                {eventName}
              </h1>
              <p className="hidden text-right font-semibold leading-tight text-white/80 [text-shadow:0_1px_7px_rgba(0,0,0,0.55)] sm:static sm:block sm:max-w-none sm:shrink-0 sm:pb-0.5 sm:text-[11px]">
                {eventMetaLabel}
              </p>
            </div>
          </div>
          <p className="mt-1 whitespace-nowrap text-right text-[9px] font-medium leading-tight text-neutral-500 sm:hidden">
            {eventMetaLabel}
          </p>

          <div className="mt-3 w-full rounded-[1rem] border border-[#E3E7EC] bg-white p-4 shadow-[0_12px_34px_rgba(15,23,42,0.06)] sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-base font-bold text-[#161616]">
                  {t.gallery.backToUpload}
                </p>
                <p className="mt-1 text-sm text-[#6B7280]">
                  {t.upload.photoOnlyNotice}
                </p>
              </div>
              <label
                htmlFor="event-media"
                className={`inline-flex w-fit cursor-pointer items-center justify-center rounded-full px-3.5 py-2 text-xs font-bold shadow-[0_10px_22px_rgba(185,31,50,0.22)] ${
                  uploading || eventMissing
                    ? 'cursor-not-allowed bg-stone-300 text-stone-500 shadow-none'
                    : 'bg-[linear-gradient(135deg,#7f1424_0%,#b91f32_55%,#e32636_100%)] text-white hover:brightness-105'
                }`}
              >
                {t.upload.selectButton}
              </label>
            </div>

            {!guidanceAccepted ? (
              <p className="mt-3 rounded-xl border border-[#F9C58E] bg-[#FFF4E8] px-3 py-2 text-xs font-semibold text-[#8A4A07]">
                {t.upload.uploadNeedsConsent}
              </p>
            ) : null}

            <input
              ref={inputRef}
              id="event-media"
              type="file"
              name="media"
              multiple
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
              onChange={handleFileChange}
              disabled={uploading || eventMissing}
              className="sr-only"
            />

            <div className="mt-3 flex flex-col gap-2">
              <p className="min-w-0 truncate text-sm font-medium text-[#6B7280]">
                {hasSelectedPhotos
                  ? `${acceptedFiles.length} ${t.upload.filesSelected}`
                  : t.upload.noFilesChosen}
              </p>
              {selectedFilePreviews.length ? (
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
                  {selectedFilePreviews.map((preview) => (
                    <img
                      key={preview.url}
                      src={preview.url}
                      alt={preview.name}
                      className="aspect-square w-full rounded-lg object-cover"
                    />
                  ))}
                </div>
              ) : null}
            </div>

            {!guestbookEnabled ? null : !hasSelectedPhotos ? (
              <p className="mt-3 rounded-xl border border-[#F0E1CF] bg-[#FFF9F2] px-3 py-2 text-xs font-semibold text-[#7A4A14]">
                {t.upload.guestbookHint}
              </p>
            ) : (
              <div className="mt-3 rounded-[0.9rem] border border-[#E8D9C7] bg-[#FFF9F2] px-3 py-3 text-sm text-[#4B5563]">
                <p className="text-sm font-bold text-[#161616]">
                  {t.upload.guestbookCardTitle}
                </p>

                <div className="mt-2">
                  <p className="text-xs font-semibold text-[#33516F]">
                    {t.upload.guestbookPhotoLabel}
                  </p>
                  <p className="mt-0.5 text-xs leading-5 text-[#6B7280]">
                    {t.upload.guestbookPhotoHelp}
                  </p>
                  <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
                    {selectedUploadPhotoPreviews.map((preview) => {
                      const selected = selectedGuestbookPhotoIndex === preview.index

                      return (
                        <button
                          key={preview.url}
                          type="button"
                          onClick={() => setSelectedGuestbookPhotoIndex(preview.index)}
                          disabled={uploading}
                          className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border bg-white ${
                            selected
                              ? 'border-[#B91F32] ring-2 ring-[#B91F32]/25'
                              : 'border-[#E3E7EC] hover:border-[#C8D3E5]'
                          } disabled:cursor-not-allowed disabled:opacity-60`}
                          aria-pressed={selected}
                          title={preview.name}
                        >
                          <img
                            src={preview.url}
                            alt={preview.name}
                            className="h-full w-full object-cover"
                          />
                          {selected ? (
                            <span className="absolute inset-x-1 bottom-1 rounded-full bg-[linear-gradient(135deg,#7f1424_0%,#b91f32_55%,#e32636_100%)] px-1.5 py-0.5 text-[10px] font-bold text-white">
                              {t.upload.guestbookPhotoSelected}
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-[#33516F]">
                    {t.upload.guestNameLabel}
                    <input
                      value={guestName}
                      onChange={(event) => setGuestName(event.target.value)}
                      disabled={uploading}
                      placeholder={t.upload.guestNamePlaceholder}
                      className="mt-1.5 w-full rounded-lg border border-[#E3E7EC] bg-white px-3 py-2 text-sm text-[#161616] outline-none focus:border-[#B91F32] disabled:opacity-60"
                    />
                  </label>

                  <label className="block text-xs font-semibold text-[#33516F] sm:col-span-2">
                    {t.upload.messageLabel}
                    <textarea
                      value={guestMessage}
                      onChange={(event) => setGuestMessage(limitGuestMessage(event.target.value))}
                      disabled={uploading}
                      maxLength={GUEST_MESSAGE_MAX_LENGTH}
                      placeholder={t.upload.messagePlaceholder}
                      rows={2}
                      className="mt-1.5 w-full resize-none rounded-lg border border-[#E3E7EC] bg-white px-3 py-2 text-sm text-[#161616] outline-none focus:border-[#B91F32] disabled:opacity-60"
                    />
                    <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[#6A84A3]">
                      <span>
                        {guestMessage.length === GUEST_MESSAGE_MAX_LENGTH
                          ? t.upload.messageLimitReached
                          : ''}
                      </span>
                      <span>
                        {guestMessage.length} / {GUEST_MESSAGE_MAX_LENGTH}
                      </span>
                    </span>
                  </label>
                </div>

                <span className="mt-1 block text-xs font-medium text-[#6A84A3]">
                  {t.upload.messageHelp}
                </span>
              </div>
            )}

            <label className="mt-3 flex items-start gap-2 rounded-xl border border-[#E3E7EC] bg-[#F8FAFC] px-3 py-2 text-xs leading-5 text-[#4B5563]">
              <input
                type="checkbox"
                checked={guidanceAccepted}
                onChange={(event) => handleGuidanceAcceptedChange(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#C8D3E5] accent-[#B91F32]"
              />
              <span>{t.upload.consentLabel}</span>
            </label>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleUpload}
                disabled={uploading || eventMissing || !guidanceAccepted}
                className={`rounded-full px-4 py-2 text-xs font-semibold shadow-[0_10px_20px_rgba(185,31,50,0.18)] ${
                  uploading || eventMissing || !guidanceAccepted
                    ? 'cursor-not-allowed bg-stone-300 text-stone-500 shadow-none'
                    : 'bg-[linear-gradient(135deg,#7f1424_0%,#b91f32_55%,#e32636_100%)] text-white hover:brightness-105'
                }`}
              >
                {uploading ? t.upload.uploadingButton : t.upload.uploadButton}
              </button>

              {hasSelectedPhotos ? (
                <button
                  type="button"
                  onClick={() => resetSelection()}
                  disabled={uploading}
                  className="rounded-full border border-[#C8D3E5] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F3D66] hover:bg-[#EDF4FB] disabled:opacity-60"
                >
                  {t.upload.clearSelection}
                </button>
              ) : null}

              <Link
                href={galleryUrl}
                className="rounded-full border border-[#C8D3E5] bg-white px-3.5 py-2 text-center text-xs font-semibold text-[#0F3D66] hover:bg-[#EDF4FB]"
              >
                {t.upload.viewGallery}
              </Link>
            </div>
          </div>

          <div className="mt-3 rounded-[0.9rem] border border-[#E3E7EC] bg-white px-4 py-3 text-sm text-[#4B5563]">
            {selectionSummary ? (
              <p className="font-semibold text-[#161616]">
                {t.upload.readyPrefix} {selectionSummary.total} {t.upload.filesSelected}
                {selectionSummary.photoCount
                  ? ` • ${selectionSummary.photoCount} ${t.upload.photos}`
                  : ''}
              </p>
            ) : null}
            <p className={selectionSummary ? 'mt-1 break-words leading-6' : 'break-words leading-6'}>{message}</p>
          </div>

          <div className="mt-3 rounded-[0.9rem] border border-[#E3E7EC] bg-white p-3 text-[#161616]">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#161616]">
                  {t.upload.shareSectionTitle}
                </p>
                <p className="mt-1 truncate text-xs font-medium text-[#6B7280]">
                  {t.upload.albumLink}
                </p>
              </div>
              <div className="shrink-0 rounded-lg border border-stone-200 bg-white p-1.5">
                <QRCodeSVG value={uploadUrl || eventIdentifier} size={84} />
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleKeepLink}
                className="rounded-full border border-[#C8D3E5] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F3D66] hover:bg-[#EDF4FB]"
              >
                {t.upload.keepLinkButton}
              </button>
              <p className="min-w-0 flex-1 break-all text-xs leading-5 text-stone-500">
                {uploadUrl || eventIdentifier}
              </p>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  )
}
