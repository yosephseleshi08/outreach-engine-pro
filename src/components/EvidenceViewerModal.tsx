import React, { useRef, useState } from 'react';
import {
  X,
  Download,
  Upload,
  Trash2,
  Camera,
  ZoomIn,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { ChannelLead, EvidenceImage } from '../types';
import {
  MAX_EVIDENCE_IMAGES,
  getEvidenceImageSrc,
  getLeadEvidenceImages,
  getEvidenceDownloadFilename,
  addEvidenceImagesToLead,
  upscaleAndAddEvidenceImagesToLead,
  replaceEvidenceImageOnLead,
  deleteEvidenceImageFromLead,
  downloadEvidenceImage,
} from '../utils/evidenceStorage';
import { getLocalTodayDateString } from '../utils/dispatchLog';
import { validateD8ProofFreshness } from '../utils/salesPipeline';

interface EvidenceViewerModalProps {
  lead: ChannelLead | null;
  isOpen: boolean;
  onClose: () => void;
  onUpdateLead: (updatedLead: ChannelLead) => void;
}

export const EvidenceViewerModal: React.FC<EvidenceViewerModalProps> = ({
  lead,
  isOpen,
  onClose,
  onUpdateLead,
}) => {
  const [processingMode, setProcessingMode] = useState<'idle' | 'upload' | 'upscale'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<{ image: EvidenceImage; index: number } | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const upscaleInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  if (!isOpen || !lead) return null;

  const isProcessing = processingMode !== 'idle';
  const images = getLeadEvidenceImages(lead);
  const todayStr = getLocalTodayDateString();
  const d8ProofCheck = validateD8ProofFreshness(lead, todayStr);

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setProcessingMode('upload');
    try {
      const { updatedLead, addedCount, errors } = await addEvidenceImagesToLead(
        lead,
        Array.from(fileList)
      );
      if (addedCount > 0) {
        onUpdateLead(updatedLead);
      }
      if (errors.length > 0) {
        setErrorMsg(errors.join(' '));
      }
    } finally {
      setProcessingMode('idle');
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  };

  const handleUpscaleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setProcessingMode('upscale');
    try {
      const { updatedLead, addedCount, upscaledCount, errors, warnings, lastOutputSize } =
        await upscaleAndAddEvidenceImagesToLead(lead, Array.from(fileList));
      if (addedCount > 0) {
        onUpdateLead(updatedLead);
        if (upscaledCount > 0) {
          const dimText = lastOutputSize ? ` (${lastOutputSize.width}×${lastOutputSize.height})` : '';
          setStatusMsg(`✨ Upscaled ${upscaledCount} image${upscaledCount === 1 ? '' : 's'} to 4K${dimText} and saved.`);
        }
      }
      const notices = [...warnings, ...errors];
      if (notices.length > 0) {
        setErrorMsg(notices.join(' '));
      }
    } finally {
      setProcessingMode('idle');
      if (upscaleInputRef.current) upscaleInputRef.current.value = '';
    }
  };

  const handleReplaceFile = async (imageId: string, file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setProcessingMode('upload');
    try {
      const { updatedLead, error } = await replaceEvidenceImageOnLead(lead, imageId, file);
      if (error) {
        setErrorMsg(error);
      } else {
        onUpdateLead(updatedLead);
      }
    } finally {
      setProcessingMode('idle');
      const input = replaceInputRefs.current[imageId];
      if (input) input.value = '';
    }
  };

  const handleDelete = (imageId: string) => {
    setErrorMsg(null);
    const updatedLead = deleteEvidenceImageFromLead(lead, imageId);
    onUpdateLead(updatedLead);
    if (zoomedImage?.image.id === imageId) {
      setZoomedImage(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-3xl bg-slate-900 border border-purple-500/40 p-5 sm:p-6 shadow-2xl space-y-4 text-slate-100 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-xs font-bold text-purple-300 bg-purple-500/15 px-2.5 py-0.5 rounded border border-purple-500/30">
                {lead.id}
              </span>
              <span className="text-xs font-mono text-slate-400">
                {images.length > MAX_EVIDENCE_IMAGES
                  ? `${images.length} Screenshots`
                  : `${images.length} / ${MAX_EVIDENCE_IMAGES} Screenshots`}
              </span>
            </div>
            <h3 className="text-lg font-black text-white font-['Outfit'] mt-1 flex items-center gap-2">
              <span>📸 Evidence Locker: {lead.name}</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Verify your mockup screenshots before sending, or click Download to attach directly to your DM / Email.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            aria-label="Close evidence viewer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* D8 Stale Screenshot Guard Metadata Bar */}
        <div
          className={`p-3.5 rounded-2xl border space-y-2.5 ${
            d8ProofCheck.allowed
              ? 'border-emerald-500/30 bg-emerald-950/20'
              : 'border-amber-500/35 bg-amber-950/20'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold flex items-center gap-2">
              {d8ProofCheck.allowed ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-emerald-200">
                    D8 Proof Fresh ({d8ProofCheck.ageDays}d old · captured {d8ProofCheck.capturedDate})
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="text-amber-200">{d8ProofCheck.reason}</span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdateLead({
                  ...lead,
                  proof_captured_date: todayStr,
                })
              }
              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white border border-white/10 transition cursor-pointer"
            >
              Mark Captured Today ({todayStr})
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="space-y-1 text-[11px] text-slate-400 font-mono">
              <span>proof_captured_date (must be ≤ 7 days for D8)</span>
              <input
                type="date"
                value={d8ProofCheck.capturedDate || ''}
                onChange={(e) =>
                  onUpdateLead({
                    ...lead,
                    proof_captured_date: e.target.value || undefined,
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/10 text-xs text-slate-100 tabular-nums focus:outline-none focus:border-purple-500"
              />
            </label>
            <label className="space-y-1 text-[11px] text-slate-400 font-mono">
              <span>proof_text (checked for seasonal keywords)</span>
              <input
                type="text"
                value={lead.proof_text || ''}
                onChange={(e) =>
                  onUpdateLead({
                    ...lead,
                    proof_text: e.target.value || undefined,
                  })
                }
                placeholder="e.g. Mobile takeout menu ordering flow"
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-white/10 text-xs text-slate-100 focus:outline-none focus:border-purple-500"
              />
            </label>
          </div>
        </div>

        {/* Error / Warning Notice */}
        {errorMsg && (
          <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-amber-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 4K Success Notice */}
        {statusMsg && (
          <div className="p-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{statusMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-emerald-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Hidden multi-file upload input */}
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/png,image/jpeg,image/jpg,image/webp,.png,.jpg,.jpeg,.webp"
          multiple
          className="hidden"
          onChange={(e) => handleUploadFiles(e.target.files)}
        />

        {/* Hidden multi-file 4K upscale input */}
        <input
          ref={upscaleInputRef}
          type="file"
          accept="image/png,image/jpeg,image/jpg,image/webp,.png,.jpg,.jpeg,.webp"
          multiple
          className="hidden"
          onChange={(e) => handleUpscaleFiles(e.target.files)}
        />

        {/* Evidence Content */}
        {images.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/15 bg-slate-950/60 p-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-purple-500/15 border border-purple-500/30 text-purple-300 flex items-center justify-center mx-auto">
              <Camera className="w-6 h-6" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-200 font-['Outfit']">
                No mockup screenshots stored for {lead.name}
              </p>
              <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                Upload up to {MAX_EVIDENCE_IMAGES} PNG or JPG screenshots here or in the 📸 Evidence tab so they are ready for Day 8 &amp; Day 14 dispatch.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 flex-wrap">
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => upscaleInputRef.current?.click()}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-lg shadow-emerald-600/25 transition cursor-pointer disabled:opacity-60"
                title="Upscale image locally in browser to 4K (WebGL2 Catmull-Rom + CAS) and save as PNG"
              >
                {processingMode === 'upscale' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{processingMode === 'upscale' ? 'Upscaling to 4K...' : '✨ Upscale to 4K'}</span>
              </button>

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => uploadInputRef.current?.click()}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-lg shadow-indigo-600/25 transition cursor-pointer disabled:opacity-60"
              >
                {processingMode === 'upload' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>Upload Evidence</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {images.map((image, idx) => {
                const downloadName = getEvidenceDownloadFilename(lead.name, idx);
                return (
                  <div
                    key={image.id}
                    className="rounded-2xl border border-white/10 bg-slate-950/80 overflow-hidden flex flex-col justify-between shadow-lg"
                  >
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/jpg,.png,.jpg,.jpeg"
                      ref={(el) => {
                        replaceInputRefs.current[image.id] = el;
                      }}
                      className="hidden"
                      onChange={(e) => handleReplaceFile(image.id, e.target.files?.[0])}
                    />

                    {/* Thumbnail */}
                    <div
                      onClick={() => setZoomedImage({ image, index: idx })}
                      className="relative aspect-[16/10] bg-black/50 overflow-hidden group cursor-pointer border-b border-white/5"
                      title="Click to inspect full screenshot"
                    >
                      <img
                        src={getEvidenceImageSrc(image)}
                        alt={`${lead.name} Mockup ${idx + 1}`}
                        className="w-full h-full object-cover group-hover:scale-105 transition duration-200"
                      />
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/75 border border-white/15 text-[10px] font-mono font-bold text-white">
                        #{idx + 1}
                      </span>
                      {image.source === 'webgl2-4k' && (
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-emerald-600/90 border border-emerald-400/40 text-[10px] font-mono font-bold text-white">
                          4K PNG
                        </span>
                      )}
                      <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                        <span className="px-2.5 py-1 rounded-lg bg-slate-900/90 border border-white/20 text-xs font-bold text-white flex items-center gap-1">
                          <ZoomIn className="w-3.5 h-3.5" />
                          <span>Zoom</span>
                        </span>
                      </div>
                    </div>

                    {/* Footer Controls */}
                    <div className="p-2.5 space-y-2">
                      <div className="text-[11px] font-mono text-slate-400 truncate" title={downloadName}>
                        {downloadName}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => downloadEvidenceImage(image, lead.name, idx)}
                          className="flex-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
                          title={`Download ${downloadName}`}
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download</span>
                        </button>
                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={() => replaceInputRefs.current[image.id]?.click()}
                          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 transition cursor-pointer"
                          title="Replace screenshot"
                        >
                          <Upload className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(image.id)}
                          className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 border border-white/10 hover:border-rose-500/30 transition cursor-pointer"
                          title="Delete screenshot"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer Upload / Close */}
            <div className="flex items-center justify-between pt-2 border-t border-white/10 gap-3 flex-wrap">
              {images.length < MAX_EVIDENCE_IMAGES ? (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => upscaleInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60 shadow-sm"
                    title="Upscale image locally in browser to 4K (WebGL2 Catmull-Rom + CAS) and save as PNG"
                  >
                    {processingMode === 'upscale' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>{processingMode === 'upscale' ? 'Upscaling to 4K...' : '✨ Upscale to 4K'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => uploadInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-indigo-300 hover:text-white border border-indigo-500/30 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
                  >
                    {processingMode === 'upload' ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>Upload Evidence ({images.length}/{MAX_EVIDENCE_IMAGES})</span>
                  </button>
                </div>
              ) : (
                <span className="text-xs font-mono text-emerald-400 font-semibold">
                  ✅ 3 / 3 Evidence Slots Filled
                </span>
              )}

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition cursor-pointer ml-auto"
              >
                Done Verifying
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Full-Size Zoom Overlay */}
      {zoomedImage && (
        <div
          className="fixed inset-0 z-[80] bg-black/95 flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setZoomedImage(null);
          }}
        >
          <div
            className="max-w-5xl max-h-[92vh] w-full rounded-2xl border border-white/15 bg-slate-900 overflow-hidden flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-slate-950">
              <span className="text-xs font-mono font-bold text-slate-200 truncate">
                {getEvidenceDownloadFilename(lead.name, zoomedImage.index)}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadEvidenceImage(zoomedImage.image, lead.name, zoomedImage.index)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => setZoomedImage(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 bg-black/60 flex items-center justify-center overflow-auto max-h-[82vh]">
              <img
                src={getEvidenceImageSrc(zoomedImage.image)}
                alt={`${lead.name} Mockup ${zoomedImage.index + 1}`}
                className="max-w-full max-h-[78vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
