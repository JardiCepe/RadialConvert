import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  AudioLines,
  Check,
  Clapperboard,
  Crop,
  FileText,
  FileType,
  Film,
  Image as ImageIcon,
  Images,
  Layers,
  Minimize2,
  X,
  type LucideIcon,
} from "lucide-react";
import { CropModal } from "./CropModal";
import "./App.css";

interface SectorItem {
  id: string;
  label: string;
}

type ProcessStatus = "idle" | "processing" | "success" | "error";

const IMAGE_SLICES: SectorItem[] = [
  { id: "webp", label: "WEBP" },
  { id: "png", label: "PNG" },
  { id: "jpg", label: "JPG" },
  { id: "pdf", label: "A PDF" },
  { id: "compress_img", label: "COMPRIMIR" },
  { id: "crop", label: "RECORTAR" },
];

const MULTI_IMAGE_SLICES: SectorItem[] = [
  { id: "merge_pdf", label: "UNIR A PDF" },
  { id: "batch_jpg", label: "LOTE JPG" },
  { id: "batch_png", label: "LOTE PNG" },
  { id: "batch_compress_img", label: "COMPRIMIR" },
];

const PDF_SLICES: SectorItem[] = [
  { id: "docx", label: "A DOCX" },
  { id: "png", label: "A PNG" },
  { id: "extract_images", label: "EXTRAER" },
  { id: "txt", label: "A TXT" },
  { id: "compress_pdf", label: "COMPRIMIR" },
];

const VIDEO_SLICES: SectorItem[] = [
  { id: "video_to_gif", label: "A GIF" },
  { id: "video_to_mp3", label: "A MP3" },
  { id: "video_compress", label: "COMPRIMIR" },
  { id: "video_to_mp4", label: "A MP4" },
];

const MULTI_VIDEO_SLICES: SectorItem[] = [
  { id: "batch_video_mp4", label: "LOTE MP4" },
  { id: "batch_video_mp3", label: "A MP3" },
  { id: "batch_video_compress", label: "COMPRIMIR" },
];

const AUDIO_SLICES: SectorItem[] = [
  { id: "audio_to_mp3", label: "A MP3" },
  { id: "audio_to_wav", label: "A WAV" },
  { id: "audio_to_m4a", label: "A M4A" },
  { id: "audio_compress", label: "COMPRIMIR" },
];

const MULTI_AUDIO_SLICES: SectorItem[] = [
  { id: "batch_audio_mp3", label: "LOTE MP3" },
  { id: "batch_audio_wav", label: "LOTE WAV" },
  { id: "batch_audio_compress", label: "COMPRIMIR" },
];

const DOCX_SLICES: SectorItem[] = [
  { id: "docx_to_pdf", label: "A PDF" },
  { id: "docx_to_txt", label: "A TXT" },
  { id: "docx_compress", label: "COMPRIMIR" },
];

const DEFAULT_SLICES: SectorItem[] = [
  { id: "pdf", label: "PDF" },
  { id: "docx", label: "DOCX" },
  { id: "jpg", label: "JPG" },
  { id: "webp", label: "WEBP" },
  { id: "png", label: "PNG" },
  { id: "compress", label: "COMPRIMIR" },
];

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".avif", ".heic", ".bmp", ".tiff"];
const VIDEO_EXTS = [".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v"];
const AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".wma"];

function hasExtension(path: string, list: string[]): boolean {
  const lower = path.toLowerCase();
  return list.some((ext) => lower.endsWith(ext));
}

