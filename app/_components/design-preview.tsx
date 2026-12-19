'use client'

import { useEffect, useRef, useState } from 'react'
import type { Locale } from '@/lib/i18n'

const copy = {
  tr: ['Tasarımın hazır', 'Görseli indir', 'Paylaş', 'Tasarıma geri dön', 'Bu tarayıcı dosya paylaşımını desteklemiyor.', 'Paylaşılamadı. Lütfen tekrar dene.', 'İndirme başladıysa dosyayı tarayıcının İndirilenler bölümünde bulabilirsin.'],
  nl: ['Je ontwerp is klaar', 'Afbeelding downloaden', 'Delen', 'Terug naar ontwerp', 'Deze browser ondersteunt het delen van bestanden niet.', 'Delen is niet gelukt. Probeer het opnieuw.', 'Na het downloaden vind je de afbeelding bij Downloads in je browser.'],
  en: ['Your design is ready', 'Download image', 'Share', 'Back to design', 'This browser cannot share files.', 'Sharing failed. Please try again.', 'After downloading, look in your browser’s Downloads.'],
  de: ['Dein Design ist fertig', 'Bild herunterladen', 'Teilen', 'Zurück zum Design', 'Dieser Browser unterstützt das Teilen von Dateien nicht.', 'Teilen fehlgeschlagen. Versuche es erneut.', 'Nach dem Herunterladen findest du das Bild in den Downloads deines Browsers.'],
  fr: ['Ta création est prête', 'Télécharger l’image', 'Partager', 'Retour à la création', 'Ce navigateur ne permet pas de partager des fichiers.', 'Échec du partage. Réessaie.', 'Après le téléchargement, consulte les téléchargements de ton navigateur.'],
}

export function DesignPreview({ file, locale, allowDownload, allowShare, onClose }: {
  file: File
  locale: Locale
  allowDownload: boolean
  allowShare: boolean
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [url, setUrl] = useState('')
  const [sharing, setSharing] = useState(false)
  const [notice, setNotice] = useState<4 | 5 | 6 | null>(null)
  const labels = copy[locale]

  useEffect(() => {
    const node = dialog.current!
    const src = URL.createObjectURL(file)
    setUrl(src)
    node.showModal()
    return () => {
      node.close()
      URL.revokeObjectURL(src)
    }
  }, [file])

  async function share() {
    if (!allowShare || sharing) return
    const payload = { files: [file] }
    setNotice(null)
    try {
      if (!navigator.share || !navigator.canShare?.(payload)) {
        setNotice(4)
        return
      }
      setSharing(true)
      await navigator.share(payload)
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) setNotice(5)
    } finally {
      setSharing(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="design-preview-title"
      onCancel={event => { event.preventDefault(); onClose() }}
      className="m-auto max-h-[94dvh] w-[92vw] max-w-md overflow-auto rounded-3xl bg-white p-4 text-center text-[#0f2135] shadow-2xl backdrop:bg-black/65">
      <h2 id="design-preview-title" className="mb-3 text-lg font-bold">{labels[0]}</h2>
      {url && (
        <div className="rounded-xl bg-stone-100 p-2">
          {/* A local PNG preview must stay on the guest device. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={file.name} className="mx-auto max-h-[51dvh] max-w-full object-contain" />
        </div>
      )}
      <div className="mt-4 flex flex-wrap justify-center gap-2 text-sm font-bold">
        {allowDownload && url && (
          <a href={url} download={file.name} onClick={() => setNotice(6)}
            className="flex min-h-11 grow items-center justify-center rounded-full bg-[#ffd244] px-4 py-3">{labels[1]}</a>
        )}
        {allowShare && (
          <button type="button" disabled={sharing} onClick={share}
            className="min-h-11 grow rounded-full bg-[#0f3d66] px-5 py-3 text-white disabled:opacity-60">{labels[2]}</button>
        )}
      </div>
      <p role="status" className="mt-2 text-sm">{notice && labels[notice]}</p>
      <button type="button" onClick={onClose} className="min-h-11 px-3 text-sm font-semibold underline underline-offset-4">
        {labels[3]}
      </button>
    </dialog>
  )
}
