import { notFound } from "next/navigation";
import { ApiError } from "@/lib/api";
import { Badge, label } from "@/components/badge";
import { InputBukti, TandaiLunas, TolakBukti } from "@/components/bukti-aksi";
import { BuktiViewer, type InfoBukti } from "@/components/bukti-viewer";
import { HapusSoftButton } from "@/components/hapus-soft-button";
import { Halaman, PageHeader, Section } from "@/components/page";
import { Info, InfoGrid, Stat, StatGrid } from "@/components/stat";
import { Pager, Table, Uang, one, pageNum, perNum } from "@/components/table";
import { card } from "@/components/ui";
import { fmtRp, fmtTgl } from "@/lib/format";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";
import { klaimPendaftaran } from "@/lib/services/klaim";
import { kanalManual } from "@/lib/services/laporan";
import { detail } from "@/lib/services/pendaftaran";
import { potong } from "@/lib/services/daftar";
import { Actions, KoreksiButton } from "./actions";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const id = Number((await params).id);
  const sp = await searchParams;
  const qs = Object.fromEntries(Object.entries(sp).flatMap(([k, v]) => (one(v) ? [[k, one(v) as string]] : [])));
  const hal = <T,>(baris: T[], awalan: string) => potong(baris, pageNum(sp[`${awalan}_page`]), perNum(sp[`${awalan}_per`]));
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  const d = await detail(id).catch((e) => { if (e instanceof ApiError && e.status === 404) notFound(); throw e; });
  const [user, klaim, metode] = await Promise.all([getCurrentUser(), klaimPendaftaran(id), kanalManual()]);
  const p = d.pendaftaran;
  const bisaKeuangan = !!user && can(user.peran, "keuangan");
  const bisaVerifikasi = !!user && can(user.peran, "verifikasi");
  const [jd, tg, kl, bb, nf, rw] = [hal(d.jadwal, "jd"), hal(d.tagihan, "tg"), hal(klaim, "kl"), hal(d.transaksi, "bb"), hal(d.notifikasi, "nf"), hal(d.audit, "rw")];
  // Latest proof per bill (klaim is ordered newest first).
  const buktiTagihan = new Map<number, InfoBukti & { status: string; klaimId: number; alasan: string | null }>();
  for (const k of klaim) if (!buktiTagihan.has(Number(k.tagihan_id))) buktiTagihan.set(Number(k.tagihan_id), {
    klaimId: k.id, nomorTagihan: k.nomor_tagihan, adaBerkas: k.ukuran_berkas != null, sumber: k.sumber, namaPengirim: k.nama_pengirim,
    tanggalTransfer: k.tanggal_transfer, nominal: Number(k.nominal_transfer), catatan: k.catatan, status: k.status, alasan: k.alasan_penolakan,
  });
  const bisaKoreksi = (t: { nominal_transaksi: number }) => bisaKeuangan && p.status_pendaftaran === "aktif" && t.nominal_transaksi > 0;
  const adaAksiTagihan = bisaKeuangan && tg.rows.some((t) => t.status !== "lunas" && p.status_pendaftaran === "aktif");
  const adaAksiBuku = bb.rows.some((t) => bisaKoreksi(t) && !d.transaksi.some((x) => x.koreksi_dari === t.id));
  const lunasSemua = p.status_pendaftaran !== "menunggu_verifikasi" && d.tagihan.length > 0 && d.tagihan.every((t) => t.status === "lunas") && d.bill.sisa === 0;
  const pager = (h: { page: number; pages: number; total: number; per: number }, awalan: string, jangkar: string) => (
    <Pager basis={`/pendaftaran/${p.id}`} params={qs} page={h.page} pages={h.pages} total={h.total} per={h.per} awalan={awalan} jangkar={jangkar} />
  );

  return (
    <Halaman>
      <PageHeader
        title={p.nama}
        lencana={<><Badge value={p.status_pendaftaran} />{d.status && <Badge value={d.status.badge} />}</>}
        desc={p.nomor}
        aksi={user && can(user.peran, "hapus_data") ? <HapusSoftButton entitas="pendaftaran" refId={p.id} nama={p.nomor} setelah="/pendaftaran" rincian={`Saldo ${fmtRp(d.bill?.terbayar ?? 0)}, ${d.transaksi.length} transaksi${klaim.some((k) => k.status === "menunggu_konfirmasi") ? ", dan ada bukti bayar yang masih menunggu konfirmasi (hilang dari antrean selama disembunyikan)" : ""}. Tagihan, setoran, dan notifikasinya ikut tersembunyi; ledger tidak berubah. Pasien dapat mendaftar lagi dan saldo ini tidak ikut terhitung.`} /> : undefined}
      />

      <InfoGrid>
        <Info label="No. RM">{p.no_rm}</Info><Info label="No. HP">{p.no_hp}</Info><Info label="Faskes">{p.faskes}</Info>
        <Info label="Kamar">{p.kelas_kamar}</Info><Info label="Persalinan">{p.cara_persalinan}</Info><Info label="Tier">{p.tier}</Info>
        <Info label="HPHT">{fmtTgl(p.hpht)}</Info><Info label="Usia kehamilan">{`${d.usia_kehamilan.minggu} mgg ${d.usia_kehamilan.hari} hr`}</Info>
        <Info label="Milestone (28 mgg)">{fmtTgl(p.tanggal_milestone)}</Info><Info label="Perkiraan HPL">{fmtTgl(p.perkiraan_hpl)}</Info>
        {p.selesai_pada && <Info label="Selesai">{fmtTgl(p.selesai_pada)}</Info>}
        {p.alasan_penolakan && <Info label="Alasan penolakan">{p.alasan_penolakan}</Info>}
      </InfoGrid>

      <InfoGrid>
        <Info label="Total tagihan" v={p.tarif_total} uang />
        <Info label="DP" v={p.dp} uang />
        <Info label="Target 50%" v={p.target_50} uang />
        <Info label={p.jumlah_cicilan ? "Cicilan reguler" : "Setoran minimum"} v={p.setoran_min_bulanan} uang />
        {!p.jumlah_cicilan && <Info label="Rencana">{label(p.jenis_rencana)}</Info>}
      </InfoGrid>

      <Actions
        id={p.id} status={p.status_pendaftaran}
        bisaVerifikasi={bisaVerifikasi} bisaKeuangan={bisaKeuangan}
        tagihanBaru={d.tagihan_baru}
        tagihanBaruAlasan={d.tagihan_baru_alasan}
        tagihanBelumLunas={d.tagihan.filter((t) => t.status !== "lunas").map((t) => ({ id: t.id, nomor: t.nomor, nominal: Number(t.nominal) }))}
        metode={metode}
        tanggalMaks={d.hari_ini}
      />

      {lunasSemua && (
        <p role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-3 text-[13px] text-emerald-900"><b>Lunas 100%.</b> Semua tagihan pendaftaran ini sudah dikonfirmasi.</p>
      )}

      <StatGrid>
        <Stat label="Tarif paket" v={d.bill.total} uang />
        <Stat label="Terbayar" v={d.bill.terbayar} uang />
        <Stat label="Sisa" v={d.bill.sisa} uang />
        <Stat label="Progres">
          {Number(p.progres_ke_100)}%{d.bill.jumlah_cicilan ? <span className="text-[13px] font-normal text-[#666]"> · cicilan {d.bill.cicilan_lunas} dari {d.bill.jumlah_cicilan} lunas</span> : null}
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#e5e7eb]"><div className="h-full bg-[var(--primary)]" style={{ width: `${Math.min(100, Number(p.progres_ke_100))}%` }} /></div>
        </Stat>
      </StatGrid>

      {["aktif", "selesai"].includes(p.status_pendaftaran) && (
        <section className={card}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-xs text-[#666]">Progres tabungan</div>
            <div className="text-[13px] text-[#666]">{p.progres_ke_50}% dari target 50% · {p.progres_ke_100}% dari tarif</div>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[#e5e7eb]"><div className="h-full bg-[var(--primary)]" style={{ width: `${Math.min(100, p.progres_ke_50)}%` }} /></div>
          {d.status && (
            <p className="mt-3 text-[13px] text-[#555]">
              Sisa ke target 50%: <b>{fmtRp(d.status.sisa_ke_target_50)}</b> · Proyeksi saldo milestone: <b>{fmtRp(d.status.proyeksi_saldo_milestone)}</b>
              {d.status.proyeksi_kekurangan_milestone > 0 && <> (kurang {fmtRp(d.status.proyeksi_kekurangan_milestone)})</>}
              {d.status.selisih_rencana > 0 && <> · Tertinggal dari rencana {fmtRp(d.status.selisih_rencana)}</>}
            </p>
          )}
        </section>
      )}

      {d.jadwal.length > 0 && (
        <Section id="jadwal" title={`Jadwal cicilan (${d.jadwal.length} kali)`}>
          <Table head={["Cicilan ke", "Periode", "Jatuh tempo", "Nominal", "Status", "No. tagihan"]}>
            {jd.rows.map((j) => (
              <tr key={j.urutan}><td className="text-right tabular-nums">{j.urutan}</td><td>{j.periode}</td><td>{fmtTgl(j.jatuh_tempo)}</td><Uang v={j.nominal} />
                <td><Badge value={j.status_tampil} /></td><td>{j.nomor_tagihan ?? "-"}</td></tr>
            ))}
          </Table>
          {pager(jd, "jd", "jadwal")}
        </Section>
      )}


      <Section id="tagihan" title="Tagihan">
        {/* "Aksi" column only when some row on this page has a button, so it is never an empty column. */}
        <Table head={["No.", "Jenis", "Periode", "Nominal", "Jatuh tempo", "Status", "Bukti", "Ref. transaksi", ...(adaAksiTagihan ? ["Aksi"] : [])]} empty={!d.tagihan.length}>
          {tg.rows.map((t) => {
            const b = buktiTagihan.get(Number(t.id));
            const terbuka = t.status !== "lunas" && p.status_pendaftaran === "aktif";
            const ditolak = t.status !== "lunas" && b?.status === "ditolak";
            return (
              <tr key={t.id}><td>{t.nomor}</td><td>{t.jenis === "dp" ? "DP" : "Bulanan"}</td><td>{t.periode}</td><Uang v={t.nominal} />
                <td>{fmtTgl(t.jatuh_tempo)}</td>
                <td><Badge value={ditolak ? "bukti_ditolak" : t.status_tampil} />{ditolak && b?.alasan && <div className="text-xs text-[#888]">{b.alasan}</div>}</td>
                <td>{b ? <BuktiViewer info={b} /> : <span className="text-xs text-[#888]">-</span>}</td>
                <td>{t.ref_transaksi ?? "-"}</td>
                {adaAksiTagihan && (
                  <td className="w-px whitespace-nowrap"><div className="flex items-center gap-2">
                    {terbuka && <TandaiLunas tagihan={{ id: Number(t.id), nomor: t.nomor, nominal: Number(t.nominal) }} metode={metode} hariIni={d.hari_ini} bukti={b?.status === "menunggu_konfirmasi" ? b : null} />}
                    {terbuka && b?.status === "menunggu_konfirmasi" && <TolakBukti klaimId={b.klaimId} nomorTagihan={t.nomor} />}
                    {terbuka && b?.status !== "menunggu_konfirmasi" && <InputBukti tagihan={{ id: Number(t.id), nomor: t.nomor, nominal: Number(t.nominal) }} hariIni={d.hari_ini} />}
                  </div></td>
                )}
              </tr>
            );
          })}
        </Table>
        {pager(tg, "tg", "tagihan")}
      </Section>

      {klaim.length > 0 && (
        <Section id="klaim" title="Riwayat bukti bayar">
          <Table head={["No.", "Tagihan", "Bukti", "Dikirim", "Status"]}>
            {kl.rows.map((k) => (
              <tr key={k.id}>
                <td>{k.nomor}</td><td>{k.nomor_tagihan}</td>
                <td><BuktiViewer info={{ klaimId: k.id, nomorTagihan: k.nomor_tagihan, adaBerkas: k.ukuran_berkas != null, sumber: k.sumber, namaPengirim: k.nama_pengirim, tanggalTransfer: k.tanggal_transfer, nominal: Number(k.nominal_transfer), catatan: k.catatan }} /></td>
                <td className="whitespace-nowrap">{fmtTgl(k.dikirim_pada)}</td>
                <td><Badge value={k.status} />{k.alasan_penolakan && <div className="text-xs text-[#888]">{k.alasan_penolakan}</div>}</td>
              </tr>
            ))}
          </Table>
          {pager(kl, "kl", "klaim")}
        </Section>
      )}

      <Section id="buku-besar" title="Buku besar setoran">
        <Table head={["No.", "Jenis", "Tgl bayar", "Nominal", "Saldo setelah", "Dikonfirmasi", "Ket.", ...(adaAksiBuku ? ["Aksi"] : [])]} empty={!d.transaksi.length}>
          {bb.rows.map((t) => {
            const sudahDikoreksi = d.transaksi.some((x) => x.koreksi_dari === t.id);
            return (
              <tr key={t.id}>
                <td>{t.nomor}<a className="ml-2 text-xs underline" href={`/api/transaksi/${t.id}/bukti`}>PDF</a>
                  {t.nama_bukti && <a className="ml-2 text-xs underline" href={`/api/transaksi/${t.id}/bukti-transfer`} target="_blank" rel="noreferrer">Bukti transfer</a>}</td><td>{t.jenis}{t.sumber === "api" && <span className="ml-1 text-xs text-[#888]">(API)</span>}</td><td>{fmtTgl(t.tanggal_bayar)}</td>
                <Uang v={t.nominal_transaksi} />
                <Uang v={t.saldo_setelah} /><td>{fmtTgl(t.tanggal_konfirmasi)}<div className="text-xs text-[#888]">{t.admin_nama}</div></td>
                <td>{t.keterangan ?? ""}{sudahDikoreksi && <span className="text-xs text-[#888]"> dikoreksi</span>}</td>
                {adaAksiBuku && <td className="w-px whitespace-nowrap">{bisaKoreksi(t) && !d.transaksi.some((x) => x.koreksi_dari === t.id) && <KoreksiButton id={t.id} nomor={t.nomor} />}</td>}
              </tr>
            );
          })}
        </Table>
        {pager(bb, "bb", "buku-besar")}
      </Section>

      <Section id="notifikasi" title="Notifikasi terkirim">
        <Table head={["Waktu", "Kategori", "Templat", "Status kirim", "Pesan"]} empty={!d.notifikasi.length}>
          {nf.rows.map((n) => <tr key={n.id}><td className="whitespace-nowrap">{fmtTgl(n.dibuat_pada)}</td><td>{label(n.kategori)}</td><td className="text-xs text-[#666]">{n.templat_kode ?? "-"}</td><td>{n.status_kirim}</td><td><div className="font-semibold">{n.judul}</div><div className="text-[#555]">{n.isi}</div></td></tr>)}
        </Table>
        {pager(nf, "nf", "notifikasi")}
      </Section>

      <Section id="riwayat" title="Riwayat aksi">
        <Table head={["Waktu", "Admin", "Aksi", "Detail"]} empty={!d.audit.length}>
          {rw.rows.map((l) => <tr key={l.id}><td className="whitespace-nowrap">{fmtTgl(l.dibuat_pada)}</td><td>{l.admin_nama ?? "-"}</td><td>{l.aksi}</td><td className="max-w-md truncate font-mono text-xs">{l.sesudah ? JSON.stringify(l.sesudah) : ""}</td></tr>)}
        </Table>
        {pager(rw, "rw", "riwayat")}
      </Section>
    </Halaman>
  );
}
