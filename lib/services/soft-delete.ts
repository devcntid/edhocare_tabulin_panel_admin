import { ApiError } from "@/lib/api";
import { pool } from "@/lib/db";
import { can, type Peran } from "@/lib/permissions";

/**
 * Soft delete (super admin) of a registration or patient: the row gets `dihapus_pada` and disappears from every read path
 * (views `pendaftaran_aktif`, `pasien_aktif`, `v_*`), writes to it are refused (`kunci_pendaftaran`). Nothing is removed, so it can be restored.
 * The ledger is never touched; a single transaction is cancelled with koreksi_setoran instead.
 */
type Def = { nama: string; tabel: "pendaftaran" | "pasien"; kolom: "id" | "no_rm"; teks: boolean };
const DEF: Record<string, Def> = {
  pendaftaran: { nama: "Pendaftaran", tabel: "pendaftaran", kolom: "id", teks: false },
  pasien: { nama: "Pasien", tabel: "pasien", kolom: "no_rm", teks: true },
};

function siapkan(entitas: string, ref: string, peran: Peran) {
  const d = DEF[entitas];
  if (!d) throw new ApiError(404, "TIDAK_DITEMUKAN", "Jenis data tidak dikenal.");
  if (!can(peran, "hapus_data")) throw new ApiError(403, "DILARANG", "Anda tidak memiliki akses untuk aksi ini.");
  const param = d.teks ? ref : Number(ref);
  if (!d.teks && !Number.isSafeInteger(param)) throw new ApiError(404, "TIDAK_DITEMUKAN", "Data tidak ditemukan.");
  return { d, param };
}

async function dalamTransaksi<T>(fn: (c: import("pg").PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

export async function hapusSoft(entitas: string, ref: string, peran: Peran, adminId: number, alasan: string) {
  const { d, param } = siapkan(entitas, ref, peran);
  const sebab = alasan.trim();
  if (!sebab) throw new ApiError(422, "VALIDASI", "Data tidak valid.", { alasan: "Alasan wajib diisi." });
  return dalamTransaksi(async (c) => {
    const baris = (await c.query(`SELECT to_jsonb(t) AS s, dihapus_pada FROM ${d.tabel} t WHERE ${d.kolom} = $1 FOR UPDATE`, [param])).rows[0];
    if (!baris || baris.dihapus_pada) throw new ApiError(404, "TIDAK_DITEMUKAN", `${d.nama} tidak ditemukan.`);
    const ringkas: Record<string, unknown> = { alasan: sebab };
    if (entitas === "pasien") {
      const n = Number((await c.query("SELECT count(*) AS n FROM pendaftaran_aktif WHERE no_rm = $1", [param])).rows[0].n);
      if (n > 0) throw new ApiError(409, "TERPAKAI", `Pasien ini masih punya ${n} pendaftaran. Hapus pendaftarannya dulu.`);
    } else {
      const x = (await c.query(
        `SELECT (SELECT saldo FROM v_saldo WHERE pendaftaran_id = $1)::bigint AS saldo,
                (SELECT count(*) FROM transaksi WHERE pendaftaran_id = $1)::int AS transaksi,
                (SELECT count(*) FROM tagihan WHERE pendaftaran_id = $1)::int AS tagihan,
                (SELECT count(*) FROM pembayaran_gateway WHERE pendaftaran_id = $1 AND status = 'menunggu')::int AS gateway_menunggu,
                (SELECT count(*) FROM klaim_pembayaran WHERE pendaftaran_id = $1 AND status = 'menunggu_konfirmasi')::int AS klaim_menunggu`, [param])).rows[0];
      Object.assign(ringkas, x);
    }
    await c.query(`UPDATE ${d.tabel} SET dihapus_pada = now(), dihapus_oleh = $2, alasan_hapus = $3 WHERE ${d.kolom} = $1`, [param, adminId, sebab]);
    await c.query("SELECT catat_audit($1,'hapus_soft',$2,$3,$4,$5)", [adminId, entitas, entitas === "pendaftaran" ? param : null, JSON.stringify(baris.s), JSON.stringify(ringkas)]);
  });
}

export async function pulihkan(entitas: string, ref: string, peran: Peran, adminId: number) {
  const { d, param } = siapkan(entitas, ref, peran);
  return dalamTransaksi(async (c) => {
    const baris = (await c.query(`SELECT dihapus_pada FROM ${d.tabel} WHERE ${d.kolom} = $1 FOR UPDATE`, [param])).rows[0];
    if (!baris || !baris.dihapus_pada) throw new ApiError(404, "TIDAK_DITEMUKAN", `${d.nama} yang dihapus tidak ditemukan.`);
    if (entitas === "pendaftaran") {
      // the patient must be visible again, and may not have another live registration
      const p = (await c.query("SELECT no_rm, status_pendaftaran FROM pendaftaran WHERE id = $1", [param])).rows[0];
      const pasienHapus = (await c.query("SELECT 1 FROM pasien WHERE no_rm = $1 AND dihapus_pada IS NOT NULL", [p.no_rm])).rowCount;
      if (pasienHapus) throw new ApiError(409, "DILARANG", "Pasien pendaftaran ini juga dihapus. Pulihkan pasiennya dulu.");
      if (!["ditolak", "kedaluwarsa"].includes(p.status_pendaftaran)) {
        const lain = (await c.query("SELECT 1 FROM pendaftaran_aktif WHERE no_rm = $1 AND status_pendaftaran NOT IN ('ditolak','kedaluwarsa')", [p.no_rm])).rowCount;
        if (lain) throw new ApiError(409, "DUPLIKAT", "Pasien ini sudah punya pendaftaran berjalan yang lain.");
      }
    }
    await c.query(`UPDATE ${d.tabel} SET dihapus_pada = NULL, dihapus_oleh = NULL, alasan_hapus = NULL WHERE ${d.kolom} = $1`, [param]);
    await c.query("SELECT catat_audit($1,'pulihkan',$2,$3,NULL,NULL)", [adminId, entitas, entitas === "pendaftaran" ? param : null]);
  });
}

/** Hidden registrations and patients, for the "Data terhapus" page. */
export async function daftarTerhapus() {
  const [pendaftaran, pasien] = await Promise.all([
    pool.query(
      `SELECT p.id, p.nomor, p.nama, p.no_rm, p.status_pendaftaran, p.dihapus_pada, p.alasan_hapus, a.nama AS dihapus_oleh_nama,
              (SELECT saldo FROM v_saldo WHERE pendaftaran_id = p.id)::bigint AS saldo
       FROM pendaftaran p LEFT JOIN pengguna_admin a ON a.id = p.dihapus_oleh WHERE p.dihapus_pada IS NOT NULL ORDER BY p.dihapus_pada DESC`),
    pool.query(
      `SELECT p.no_rm, p.nama, p.no_hp, p.dihapus_pada, p.alasan_hapus, a.nama AS dihapus_oleh_nama
       FROM pasien p LEFT JOIN pengguna_admin a ON a.id = p.dihapus_oleh WHERE p.dihapus_pada IS NOT NULL ORDER BY p.dihapus_pada DESC`),
  ]);
  return { pendaftaran: pendaftaran.rows, pasien: pasien.rows };
}

/** Number of hidden registrations or patients, for the "Data terhapus" shortcut on the list pages. */
export async function jumlahTerhapus(entitas: "pendaftaran" | "pasien"): Promise<number> {
  const tabel = entitas === "pasien" ? "pasien" : "pendaftaran";
  const r = await pool.query(`SELECT count(*)::int AS n FROM ${tabel} WHERE dihapus_pada IS NOT NULL`);
  return r.rows[0].n;
}
