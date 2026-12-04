"use client";
import { useEffect, useRef, useState } from "react";
import { ExternalLink, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import { btnSecondary } from "@/components/ui";
import { fmtRp, fmtTgl } from "@/lib/format";

export const SUMBER_BUKTI: Record<string, string> = { aplikasi: "Dari aplikasi", whatsapp: "Dari WhatsApp", kasir: "Tunai di kasir" };

export type InfoBukti = {
  klaimId: number;
  nomorTagihan: string;
  adaBerkas: boolean;
  sumber: string;
  namaPengirim: string | null;
  tanggalTransfer: string;
  nominal?: number;
  catatan?: string | null;
};

/**
 * Payment-proof thumbnail (the stored ≤150 KB image doubles as its own thumbnail; cached privately by the browser) that opens a large view:
 * fit to screen, zoom 1×/2× with drag, rotate 90°, open in a new tab. Nominal, sender, transfer date and source sit next to the image so
 * finance can match the bank statement in one view. Cash at the cashier has no photo: only the source label is shown.
 */
export function BuktiViewer({ info, ukuran = "kecil" }: { info: InfoBukti; ukuran?: "kecil" | "sedang" }) {
  const [buka, setBuka] = useState(false);
  const src = `/api/klaim/${info.klaimId}/berkas`;
  const kotak = ukuran === "kecil" ? "h-12 w-12" : "h-40 w-full max-w-xs";
  return (
    <div className="flex items-start gap-3">
      {info.adaBerkas ? (
        <button type="button" className={`${kotak} shrink-0 overflow-hidden rounded-lg border border-[#d5e2ec] bg-[#f4f7fa]`} onClick={() => setBuka(true)} aria-label={`Lihat bukti ${info.nomorTagihan}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, private image; next/image would proxy it */}
          <img src={src} alt={`Bukti ${info.nomorTagihan}`} loading="lazy" className="h-full w-full object-cover" />
        </button>
      ) : null}
      <Keterangan info={info} />
      {buka && <Modal info={info} src={src} onTutup={() => setBuka(false)} />}
    </div>
  );
}

function Keterangan({ info }: { info: InfoBukti }) {
  return (
    <div className="min-w-0 text-xs leading-5 text-[#40505c]">
      <div className="font-semibold text-[#24323d]">{SUMBER_BUKTI[info.sumber] ?? info.sumber}</div>
      {info.namaPengirim && <div>a.n. {info.namaPengirim}</div>}
      <div>{info.sumber === "kasir" ? "Bayar" : "Transfer"} {fmtTgl(info.tanggalTransfer)}</div>
      {info.nominal != null && <div>{fmtRp(info.nominal)}</div>}
      {info.catatan && <div className="text-[#6b7b88]">{info.catatan}</div>}
    </div>
  );
}

function Modal({ info, src, onTutup }: { info: InfoBukti; src: string; onTutup: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [putar, setPutar] = useState(0);
  const [geser, setGeser] = useState({ x: 0, y: 0 });
  const tarik = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onTutup();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onTutup]);

  const ubahZoom = (z: number) => { setZoom(z); if (z === 1) setGeser({ x: 0, y: 0 }); };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => e.target === e.currentTarget && onTutup()}>
      <div role="dialog" aria-modal="true" aria-label={`Bukti ${info.nomorTagihan}`} className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between gap-3 border-b border-[#eee] px-5 py-3">
          <h2 className="text-base font-bold">Bukti {info.nomorTagihan}</h2>
          <div className="flex items-center gap-2">
            <button type="button" className={btnSecondary} onClick={() => ubahZoom(zoom === 1 ? 2 : 1)} aria-label={zoom === 1 ? "Perbesar 2×" : "Kembali 1×"}>
              {zoom === 1 ? <ZoomIn size={16} /> : <ZoomOut size={16} />}{zoom === 1 ? "2×" : "1×"}
            </button>
            <button type="button" className={btnSecondary} onClick={() => setPutar((putar + 90) % 360)} aria-label="Putar 90 derajat"><RotateCw size={16} />Putar</button>
            <a className={btnSecondary} href={src} target="_blank" rel="noreferrer"><ExternalLink size={16} />Buka di tab baru</a>
            <button type="button" className={btnSecondary} onClick={onTutup} aria-label="Tutup"><X size={16} /></button>
          </div>
        </div>
        <div className="grid min-h-0 flex-1 gap-4 p-4 md:grid-cols-[1fr_220px]">
          <div
            className={`flex h-[70vh] items-center justify-center overflow-hidden rounded-xl bg-[#1f2a33] ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
            onPointerDown={(e) => { if (zoom === 1) return; (e.target as Element).setPointerCapture?.(e.pointerId); tarik.current = { x: e.clientX, y: e.clientY, ox: geser.x, oy: geser.y }; }}
            onPointerMove={(e) => { const t = tarik.current; if (t) setGeser({ x: t.ox + e.clientX - t.x, y: t.oy + e.clientY - t.y }); }}
            onPointerUp={() => { tarik.current = null; }}
            onPointerCancel={() => { tarik.current = null; }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, private image */}
            <img src={src} alt={`Bukti ${info.nomorTagihan}`} draggable={false} className="max-h-full max-w-full select-none object-contain transition-transform"
              style={{ transform: `translate(${geser.x}px, ${geser.y}px) scale(${zoom}) rotate(${putar}deg)` }} />
          </div>
          <Keterangan info={info} />
        </div>
      </div>
    </div>
  );
}
