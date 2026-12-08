import React, { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeftRight, Check, Crop, RotateCcw, X } from "lucide-react";

interface CropModalProps {
  filePath: string;
  onClose: () => void;
  onComplete: () => void;
}

type AspectRatio = "free" | "1:1" | "16:9" | "4:3" | "9:16" | "4:5" | "3:4";
type OutputMode = "hd" | "original";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CropModal: React.FC<CropModalProps> = ({ filePath, onClose, onComplete }) => {
  const [aspect, setAspect] = useState<AspectRatio>("free");
  const [outputMode, setOutputMode] = useState<OutputMode>("hd");
  const [isSaving, setIsSaving] = useState(false);
  const [imageBase64, setImageBase64] = useState<string | null>(null);

  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  const [baseImgSize, setBaseImgSize] = useState<{ w: number; h: number }>({ w: 100, h: 100 });
  const [box, setBox] = useState<Box>({ x: 50, y: 30, w: 200, h: 200 });

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const dragRef = useRef<{
    type: "move" | "tl" | "tr" | "bl" | "br" | "pan";
    startX: number;
    startY: number;
    startBox: Box;
    startPan: { x: number; y: number };
    frozenRatio: number | null;
  } | null>(null);

  const keysRef = useRef<{ shift: boolean; alt: boolean; space: boolean }>({
    shift: false,
    alt: false,
    space: false,
  });

  useEffect(() => {
    invoke<string>("load_image_base64", { path: filePath })
      .then((data) => setImageBase64(data))
      .catch((err) => console.error("Error al cargar imagen:", err));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") keysRef.current.shift = true;
      if (e.key === "Alt") keysRef.current.alt = true;
      if (e.code === "Space") {
        keysRef.current.space = true;
        setIsPanning(true);
      }
      if (e.key === "Escape") onClose();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") keysRef.current.shift = false;
      if (e.key === "Alt") keysRef.current.alt = false;
      if (e.code === "Space") {
        keysRef.current.space = false;
        setIsPanning(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [filePath, onClose]);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const nw = img.naturalWidth || 1;
    const nh = img.naturalHeight || 1;
    setNaturalSize({ w: nw, h: nh });

    const vp = viewportRef.current;
    const vpW = vp ? vp.clientWidth : 680;
    const vpH = vp ? vp.clientHeight : 380;

    const fitScale = Math.min((vpW * 0.9) / nw, (vpH * 0.9) / nh);
    const bw = Math.round(nw * fitScale);
    const bh = Math.round(nh * fitScale);
    setBaseImgSize({ w: bw, h: bh });

    applyAspect("free", vpW, vpH, bw, bh);
  };

  const getRatioValue = (r: AspectRatio): number | null => {
    switch (r) {
      case "1:1": return 1;
      case "16:9": return 16 / 9;
      case "4:3": return 4 / 3;
      case "9:16": return 9 / 16;
      case "4:5": return 4 / 5;
      case "3:4": return 3 / 4;
      default: return null;
    }
  };

  const applyAspect = (
    targetAspect: AspectRatio,
    optVpW?: number,
    optVpH?: number,
    optBaseW?: number,
    optBaseH?: number
  ) => {
    setAspect(targetAspect);

    const vp = viewportRef.current;
    const vpW = optVpW ?? (vp ? vp.clientWidth : 680);
    const vpH = optVpH ?? (vp ? vp.clientHeight : 380);
    const bw = optBaseW ?? baseImgSize.w;
    const bh = optBaseH ?? baseImgSize.h;

    const ratio = getRatioValue(targetAspect);

    let newW = bw * 0.85;
    let newH = bh * 0.85;

    if (ratio) {
      if (ratio >= 1) {
        newW = Math.min(vpW * 0.8, vpH * 0.8 * ratio);
        newH = newW / ratio;
      } else {
        newH = Math.min(vpH * 0.85, (vpW * 0.8) / ratio);
        newW = newH * ratio;
      }
    }

    setBox({
      x: (vpW - newW) / 2,
      y: (vpH - newH) / 2,
      w: Math.round(newW),
      h: Math.round(newH),
    });
  };

  const handleFlipOrientation = () => {
    let next: AspectRatio = aspect;
    if (aspect === "16:9") next = "9:16";
    else if (aspect === "9:16") next = "16:9";
    else if (aspect === "4:3") next = "3:4";
    else if (aspect === "3:4") next = "4:3";
    else {
      const vp = viewportRef.current;
      const vpW = vp ? vp.clientWidth : 680;
      const vpH = vp ? vp.clientHeight : 380;
      const newW = Math.min(box.h, vpW);
      const newH = Math.min(box.w, vpH);
      setBox({
        x: Math.max(0, (vpW - newW) / 2),
        y: Math.max(0, (vpH - newH) / 2),
        w: newW,
        h: newH,
      });
      return;
    }
    applyAspect(next);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.88;

    setZoom((prevZoom) => {
      const nextZoom = Math.min(Math.max(prevZoom * factor, 1), 6);
      if (nextZoom === 1) {
        setPan({ x: 0, y: 0 });
        return 1;
      }

      if (viewportRef.current) {
        const rect = viewportRef.current.getBoundingClientRect();
        const cursorX = e.clientX - rect.left - rect.width / 2;
        const cursorY = e.clientY - rect.top - rect.height / 2;
        const ratio = nextZoom / prevZoom;

        setPan((prevPan) => ({
          x: cursorX + (prevPan.x - cursorX) * ratio,
          y: cursorY + (prevPan.y - cursorY) * ratio,
        }));
      }

      return nextZoom;
    });
  };

  const handleViewportMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1 || e.button === 2 || keysRef.current.space) {
      e.preventDefault();
      dragRef.current = {
        type: "pan",
        startX: e.clientX,
        startY: e.clientY,
        startBox: { ...box },
        startPan: { ...pan },
        frozenRatio: null,
      };

      const onMouseMove = (moveEvent: MouseEvent) => {
        if (!dragRef.current || dragRef.current.type !== "pan") return;
        setPan({
          x: dragRef.current.startPan.x + (moveEvent.clientX - dragRef.current.startX),
          y: dragRef.current.startPan.y + (moveEvent.clientY - dragRef.current.startY),
        });
      };

      const onMouseUp = () => {
        dragRef.current = null;
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    }
  };

  const handleCropMouseDown = (
    e: React.MouseEvent,
    type: "move" | "tl" | "tr" | "bl" | "br"
  ) => {
    e.stopPropagation();
    e.preventDefault();

    const vp = viewportRef.current;
    const vpW = vp ? vp.clientWidth : 680;
    const vpH = vp ? vp.clientHeight : 380;

    const currentRatio = box.w / box.h;

    dragRef.current = {
      type,
      startX: e.clientX,
      startY: e.clientY,
      startBox: { ...box },
      startPan: { ...pan },
      frozenRatio: currentRatio,
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!dragRef.current) return;
      const { type, startX, startY, startBox, frozenRatio } = dragRef.current;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      const isShift = moveEvent.shiftKey || keysRef.current.shift;
      const isAlt = moveEvent.altKey || keysRef.current.alt;

      if (type === "move") {
        let newX = Math.max(0, Math.min(startBox.x + dx, vpW - startBox.w));
        let newY = Math.max(0, Math.min(startBox.y + dy, vpH - startBox.h));
        setBox((prev) => ({ ...prev, x: newX, y: newY }));
        return;
      }

      let activeRatio = getRatioValue(aspect);
      if (aspect === "free" && isShift && frozenRatio) {
        activeRatio = frozenRatio;
      }

      let newW = startBox.w;
      let newH = startBox.h;
      let newX = startBox.x;
      let newY = startBox.y;

      if (type === "br") {
        newW = Math.max(40, startBox.w + (isAlt ? dx * 2 : dx));
        newH = activeRatio ? newW / activeRatio : Math.max(40, startBox.h + (isAlt ? dy * 2 : dy));
        if (activeRatio && Math.abs(dy) > Math.abs(dx)) {
          newH = Math.max(40, startBox.h + (isAlt ? dy * 2 : dy));
          newW = newH * activeRatio;
        }
      } else if (type === "bl") {
        newW = Math.max(40, startBox.w - (isAlt ? dx * 2 : dx));
        newH = activeRatio ? newW / activeRatio : Math.max(40, startBox.h + (isAlt ? dy * 2 : dy));
      } else if (type === "tr") {
        newW = Math.max(40, startBox.w + (isAlt ? dx * 2 : dx));
        newH = activeRatio ? newW / activeRatio : Math.max(40, startBox.h - (isAlt ? dy * 2 : dy));
      } else if (type === "tl") {
        newW = Math.max(40, startBox.w - (isAlt ? dx * 2 : dx));
        newH = activeRatio ? newW / activeRatio : Math.max(40, startBox.h - (isAlt ? dy * 2 : dy));
      }

      if (isAlt) {
        const cx = startBox.x + startBox.w / 2;
        const cy = startBox.y + startBox.h / 2;
        newX = cx - newW / 2;
        newY = cy - newH / 2;
      } else {
        if (type === "tl" || type === "bl") newX = startBox.x + (startBox.w - newW);
        if (type === "tl" || type === "tr") newY = startBox.y + (startBox.h - newH);
      }

      if (newX < 0) {
        newW += newX;
        newX = 0;
        if (activeRatio) newH = newW / activeRatio;
      }
      if (newY < 0) {
        newH += newY;
        newY = 0;
        if (activeRatio) newW = newH * activeRatio;
      }
      if (newX + newW > vpW) {
        newW = vpW - newX;
        if (activeRatio) newH = newW / activeRatio;
      }
      if (newY + newH > vpH) {
        newH = vpH - newY;
        if (activeRatio) newW = newH * activeRatio;
      }

      setBox({
        x: Math.max(0, Math.round(newX)),
        y: Math.max(0, Math.round(newY)),
        w: Math.max(40, Math.round(newW)),
        h: Math.max(40, Math.round(newH)),
      });
    };

    const handleMouseUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const handleSave = async () => {
    if (!naturalSize.w || !baseImgSize.w) return;
    setIsSaving(true);

    const vp = viewportRef.current;
    const vpW = vp ? vp.clientWidth : 680;
    const vpH = vp ? vp.clientHeight : 380;

    const curImgW = baseImgSize.w * zoom;
    const curImgH = baseImgSize.h * zoom;

    const imgLeft = (vpW - curImgW) / 2 + pan.x;
    const imgTop = (vpH - curImgH) / 2 + pan.y;

    const scaleToNatural = naturalSize.w / curImgW;

    const rawX = (box.x - imgLeft) * scaleToNatural;
    const rawY = (box.y - imgTop) * scaleToNatural;
    const rawW = box.w * scaleToNatural;
    const rawH = box.h * scaleToNatural;

    const realX = Math.max(0, Math.min(naturalSize.w - 1, Math.round(rawX)));
    const realY = Math.max(0, Math.min(naturalSize.h - 1, Math.round(rawY)));
    const realW = Math.max(1, Math.min(naturalSize.w - realX, Math.round(rawW)));
    const realH = Math.max(1, Math.min(naturalSize.h - realY, Math.round(rawH)));

    // Determinar resolución destino si el Modo HD está activo
    let targetW: number | null = null;
    let targetH: number | null = null;

    if (outputMode === "hd") {
      if (aspect === "16:9") {
        targetW = naturalSize.w >= 2560 ? 2560 : 1920;
        targetH = Math.round(targetW / (16 / 9));
      } else if (aspect === "9:16") {
        targetH = 1920;
        targetW = 1080;
      } else if (aspect === "1:1") {
        targetW = Math.min(Math.max(naturalSize.w, naturalSize.h), 1440);
        targetH = targetW;
      } else if (aspect === "4:5") {
        targetW = 1080;
        targetH = 1350;
      } else if (aspect === "4:3") {
        targetW = 1600;
        targetH = 1200;
      } else if (aspect === "3:4") {
        targetW = 1200;
        targetH = 1600;
      } else {
        // En modo libre respetamos las dimensiones nativas
        targetW = null;
        targetH = null;
      }
    }

    try {
      await invoke("crop_image", {
        inputPath: filePath,
        x: realX,
        y: realY,
        width: realW,
        height: realH,
        targetWidth: targetW,
        targetHeight: targetH,
      });
      onComplete();
    } catch (err) {
      console.error("Error al recortar:", err);
      setIsSaving(false);
    }
  };

  const fileName = filePath.split(/[\\/]/).pop() || "Imagen";

  const curImgW = baseImgSize.w * zoom;
  const scaleToNatural = curImgW > 0 ? naturalSize.w / curImgW : 1;
  const liveCropW = Math.max(1, Math.min(naturalSize.w, Math.round(box.w * scaleToNatural)));
  const liveCropH = Math.max(1, Math.min(naturalSize.h, Math.round(box.h * scaleToNatural)));

  return (
    <div onContextMenu={(e) => e.preventDefault()} className="crop-shell">
      {/* Barra Superior */}
      <div className="crop-topbar">
        <div className="crop-title-group">
          <span className="crop-brand-badge" aria-hidden="true">
            <Crop size={14} strokeWidth={2.1} />
          </span>
          <span className="crop-title-text">RECORTAR</span>

          {imageBase64 && (
            <span className="crop-dim-pill tabular-nums" title="Dimensiones actuales del recorte">
              {liveCropW} × {liveCropH} px
            </span>
          )}

          {zoom > 1 && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="crop-zoom-btn tabular-nums"
              title="Restablecer zoom"
              aria-label="Restablecer zoom"
            >
              <span>{Math.round(zoom * 100)}%</span>
              <RotateCcw size={11} strokeWidth={2.2} />
            </button>
          )}
        </div>

        {/* Grupos de Aspect Ratio */}
        <div className="crop-controls-row">
          <div className="crop-segment-group" role="group" aria-label="Proporción libre y cuadrada">
            {(["free", "1:1"] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => applyAspect(r)}
                className={`crop-pill-btn ${aspect === r ? "active" : ""}`}
              >
                {r === "free" ? "Libre" : r}
              </button>
            ))}
          </div>

          <div className="crop-segment-group" role="group" aria-label="Proporciones horizontales">
            {(["16:9", "4:3"] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => applyAspect(r)}
                className={`crop-pill-btn ${aspect === r ? "active" : ""}`}
              >
                {r}
              </button>
            ))}
          </div>

          <div
            className="crop-segment-group portrait-group"
            role="group"
            aria-label="Proporciones verticales"
          >
            {(["9:16", "4:5", "3:4"] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => applyAspect(r)}
                className={`crop-pill-btn ${aspect === r ? "active" : ""}`}
              >
                {r}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleFlipOrientation}
            title="Invertir orientación (Horizontal / Vertical)"
            aria-label="Invertir orientación"
            className="crop-icon-btn"
          >
            <ArrowLeftRight size={14} strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Visor */}
      <div
        ref={viewportRef}
        onWheel={handleWheel}
        onMouseDown={handleViewportMouseDown}
        className="crop-viewport"
        style={{ cursor: isPanning ? "grab" : "default" }}
      >
        {imageBase64 ? (
          <>
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
              }}
            >
              <div
                style={{
                  width: `${baseImgSize.w}px`,
                  height: `${baseImgSize.h}px`,
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transformOrigin: "center center",
                  transition: dragRef.current ? "none" : "transform 0.06s ease-out",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <img
                  ref={imgRef}
                  src={imageBase64}
                  alt={`Vista previa de ${fileName}`}
                  onLoad={handleImageLoad}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                  }}
                />
              </div>
            </div>

            <div
              onMouseDown={(e) => handleCropMouseDown(e, "move")}
              className="crop-box"
              style={{
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.w}px`,
                height: `${box.h}px`,
                cursor: isPanning ? "grab" : "move",
              }}
            >
              <div className="crop-thirds-grid">
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)", borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)", borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)", borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)", borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderBottom: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div style={{ borderRight: "1px dashed rgba(224, 242, 254, 0.7)" }} />
                <div />
              </div>

              <div onMouseDown={(e) => handleCropMouseDown(e, "tl")} className="crop-corner crop-corner-tl">
                <span className="crop-corner-mark" />
              </div>
              <div onMouseDown={(e) => handleCropMouseDown(e, "tr")} className="crop-corner crop-corner-tr">
                <span className="crop-corner-mark" />
              </div>
              <div onMouseDown={(e) => handleCropMouseDown(e, "bl")} className="crop-corner crop-corner-bl">
                <span className="crop-corner-mark" />
              </div>
              <div onMouseDown={(e) => handleCropMouseDown(e, "br")} className="crop-corner crop-corner-br">
                <span className="crop-corner-mark" />
              </div>
            </div>

            <div className="crop-hint-pill">
              Rueda: zoom · Espacio / Clic der.: mover · Esc: cerrar
            </div>
          </>
        ) : (
          <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Cargando imagen...</span>
          </div>
        )}
      </div>

      {/* Barra Inferior con Toggle HD y Botón de Guardado */}
      <div className="crop-footer">
        <div className="crop-footer-left">
          <div className="crop-segment-group" role="group" aria-label="Modo de salida">
            <button
              type="button"
              onClick={() => setOutputMode("hd")}
              className={`crop-pill-btn ${outputMode === "hd" ? "active" : ""}`}
              title="Escala el recorte a resolución estándar limpia (1080p / 2K) usando Lanczos3"
            >
              HD Estándar
            </button>
            <button
              type="button"
              onClick={() => setOutputMode("original")}
              className={`crop-pill-btn ${outputMode === "original" ? "active" : ""}`}
              title="Guarda los píxeles reales exactos que abarca el recorte"
            >
              Píxeles 1:1
            </button>
          </div>

          <span className="crop-filename" title={fileName}>
            {fileName}
          </span>
        </div>

        <div className="crop-actions-row">
          <button type="button" onClick={onClose} className="crop-btn-ghost">
            <X size={13} strokeWidth={2.2} />
            <span>Cancelar</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving || !imageBase64}
            className="crop-btn-primary"
          >
            <Check size={14} strokeWidth={2.4} />
            <span>{isSaving ? "Guardando..." : "Guardar Recorte"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};