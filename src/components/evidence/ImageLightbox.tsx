import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { buildTooltipProps, useTooltipHostMode } from '../../api/TooltipHostContext';
import { DEFAULT_INSPECTOR_ZOOM } from '../../core/noteInspector';
import { InspectorClose, useInspectorKeys, ZoomControls } from '../InspectorControls';

export interface ImageLightboxProps {
  src: string;
  alt: string;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({ src, alt, onClose }) => {
  const tooltipMode = useTooltipHostMode();
  const dialog = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const [zoom, setZoom] = useState(DEFAULT_INSPECTOR_ZOOM);
  const [aspect, setAspect] = useState(1);
  const enlarged = zoom > DEFAULT_INSPECTOR_ZOOM;
  const toggleLabel = enlarged ? 'Reset image zoom to 100%' : 'Zoom image to 175%';

  useInspectorKeys(dialog, setZoom, { onEscape: onClose });
  useLayoutEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom, aspect]);

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      className="sb-image-lightbox"
      data-image-lightbox
      style={{ '--sb-image-zoom': zoom, '--sb-image-aspect': aspect } as React.CSSProperties}
      onClick={e => {
        if (e.target === e.currentTarget || e.target === viewport.current) onClose();
      }}
    >
      <span className="sb-sr-only" id={labelId}>Image viewer · {alt}</span>
      <div ref={viewport} className="sb-image-viewport">
        <button
          type="button"
          className="sb-image-toggle"
          {...buildTooltipProps(tooltipMode, { ariaLabel: toggleLabel, title: toggleLabel })}
          aria-pressed={enlarged}
          onClick={() => setZoom(enlarged ? DEFAULT_INSPECTOR_ZOOM : 1.75)}
        >
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={({ currentTarget: image }) => {
              if (image.naturalHeight) setAspect(image.naturalWidth / image.naturalHeight);
            }}
          />
        </button>
      </div>
      <div className="sb-image-dock">
        <ZoomControls zoom={zoom} setZoom={setZoom} />
        <InspectorClose label="Close image lightbox" tooltipPosition="top" onClose={onClose} />
      </div>
    </div>
  );
};
