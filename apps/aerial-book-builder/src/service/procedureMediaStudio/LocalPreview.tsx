import { useLayoutEffect, useRef } from 'react';

// Only staged, memory-backed files. Revoke the preview immediately on removal, account change or exit.
export function LocalPreview({ file, alt }: { file: Blob; alt: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!.querySelector('img,video')!;
    const url = URL.createObjectURL(file);
    element.setAttribute('src', url);
    function pause() {
      if (document.hidden && element instanceof HTMLVideoElement) element.pause();
    }
    document.addEventListener('visibilitychange', pause);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      element.removeAttribute('src');
      if (element instanceof HTMLVideoElement) element.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <div ref={ref} className="capture-preview">
      {file.type.startsWith('video/') ? (
        <video
          aria-label={alt}
          controls
          playsInline
          preload="metadata"
          disableRemotePlayback
          disablePictureInPicture
          controlsList="nodownload noremoteplayback"
        />
      ) : (
        <img alt={alt} />
      )}
    </div>
  );
}