function resolveContextSlices(paths: string[]): SectorItem[] {
  if (!paths || paths.length === 0) return DEFAULT_SLICES;

  if (paths.length > 1) {
    if (paths.every((p) => hasExtension(p, IMAGE_EXTS))) return MULTI_IMAGE_SLICES;
    if (paths.every((p) => hasExtension(p, VIDEO_EXTS))) return MULTI_VIDEO_SLICES;
    if (paths.every((p) => hasExtension(p, AUDIO_EXTS))) return MULTI_AUDIO_SLICES;
    return DEFAULT_SLICES;
  }

  const single = paths[0].toLowerCase();
  if (hasExtension(single, IMAGE_EXTS)) return IMAGE_SLICES;
  if (hasExtension(single, VIDEO_EXTS)) return VIDEO_SLICES;
  if (hasExtension(single, AUDIO_EXTS)) return AUDIO_SLICES;
  if (single.endsWith(".pdf")) return PDF_SLICES;
  if (single.endsWith(".docx") || single.endsWith(".doc")) return DOCX_SLICES;

  return DEFAULT_SLICES;
}

function getSliceIcon(id: string): LucideIcon {
  switch (id) {
    case "crop":
      return Crop;
    case "compress":
    case "compress_img":
    case "batch_compress_img":
    case "compress_pdf":
    case "video_compress":
    case "batch_video_compress":
    case "audio_compress":
    case "batch_audio_compress":
    case "docx_compress":
      return Minimize2;
    case "merge_pdf":
    case "extract_images":
      return Images;
    case "pdf":
    case "docx_to_pdf":
      return FileText;
    case "docx":
    case "docx_to_txt":
    case "txt":
      return FileType;
    case "video_to_gif":
      return Clapperboard;
    case "video_to_mp4":
    case "batch_video_mp4":
      return Film;
    case "video_to_mp3":
    case "batch_video_mp3":
    case "audio_to_mp3":
    case "batch_audio_mp3":
    case "audio_to_wav":
    case "batch_audio_wav":
    case "audio_to_m4a":
      return AudioLines;
    default:
      return ImageIcon;
  }
}

function describeParallelArcSector(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startAngleDeg: number,
  endAngleDeg: number,
  gapPx: number
): string {
  const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;

  const halfGap = gapPx / 2;
  const deltaInner = (Math.asin(Math.min(halfGap / rInner, 1)) * 180) / Math.PI;
  const deltaOuter = (Math.asin(Math.min(halfGap / rOuter, 1)) * 180) / Math.PI;

  const actualStartOuter = startAngleDeg + deltaOuter;
  const actualEndOuter = endAngleDeg - deltaOuter;
  const actualStartInner = startAngleDeg + deltaInner;
  const actualEndInner = endAngleDeg - deltaInner;

  const sOuterRad = toRad(actualStartOuter);
  const eOuterRad = toRad(actualEndOuter);
  const sInnerRad = toRad(actualStartInner);
  const eInnerRad = toRad(actualEndInner);

  const x1 = cx + rOuter * Math.cos(sOuterRad);
  const y1 = cy + rOuter * Math.sin(sOuterRad);
  const x2 = cx + rOuter * Math.cos(eOuterRad);
  const y2 = cy + rOuter * Math.sin(eOuterRad);

  const x3 = cx + rInner * Math.cos(eInnerRad);
  const y3 = cy + rInner * Math.sin(eInnerRad);
  const x4 = cx + rInner * Math.cos(sInnerRad);
  const y4 = cy + rInner * Math.sin(sInnerRad);

  const largeArcOuter = actualEndOuter - actualStartOuter <= 180 ? 0 : 1;
  const largeArcInner = actualEndInner - actualStartInner <= 180 ? 0 : 1;

  return [
    `M ${x1} ${y1}`,
    `A ${rOuter} ${rOuter} 0 ${largeArcOuter} 1 ${x2} ${y2}`,
    `L ${x3} ${y3}`,
    `A ${rInner} ${rInner} 0 ${largeArcInner} 0 ${x4} ${y4}`,
    "Z",
  ].join(" ");
}

function describeArcLine(
  cx: number,
  cy: number,
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number
): string {
  const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const s = toRad(startAngleDeg);
  const e = toRad(endAngleDeg);
  const x1 = cx + radius * Math.cos(s);
  const y1 = cy + radius * Math.sin(s);
  const x2 = cx + radius * Math.cos(e);
  const y2 = cy + radius * Math.sin(e);
  const largeArc = endAngleDeg - startAngleDeg <= 180 ? 0 : 1;
  return `M ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`;
}

