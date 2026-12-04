/**
 * Standard list page: header + search/filters + one table + pager, driven by a config.
 * The first column "#" is a running row number (continues across pages); it is not data. Server component; `sel` renderers may return JSX. Money/number columns are rendered with the shared <Uang>/<Angka> cells.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { CariInput, FilterBar, Halaman, PageHeader, Pilih } from "@/components/page";
import { Angka, Pager, Table, Uang } from "@/components/table";
import { btnSecondary } from "@/components/ui";

export type Kolom<T> =
  | { judul: string; tipe?: "teks"; sel: (r: T) => ReactNode }
  | { judul: string; tipe: "uang" | "angka"; sel: (r: T) => number | null | undefined }
  /** Row buttons (Detail, shortcuts): left-aligned (under the "Aksi" header) in a single row; the column is as wide as its widest row, so keep the shortcuts per row few and short. */
  | { judul: string; tipe: "aksi"; sel: (r: T) => ReactNode };

export type FilterPilih = { name: string; semua: string; opsi: readonly (readonly [string, string])[] };

/** Quick status chips above the table (a link per value; "" = all). Keeps the search, resets the page. */
export type Chip = { name: string; opsi: readonly (readonly [string, string])[] };

export function HalamanDaftar<T>({ judul, desc, aksi, ekspor, cari, filter = [], chip, params, basis, data, kolom, kunci }: {
  judul: string;
  desc?: ReactNode;
  aksi?: ReactNode;
  /** Export dataset key (lib/services/ekspor.ts): adds CSV and PDF buttons that carry the current search and filter. Omit when the user may not export. */
  ekspor?: string;
  /** Placeholder of the search box; omit for lists without search. */
  cari?: string;
  filter?: FilterPilih[];
  chip?: Chip;
  /** Current values of `q` and every filter name (from the URL). */
  params: Record<string, string>;
  /** Page path, e.g. "/tagihan". */
  basis: string;
  data: { rows: T[]; total: number; page: number; per: number; pages: number };
  kolom: Kolom<T>[];
  kunci: (r: T) => string | number;
}) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  return (
    <Halaman>
      <PageHeader title={judul} desc={desc} aksi={(ekspor || aksi) && <>{ekspor && <TombolEkspor dataset={ekspor} params={params} />}{aksi}</>} />
      {(cari || filter.length > 0) && (
        <FilterBar>
          {cari && <CariInput defaultValue={params.q ?? ""} placeholder={cari} />}
          {filter.map((f) => <Pilih key={f.name} name={f.name} defaultValue={params[f.name] ?? ""} semua={f.semua} opsi={f.opsi} />)}
        </FilterBar>
      )}
      {chip && (
        <nav aria-label="Filter status" className="flex flex-wrap gap-2">
          {chip.opsi.map(([v, l]) => {
            const aktif = (params[chip.name] ?? "") === v;
            const q = new URLSearchParams(Object.entries({ ...params, [chip.name]: v }).filter(([, x]) => x)).toString();
            return (
              <Link key={v || "semua"} href={q ? `${basis}?${q}` : basis} aria-current={aktif ? "true" : undefined}
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${aktif ? "border-[var(--primary)] bg-[var(--primary)] text-white" : "border-[#cfdde8] bg-white text-[#40505c] hover:bg-[#f1f6fa]"}`}>{l}</Link>
            );
          })}
        </nav>
      )}
      <div>
        <Table head={["#", ...kolom.map((k) => k.judul)]} empty={!data.rows.length} filtered={!!query} resetHref={basis}
          bawah={<Pager basis={basis} params={params} page={data.page} pages={data.pages} total={data.total} per={data.per} />}>
          {data.rows.map((r, i) => (
            <tr key={kunci(r)}>
              <td className="w-px whitespace-nowrap text-right tabular-nums text-[#5b6b78]">{(data.page - 1) * data.per + i + 1}</td>
              {kolom.map((k) =>
                k.tipe === "uang" ? <Uang key={k.judul} v={k.sel(r)} />
                : k.tipe === "angka" ? <Angka key={k.judul} v={k.sel(r)} />
                : k.tipe === "aksi" ? <td key={k.judul} className="w-px"><div className="flex items-center gap-2 whitespace-nowrap">{k.sel(r)}</div></td>
                : <td key={k.judul}>{k.sel(r)}</td>)}
            </tr>
          ))}
        </Table>
      </div>
    </Halaman>
  );
}

/** CSV / PDF download links for the list on screen (search and filters are passed on to the export). */
function TombolEkspor({ dataset, params }: { dataset: string; params: Record<string, string> }) {
  const href = (format: string) => `/api/ekspor/${dataset}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).filter(([, v]) => v)), format })}`;
  return (
    <>
      <a href={href("csv")} className={btnSecondary} download>Ekspor CSV</a>
      <a href={href("pdf")} className={btnSecondary} download>Ekspor PDF</a>
    </>
  );
}
