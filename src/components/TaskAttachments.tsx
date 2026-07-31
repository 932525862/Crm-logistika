import { useRef, useState, type DragEvent } from "react";
import {
  Download,
  File as FileIcon,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Music,
  Paperclip,
  Upload,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { assetUrl } from "@/lib/api/client";
import type { TaskFile } from "@/lib/types";

/**
 * Chegaralar server bilan BIR XIL bo'lishi shart (backend: task-files.config.ts).
 * ATAYLAB eksport qilinmagan — bu fayl faqat komponent eksport qilsa, Vite'ning
 * Fast Refresh'i to'g'ri ishlaydi (react-refresh/only-export-components).
 */
const TASK_FILE_MAX_SIZE = 25 * 1024 * 1024; // bitta fayl — 25 MB
const TASK_FILE_MAX_COUNT = 10;
/** Umumiy hajm — nginx `client_max_body_size 50m` dan past bo'lishi shart */
const TASK_FILE_TOTAL_MAX_SIZE = 40 * 1024 * 1024;

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 KB";

  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${units[unit]}`;
}

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > -1 ? name.slice(dot + 1).toLowerCase() : "";
}

function isImage(name: string, mimeType?: string): boolean {
  if (mimeType?.startsWith("image/")) return true;
  return ["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic"].includes(extOf(name));
}

function FileTypeIcon({ name, mimeType, className = "w-5 h-5" }: { name: string; mimeType?: string; className?: string }) {
  const ext = extOf(name);

  if (isImage(name, mimeType)) return <ImageIcon className={className} />;
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return <FileArchive className={className} />;
  if (["xls", "xlsx", "csv"].includes(ext)) return <FileSpreadsheet className={className} />;
  if (["mp4", "webm", "mov", "avi", "mkv"].includes(ext)) return <Video className={className} />;
  if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return <Music className={className} />;
  if (["pdf", "doc", "docx", "txt", "rtf"].includes(ext)) return <FileText className={className} />;

  return <FileIcon className={className} />;
}

/* ────────────────────────────────────────────────────────────────
 * KO'RSATISH: biriktirilgan fayllar ro'yxati (hodim ham, direktor ham)
 * ──────────────────────────────────────────────────────────────── */

export function TaskAttachments({
  files,
  title = "Biriktirilgan fayllar",
  className = "",
}: {
  files?: TaskFile[] | null;
  title?: string;
  className?: string;
}) {
  if (!files || files.length === 0) return null;

  return (
    <div className={`p-4 rounded-2xl bg-card border border-border/50 shadow-sm ${className}`}>
      <p className="text-[10px] font-black text-muted-foreground uppercase tracking-widest mb-3 flex items-center gap-2">
        <Paperclip className="w-3.5 h-3.5" /> {title} ({files.length})
      </p>

      <ul className="space-y-2">
        {files.map((file) => {
          const href = file.url ? assetUrl(file.url) : "";
          const downloadHref = href ? `${href}&dl=1` : "";
          const showThumb = isImage(file.name, file.mimeType) && !!href;

          return (
            <li
              key={file.id || file.storedName}
              className="flex items-center gap-3 p-2.5 rounded-xl bg-secondary/30 border border-border/40 hover:border-primary/30 transition-colors"
            >
              <div className="w-10 h-10 rounded-lg bg-card border border-border/50 flex items-center justify-center text-muted-foreground overflow-hidden shrink-0">
                {showThumb ? (
                  <img src={href} alt={file.name} className="w-full h-full object-cover" loading="lazy" />
                ) : (
                  <FileTypeIcon name={file.name} mimeType={file.mimeType} />
                )}
              </div>

              <div className="min-w-0 flex-1">
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="block text-sm font-bold text-foreground truncate hover:text-primary hover:underline"
                    title={file.name}
                  >
                    {file.name}
                  </a>
                ) : (
                  <p className="text-sm font-bold text-foreground truncate" title={file.name}>
                    {file.name}
                  </p>
                )}
                <p className="text-[11px] font-medium text-muted-foreground">{formatFileSize(file.size)}</p>
              </div>

              {downloadHref && (
                <a
                  href={downloadHref}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary-soft text-primary text-[11px] font-black uppercase tracking-wider hover:bg-primary hover:text-primary-foreground transition-colors"
                  title="Yuklab olish"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Yuklab olish</span>
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────
 * TANLASH: "Topshiriqni tugatish" modalidagi fayl biriktirish inputi
 * ──────────────────────────────────────────────────────────────── */

export function TaskFilePicker({
  files,
  onChange,
  disabled = false,
}: {
  files: File[];
  onChange: (next: File[]) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const addFiles = (incoming: FileList | File[] | null) => {
    if (!incoming) return;

    const picked = Array.from(incoming);
    if (picked.length === 0) return;

    const accepted: File[] = [];
    const tooBig: string[] = [];
    let duplicates = 0;
    let overflow = 0;
    let overTotal = 0;
    let runningTotal = files.reduce((sum, f) => sum + f.size, 0);

    for (const file of picked) {
      if (file.size > TASK_FILE_MAX_SIZE) {
        tooBig.push(file.name);
        continue;
      }
      // Bir xil fayl ikki marta tanlansa — qo'shmaymiz
      const isDuplicate = [...files, ...accepted].some(
        (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified,
      );
      if (isDuplicate) {
        duplicates += 1;
        continue;
      }
      if (files.length + accepted.length >= TASK_FILE_MAX_COUNT) {
        overflow += 1;
        continue;
      }
      if (runningTotal + file.size > TASK_FILE_TOTAL_MAX_SIZE) {
        overTotal += 1;
        continue;
      }
      runningTotal += file.size;
      accepted.push(file);
    }

    if (tooBig.length > 0) {
      toast.error(
        `Fayl hajmi ${formatFileSize(TASK_FILE_MAX_SIZE)} dan oshmasligi kerak: ${tooBig.join(", ")}`,
      );
    }
    if (overflow > 0) {
      toast.error(`Ko'pi bilan ${TASK_FILE_MAX_COUNT} ta fayl biriktirish mumkin`);
    }
    if (overTotal > 0) {
      toast.error(
        `Fayllarning umumiy hajmi ${formatFileSize(TASK_FILE_TOTAL_MAX_SIZE)} dan oshmasligi kerak`,
      );
    }
    if (duplicates > 0) {
      toast.info("Bir xil fayl allaqachon tanlangan");
    }
    if (accepted.length > 0) {
      onChange([...files, ...accepted]);
    }
  };

  const removeAt = (index: number) => {
    onChange(files.filter((_, i) => i !== index));
  };

  const openPicker = () => {
    if (!disabled) inputRef.current?.click();
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (disabled) return;
    addFiles(e.dataTransfer?.files ?? null);
  };

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        disabled={disabled}
        onChange={(e) => {
          addFiles(e.target.files);
          // Bir xil faylni o'chirib, qaytadan tanlash ishlashi uchun tozalaymiz
          e.target.value = "";
        }}
      />

      <div
        onClick={openPicker}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker();
          }
        }}
        className={`w-full rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-all ${
          disabled
            ? "opacity-50 cursor-not-allowed border-border"
            : dragOver
              ? "border-primary bg-primary-soft/40 cursor-pointer"
              : "border-border hover:border-primary/50 hover:bg-secondary/30 cursor-pointer"
        }`}
      >
        <div className="w-11 h-11 rounded-2xl bg-primary-soft text-primary flex items-center justify-center mx-auto mb-2.5">
          <Upload className="w-5 h-5" />
        </div>
        <p className="text-sm font-bold text-foreground">Fayl biriktirish</p>
        <p className="text-[11px] font-medium text-muted-foreground mt-1">
          Bosing yoki faylni shu yerga tashlang · istalgan turdagi fayl
        </p>
        <p className="text-[11px] font-medium text-muted-foreground/80 mt-0.5">
          Har biri {formatFileSize(TASK_FILE_MAX_SIZE)} gacha · {TASK_FILE_MAX_COUNT} tagacha ·
          jami {formatFileSize(TASK_FILE_TOTAL_MAX_SIZE)}
        </p>
      </div>

      {files.length > 0 && (
        <>
          <p className="text-[11px] font-bold text-muted-foreground px-1">
            Tanlangan: {files.length} ta · {formatFileSize(files.reduce((sum, f) => sum + f.size, 0))}
          </p>
          <ul className="space-y-2">
          {files.map((file, index) => (
            <li
              key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
              className="flex items-center gap-3 p-2.5 rounded-xl bg-secondary/30 border border-border/40"
            >
              <div className="w-9 h-9 rounded-lg bg-card border border-border/50 flex items-center justify-center text-muted-foreground shrink-0">
                <FileTypeIcon name={file.name} mimeType={file.type} className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-foreground truncate" title={file.name}>
                  {file.name}
                </p>
                <p className="text-[11px] font-medium text-muted-foreground">{formatFileSize(file.size)}</p>
              </div>
              <button
                type="button"
                onClick={() => removeAt(index)}
                disabled={disabled}
                className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50"
                title="Olib tashlash"
              >
                <X className="w-4 h-4" />
              </button>
            </li>
          ))}
          </ul>
        </>
      )}
    </div>
  );
}
