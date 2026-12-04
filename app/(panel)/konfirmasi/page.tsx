import Link from "next/link";
import { Badge } from "@/components/badge";
import { InputBukti, TandaiLunas, TolakBukti } from "@/components/bukti-aksi";
import { BuktiViewer } from "@/components/bukti-viewer";
import { Halaman, PageHeader, Section } from "@/components/page";
import { Pager, Table, Uang, one, pageNum, perNum } from "@/components/table";
import { fmtRp, fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { antreanBukti, tagihanBelumDibayar } from "@/lib/services/konfirmasi";
import { kanalManual } from "@/lib/services/laporan";
import { today } from "@/lib/services/pendaftaran";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const qs = Object.fromEntries(Object.entries(sp).flatMap(([k, v]) => (one(v) ? [[k, one(v) as string]] : [])));
  const [user, hariIni, metode, mk, bd] = await Promise.all([
    getCurrentUser(), today(), kanalManual(),
    antreanBukti({ page: pageNum(sp.mk_page), per: perNum(sp.mk_per) }),
    tagihanBelumDibayar({ page: pageNum(sp.bd_page), per: perNum(sp.bd_per) }),
  ]);
  const bisa = !!user && can(user.peran, "keuangan");
  const jenis = (j: string) => (j === "dp" ? "DP" : "Bulanan");
  return (
    <Halaman>
      <PageHeader title="Konfirmasi setoran" desc="Transfer bank manual atau tunai dicek keuangan, lalu ditandai lunas. Bukti bisa dikirim pasien dari aplikasi atau diinput admin." />

      <Section id="menunggu" title={`Menunggu konfirmasi (${mk.total})`} desc="Bukti tertua di atas. Klik gambar untuk memperbesar.">
        <Table head={["Pasien", "Nominal", "Bukti", "Masuk", ...(bisa ? ["Aksi"] : [])]}
          bawah={<Pager basis="/konfirmasi" params={qs} page={mk.page} pages={mk.pages} total={mk.total} per={mk.per} awalan="mk" jangkar="menunggu" />}>
          {mk.rows.map((b) => {
            const info = { klaimId: b.klaim_id, nomorTagihan: b.nomor_tagihan, adaBerkas: b.ada_berkas, sumber: b.sumber, namaPengirim: b.nama_pengirim, tanggalTransfer: b.tanggal_transfer, nominal: Number(b.nominal), catatan: b.catatan };
            return (
              <tr key={b.klaim_id}>
                <td><Link className="font-semibold text-[var(--primary)]" href={`/pendaftaran/${b.pendaftaran_id}`}>{b.nama}</Link><div className="text-xs text-[#6b7b88]">{b.nomor_tagihan} · {jenis(b.jenis)}</div>
                  <div className={`text-xs ${Number(b.nominal_transfer) === Number(b.nominal) ? "text-[#6b7b88]" : "font-semibold text-amber-700"}`}>
                    Dilaporkan pasien: {fmtRp(Number(b.nominal_transfer))}{b.kode_metode ? ` · ${b.kode_metode === "tunai" ? "tunai" : "transfer"}` : ""}{Number(b.nominal_transfer) === Number(b.nominal) ? "" : " (beda dari tagihan)"}
                  </div></td>
                <Uang v={Number(b.nominal)} />
                <td><BuktiViewer info={info} /><div className="mt-1"><Badge value="menunggu_konfirmasi" /></div></td>
                <td className="whitespace-nowrap">{fmtTgl(b.dikirim_pada)}</td>
                {bisa && (
                  <td className="w-px whitespace-nowrap"><div className="flex items-center gap-2">
                    <TandaiLunas tagihan={{ id: b.tagihan_id, nomor: b.nomor_tagihan, nominal: Number(b.nominal) }} metode={metode} hariIni={hariIni} bukti={info} />
                    <TolakBukti klaimId={b.klaim_id} nomorTagihan={b.nomor_tagihan} />
                  </div></td>
                )}
              </tr>
            );
          })}
          {!mk.rows.length && (
            <tr><td colSpan={bisa ? 5 : 4} className="py-8 text-center text-[#666]"><div className="font-semibold">Tidak ada bukti yang menunggu</div><div className="text-[13px]">Bukti dari aplikasi pasien akan muncul di sini.</div></td></tr>
          )}
        </Table>
      </Section>

      <Section id="belum-dibayar" title={`Tagihan belum dibayar (${bd.total})`} desc="Untuk tunai di kasir atau bukti lewat WhatsApp: tandai lunas langsung, atau input buktinya dulu.">
        <Table head={["Pasien", "Nominal", "Jatuh tempo", "Status", ...(bisa ? ["Aksi"] : [])]} empty={!bd.rows.length}
          bawah={<Pager basis="/konfirmasi" params={qs} page={bd.page} pages={bd.pages} total={bd.total} per={bd.per} awalan="bd" jangkar="belum-dibayar" />}>
          {bd.rows.map((g) => (
            <tr key={g.tagihan_id}>
              <td><Link className="font-semibold text-[var(--primary)]" href={`/pendaftaran/${g.pendaftaran_id}`}>{g.nama}</Link><div className="text-xs text-[#6b7b88]">{g.nomor_tagihan} · {jenis(g.jenis)}</div></td>
              <Uang v={Number(g.nominal)} />
              <td className="whitespace-nowrap">{fmtTgl(g.jatuh_tempo)}</td>
              <td><Badge value={g.alasan_ditolak ? "bukti_ditolak" : g.status_tampil} />{g.alasan_ditolak && <div className="text-xs text-[#6b7b88]">{g.alasan_ditolak}</div>}</td>
              {bisa && (
                <td className="w-px whitespace-nowrap"><div className="flex items-center gap-2">
                  <TandaiLunas tagihan={{ id: g.tagihan_id, nomor: g.nomor_tagihan, nominal: Number(g.nominal) }} metode={metode} hariIni={hariIni} />
                  <InputBukti tagihan={{ id: g.tagihan_id, nomor: g.nomor_tagihan, nominal: Number(g.nominal) }} hariIni={hariIni} />
                </div></td>
              )}
            </tr>
          ))}
        </Table>
      </Section>
    </Halaman>
  );
}