export default function App() {
  const [isVisible, setIsVisible] = useState(false);
  const [activeSlice, setActiveSlice] = useState<string | null>(null);
  const [cursorAngle, setCursorAngle] = useState<number | null>(null);
  const [currentSlices, setCurrentSlices] = useState<SectorItem[]>(DEFAULT_SLICES);
  const [itemCount, setItemCount] = useState<number>(0);
  const [status, setStatus] = useState<ProcessStatus>("idle");
  const [croppingPath, setCroppingPath] = useState<string | null>(null);

  const slicesRef = useRef<SectorItem[]>(DEFAULT_SLICES);
  slicesRef.current = currentSlices;

  const activeSliceRef = useRef<string | null>(null);
  const isDroppingRef = useRef(false);
  const statusRef = useRef<ProcessStatus>("idle");
  statusRef.current = status;
  const croppingPathRef = useRef<string | null>(null);
  croppingPathRef.current = croppingPath;

  const size = 280;
  const center = size / 2;
  const rHousing = 139;
  const rCore = 42;
  const rInner = 49;
  const rOuter = 124;
  const parallelGap = 5;

  const updateActiveSlice = (id: string | null) => {
    activeSliceRef.current = id;
    setActiveSlice(id);
  };

  const hideWindow = async () => {
    setIsVisible(false);
    updateActiveSlice(null);
    setCursorAngle(null);
    setCurrentSlices(DEFAULT_SLICES);
    setItemCount(0);
    setStatus("idle");
    setCroppingPath(null);

    await invoke("set_window_mode", { mode: "wheel" }).catch(() => {});

    setTimeout(async () => {
      try {
        await getCurrentWindow().hide();
      } catch (err) {
        console.error("Error al ocultar ventana:", err);
      }
    }, 180);
  };

  const openCropModal = async (filePath: string) => {
    isDroppingRef.current = true;
    setCroppingPath(filePath);
    await invoke("set_window_mode", { mode: "modal" });
  };

  useEffect(() => {
    let unlistenDragDrop: (() => void) | undefined;
    let unlistenDetected: (() => void) | undefined;
    let unlistenReleased: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;

    const setupListeners = async () => {
      const appWindow = getCurrentWindow();

      unlistenDetected = await listen("drag-detected", () => {
        if (croppingPathRef.current) return;
        isDroppingRef.current = false;
        setStatus("idle");
        setIsVisible(true);
      });

      unlistenReleased = await listen("drag-released", () => {
        if (croppingPathRef.current) return;
        setTimeout(() => {
          if (!isDroppingRef.current && statusRef.current === "idle" && !croppingPathRef.current) {
            hideWindow();
          }
        }, 200);
      });

      unlistenStatus = await listen<string>("process-status", (event) => {
        const result = event.payload;
        if (result === "processing") {
          setStatus("processing");
        } else if (result === "success") {
          setStatus("success");
          setTimeout(() => {
            hideWindow();
          }, 850);
        } else {
          setStatus("error");
          setTimeout(() => {
            hideWindow();
          }, 1100);
        }
      });

      unlistenDragDrop = await appWindow.onDragDropEvent((event) => {
        if (croppingPathRef.current) return;
        const payload = event.payload;

        if (payload.type === "enter") {
          setIsVisible(true);
          const paths = payload.paths || [];
          setItemCount(paths.length);
          const nextSlices = resolveContextSlices(paths);
          slicesRef.current = nextSlices;
          setCurrentSlices(nextSlices);
        } else if (payload.type === "over") {
          if (statusRef.current !== "idle") return;

          const dpr = window.devicePixelRatio || 1;
          const centerX = window.innerWidth / 2;
          const centerY = window.innerHeight / 2;
          const dx = payload.position.x / dpr - centerX;
          const dy = payload.position.y / dpr - centerY;
          const dist = Math.sqrt(dx * dx + dy * dy);

          let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
          if (angle < 0) angle += 360;
          setCursorAngle(angle);

          if (dist >= rInner && dist <= rOuter + 24) {
            const sliceAngle = 360 / slicesRef.current.length;
            const sliceIdx = Math.floor(angle / sliceAngle);
            const targetSlice = slicesRef.current[sliceIdx];
            if (targetSlice) {
              updateActiveSlice(targetSlice.id);
            }
          } else {
            updateActiveSlice(null);
          }
        } else if (payload.type === "drop") {
          const droppedPaths = payload.paths || [];

          const dpr = window.devicePixelRatio || 1;
          const centerX = window.innerWidth / 2;
          const centerY = window.innerHeight / 2;
          const dx = payload.position.x / dpr - centerX;
          const dy = payload.position.y / dpr - centerY;
          let calculatedAction = activeSliceRef.current;

          let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
          if (angle < 0) angle += 360;
          const sliceAngle = 360 / slicesRef.current.length;
          const sliceIdx = Math.floor(angle / sliceAngle);

          if (slicesRef.current[sliceIdx]) {
            calculatedAction = slicesRef.current[sliceIdx].id;
          }

          if (calculatedAction === "crop" && droppedPaths.length > 0) {
            openCropModal(droppedPaths[0]);
          } else if (calculatedAction && droppedPaths.length > 0) {
            isDroppingRef.current = true;
            setStatus("processing");
            invoke<string>("process_files", {
              action: calculatedAction,
              paths: droppedPaths,
            }).catch((err) => {
              console.error("Error al invocar Rust IPC:", err);
              setStatus("error");
              setTimeout(hideWindow, 1000);
            });
          } else {
            hideWindow();
          }
        } else if (payload.type === "leave") {
          setCursorAngle(null);
          if (statusRef.current === "idle" && !croppingPathRef.current) {
            hideWindow();
          }
        }
      });
    };

    setupListeners();

    return () => {
      if (unlistenDragDrop) unlistenDragDrop();
      if (unlistenDetected) unlistenDetected();
      if (unlistenReleased) unlistenReleased();
      if (unlistenStatus) unlistenStatus();
    };
  }, []);

  const totalSlices = currentSlices.length;
  const sliceDegree = 360 / totalSlices;

  const getFontSize = (label: string) => {
    if (label.length > 9) return "8.2";
    if (label.length > 6) return "9";
    return "10";
  };

  if (croppingPath) {
    return (
      <div className="crop-modal-frame">
        <CropModal
          filePath={croppingPath}
          onClose={hideWindow}
          onComplete={hideWindow}
        />
      </div>
    );
  }

  const activeSliceObj = currentSlices.find((s) => s.id === activeSlice) || null;
  const ActiveSliceIcon = activeSliceObj ? getSliceIcon(activeSliceObj.id) : Layers;

  const tickIndices = Array.from({ length: 24 }, (_, idx) => idx);
  const specularArcPath = describeArcLine(center, center, rHousing - 1.5, -28, 28);

  return (
    <div className="arctic-viewport">
      <AnimatePresence>
        {isVisible && (
          <motion.div
            initial={{ scale: 0.22, opacity: 0, rotate: -14 }}
            animate={{ scale: 1, opacity: 1, rotate: 0 }}
            exit={{
              scale: 0.22,
              opacity: 0,
              rotate: 8,
              transition: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
            }}
            transition={{ type: "spring", stiffness: 440, damping: 28 }}
            className="arctic-wheel-shell"
          >
            <svg
              width={size}
              height={size}
              viewBox={`0 0 ${size} ${size}`}
              className="arctic-wheel-svg"
            >
              <defs>
                <radialGradient id="arctic-housing" cx="35%" cy="28%" r="72%">
                  <stop offset="0%" stopColor="rgba(24, 42, 68, 0.56)" />
                  <stop offset="65%" stopColor="rgba(12, 20, 34, 0.62)" />
                  <stop offset="100%" stopColor="rgba(7, 13, 24, 0.72)" />
                </radialGradient>

                <linearGradient id="arctic-bezel" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="rgba(224, 242, 254, 0.45)" />
                  <stop offset="45%" stopColor="rgba(125, 211, 252, 0.18)" />
                  <stop offset="100%" stopColor="rgba(56, 189, 248, 0.28)" />
                </linearGradient>

                <linearGradient id="cursor-specular" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="rgba(125, 211, 252, 0)" />
                  <stop offset="50%" stopColor="rgba(224, 242, 254, 0.92)" />
                  <stop offset="100%" stopColor="rgba(125, 211, 252, 0)" />
                </linearGradient>

                <linearGradient id="slice-arctic-idle" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="rgba(24, 40, 62, 0.62)" />
                  <stop offset="100%" stopColor="rgba(10, 18, 30, 0.74)" />
                </linearGradient>

                <linearGradient id="slice-arctic-active" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="rgba(56, 189, 248, 0.92)" />
                  <stop offset="52%" stopColor="rgba(2, 132, 199, 0.94)" />
                  <stop offset="100%" stopColor="rgba(3, 105, 161, 0.96)" />
                </linearGradient>

                <radialGradient id="core-arctic-idle" cx="35%" cy="30%" r="70%">
                  <stop offset="0%" stopColor="rgba(30, 48, 74, 0.92)" />
                  <stop offset="100%" stopColor="rgba(9, 15, 26, 0.96)" />
                </radialGradient>

                <radialGradient id="core-arctic-active" cx="35%" cy="30%" r="70%">
                  <stop offset="0%" stopColor="rgba(14, 116, 144, 0.95)" />
                  <stop offset="100%" stopColor="rgba(8, 47, 73, 0.98)" />
                </radialGradient>

                <radialGradient id="core-arctic-success" cx="35%" cy="30%" r="70%">
                  <stop offset="0%" stopColor="#10B981" />
                  <stop offset="100%" stopColor="#047857" />
                </radialGradient>

                <radialGradient id="core-arctic-error" cx="35%" cy="30%" r="70%">
                  <stop offset="0%" stopColor="#F43F5E" />
                  <stop offset="100%" stopColor="#9F1239" />
                </radialGradient>

                <filter id="glow-arctic" x="-25%" y="-25%" width="150%" height="150%">
                  <feDropShadow
                    dx="0"
                    dy="4"
                    stdDeviation="6"
                    floodColor="#38BDF8"
                    floodOpacity="0.45"
                  />
                </filter>

                <filter id="glow-success" x="-30%" y="-30%" width="160%" height="160%">
                  <feDropShadow
                    dx="0"
                    dy="3"
                    stdDeviation="6"
                    floodColor="#34D399"
                    floodOpacity="0.55"
                  />
                </filter>
              </defs>

              {/* Circular frosted glass housing aligned with Hyprland rounding */}
              <circle
                cx={center}
                cy={center}
                r={rHousing}
                fill="url(#arctic-housing)"
                stroke="url(#arctic-bezel)"
                strokeWidth={1.2}
              />

              {/* Subtle precision dial tick marks */}
              <g pointerEvents="none">
                {tickIndices.map((idx) => {
                  const deg = idx * 15;
                  const rad = ((deg - 90) * Math.PI) / 180;
                  const rA = rInner - 5;
                  const rB = idx % 2 === 0 ? rInner - 1.8 : rInner - 3;
                  return (
                    <line
                      key={idx}
                      x1={center + rA * Math.cos(rad)}
                      y1={center + rA * Math.sin(rad)}
                      x2={center + rB * Math.cos(rad)}
                      y2={center + rB * Math.sin(rad)}
                      stroke={
                        idx % 2 === 0
                          ? "rgba(186, 230, 253, 0.24)"
                          : "rgba(186, 230, 253, 0.12)"
                      }
                      strokeWidth={idx % 2 === 0 ? 1.2 : 0.8}
                      strokeLinecap="round"
                    />
                  );
                })}
              </g>

              {/* Directional cursor-tracking glass specular highlight */}
              {cursorAngle !== null && status === "idle" && (
                <path
                  d={specularArcPath}
                  fill="none"
                  stroke="url(#cursor-specular)"
                  strokeWidth={2.4}
                  strokeLinecap="round"
                  transform={`rotate(${cursorAngle} ${center} ${center})`}
                  pointerEvents="none"
                />
              )}

              {/* Translucent Arctic Glass Sectors */}
              <AnimatePresence>
                {status === "idle" &&
                  currentSlices.map((slice, i) => {
                    const startAngle = i * sliceDegree;
                    const endAngle = (i + 1) * sliceDegree;
                    const isSelected = activeSlice === slice.id;
                    const SliceIcon = getSliceIcon(slice.id);

                    const midAngleDeg = (startAngle + endAngle) / 2;
                    const midAngleRad = ((midAngleDeg - 90) * Math.PI) / 180;
                    const contentRadius = (rInner + rOuter) / 2 + (isSelected ? 2 : 0);
                    const contentX = center + contentRadius * Math.cos(midAngleRad);
                    const contentY = center + contentRadius * Math.sin(midAngleRad);

                    const pathD = describeParallelArcSector(
                      center,
                      center,
                      rInner,
                      isSelected ? rOuter + 5 : rOuter,
                      startAngle,
                      endAngle,
                      parallelGap
                    );

                    return (
                      <motion.g
                        key={slice.id}
                        initial={{ opacity: 0, scale: 0.92 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.14 } }}
                        style={{ transformOrigin: `${center}px ${center}px` }}
                      >
                        <motion.path
                          d={pathD}
                          fill={isSelected ? "url(#slice-arctic-active)" : "url(#slice-arctic-idle)"}
                          stroke={isSelected ? "#E0F2FE" : "rgba(186, 230, 253, 0.18)"}
                          strokeWidth={isSelected ? 1.5 : 1}
                          strokeLinejoin="round"
                          filter={isSelected ? "url(#glow-arctic)" : "none"}
                          animate={{ scale: isSelected ? 1.025 : 1 }}
                          transition={{ type: "spring", stiffness: 460, damping: 28 }}
                          style={{ transformOrigin: `${center}px ${center}px` }}
                        />

                        <SliceIcon
                          x={contentX - 7.5}
                          y={contentY - 12}
                          width={15}
                          height={15}
                          strokeWidth={1.9}
                          color={isSelected ? "#F0F9FF" : "#BAE6FD"}
                          pointerEvents="none"
                        />

                        <text
                          x={contentX}
                          y={contentY + 10}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="#F0F9FF"
                          fontSize={getFontSize(slice.label)}
                          fontWeight="700"
                          letterSpacing="0.04em"
                          pointerEvents="none"
                          style={{
                            textShadow: isSelected
                              ? "0 1px 4px rgba(4, 19, 32, 0.65)"
                              : "0 1px 2px rgba(2, 6, 18, 0.7)",
                          }}
                        >
                          {slice.label}
                        </text>
                      </motion.g>
                    );
                  })}
              </AnimatePresence>

              {/* Processing dual counter-rotating orbital arcs */}
              {status === "processing" && (
                <g pointerEvents="none">
                  <motion.circle
                    cx={center}
                    cy={center}
                    r={rCore + 6}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth={2.5}
                    strokeDasharray="34 18"
                    strokeLinecap="round"
                    animate={{ rotate: 360 }}
                    transition={{ repeat: Infinity, duration: 0.9, ease: "linear" }}
                    style={{ transformOrigin: `${center}px ${center}px` }}
                  />
                  <motion.circle
                    cx={center}
                    cy={center}
                    r={rCore + 12}
                    fill="none"
                    stroke="rgba(186, 230, 253, 0.45)"
                    strokeWidth={1.4}
                    strokeDasharray="16 28"
                    strokeLinecap="round"
                    animate={{ rotate: -360 }}
                    transition={{ repeat: Infinity, duration: 1.4, ease: "linear" }}
                    style={{ transformOrigin: `${center}px ${center}px` }}
                  />
                </g>
              )}

              {/* Success ripple halo */}
              {status === "success" && (
                <motion.circle
                  cx={center}
                  cy={center}
                  r={rCore + 6}
                  fill="none"
                  stroke="#34D399"
                  strokeWidth={2}
                  initial={{ scale: 0.85, opacity: 0.8 }}
                  animate={{ scale: 1.48, opacity: 0 }}
                  transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
                  style={{ transformOrigin: `${center}px ${center}px` }}
                />
              )}

              {/* Interactive Arctic Center Core */}
              <motion.g
                animate={
                  status === "error"
                    ? { x: [0, -4, 4, -2, 0] }
                    : { scale: status !== "idle" ? 1.04 : 1 }
                }
                transition={
                  status === "error"
                    ? { duration: 0.32 }
                    : { type: "spring", stiffness: 420, damping: 24 }
                }
                style={{ transformOrigin: `${center}px ${center}px` }}
              >
                <circle
                  cx={center}
                  cy={center}
                  r={status === "success" ? rCore + 2 : rCore}
                  fill={
                    status === "success"
                      ? "url(#core-arctic-success)"
                      : status === "error"
                      ? "url(#core-arctic-error)"
                      : activeSliceObj
                      ? "url(#core-arctic-active)"
                      : "url(#core-arctic-idle)"
                  }
                  stroke={
                    status === "success"
                      ? "#6EE7B7"
                      : status === "error"
                      ? "#FDA4AF"
                      : activeSliceObj
                      ? "#7DD3FC"
                      : "rgba(186, 230, 253, 0.30)"
                  }
                  strokeWidth={activeSliceObj || status !== "idle" ? 1.8 : 1.2}
                  filter={status === "success" ? "url(#glow-success)" : "none"}
                />

                {status === "idle" && (
                  <g pointerEvents="none">
                    <ActiveSliceIcon
                      x={center - 9}
                      y={center - 16}
                      width={18}
                      height={18}
                      strokeWidth={1.9}
                      color={activeSliceObj ? "#7DD3FC" : "#BAE6FD"}
                    />
                    <text
                      x={center}
                      y={center + 13}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#F0F9FF"
                      fontSize={activeSliceObj && activeSliceObj.label.length > 8 ? "7.6" : "8.6"}
                      fontWeight="700"
                      letterSpacing="0.06em"
                      className="tabular-nums"
                    >
                      {activeSliceObj
                        ? activeSliceObj.label
                        : itemCount > 1
                        ? `${itemCount} ARCHIVOS`
                        : "SOLTAR"}
                    </text>
                  </g>
                )}

                {status === "processing" && (
                  <g pointerEvents="none">
                    <text
                      x={center}
                      y={center + 1}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#BAE6FD"
                      fontSize="8.5"
                      fontWeight="700"
                      letterSpacing="0.07em"
                    >
                      PROCESANDO
                    </text>
                  </g>
                )}

                {status === "success" && (
                  <motion.g
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ type: "spring", stiffness: 520, damping: 22 }}
                    style={{ transformOrigin: `${center}px ${center}px` }}
                    pointerEvents="none"
                  >
                    <Check
                      x={center - 10}
                      y={center - 17}
                      width={20}
                      height={20}
                      strokeWidth={2.5}
                      color="#F0FDF4"
                    />
                    <text
                      x={center}
                      y={center + 13}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#F0FDF4"
                      fontSize="9"
                      fontWeight="800"
                      letterSpacing="0.08em"
                    >
                      LISTO
                    </text>
                  </motion.g>
                )}

                {status === "error" && (
                  <g pointerEvents="none">
                    <X
                      x={center - 9}
                      y={center - 16}
                      width={18}
                      height={18}
                      strokeWidth={2.4}
                      color="#FFF1F2"
                    />
                    <text
                      x={center}
                      y={center + 13}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#FFF1F2"
                      fontSize="8.8"
                      fontWeight="700"
                      letterSpacing="0.07em"
                    >
                      ERROR
                    </text>
                  </g>
                )}
              </motion.g>
            </svg>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
