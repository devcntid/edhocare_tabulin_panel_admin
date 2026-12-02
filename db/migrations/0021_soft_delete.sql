-- Soft delete (super admin) for pendaftaran and pasien. Rows stay in place and can be restored; the ledger is never touched
-- (a single transaction is cancelled with koreksi_setoran, not deleted). Bills, deposits, claims and notifications of a hidden
-- registration disappear with it because they are only reachable through the registration.
ALTER TABLE pendaftaran ADD COLUMN dihapus_pada timestamptz, ADD COLUMN dihapus_oleh bigint REFERENCES pengguna_admin(id), ADD COLUMN alasan_hapus text;
ALTER TABLE pasien ADD COLUMN dihapus_pada timestamptz, ADD COLUMN dihapus_oleh bigint REFERENCES pengguna_admin(id), ADD COLUMN alasan_hapus text;

-- A deleted registration no longer blocks the patient from registering again.
DROP INDEX pendaftaran_satu_aktif;
CREATE UNIQUE INDEX pendaftaran_satu_aktif ON pendaftaran (no_rm)
  WHERE status_pendaftaran NOT IN ('ditolak','kedaluwarsa') AND dihapus_pada IS NULL;

-- Read paths use these views; writes still go to the tables.
CREATE VIEW pendaftaran_aktif AS SELECT * FROM pendaftaran WHERE dihapus_pada IS NULL;
CREATE VIEW pasien_aktif AS SELECT * FROM pasien WHERE dihapus_pada IS NULL;

DROP VIEW v_pendaftaran_ringkas;
CREATE VIEW v_pendaftaran_ringkas AS
  SELECT p.*, s.saldo,
    round(s.saldo * 100.0 / p.target_50, 1) AS progres_ke_50,
    round(s.saldo * 100.0 / p.tarif_total, 1) AS progres_ke_100,
    greatest(0, p.target_50 - s.saldo)::bigint AS sisa_ke_target_50
  FROM pendaftaran p JOIN v_saldo s ON s.pendaftaran_id = p.id
  WHERE p.dihapus_pada IS NULL;

CREATE OR REPLACE VIEW v_tagihan_status AS
  SELECT g.*,
    CASE WHEN g.status = 'belum_dibayar' AND EXISTS (SELECT 1 FROM klaim_pembayaran k WHERE k.tagihan_id = g.id AND k.status = 'menunggu_konfirmasi') THEN 'menunggu_konfirmasi'
         WHEN g.status = 'belum_dibayar' AND g.jatuh_tempo < today_jkt() THEN 'lewat_jatuh_tempo'
         ELSE g.status END AS status_tampil
  FROM tagihan g
  WHERE NOT EXISTS (SELECT 1 FROM pendaftaran p WHERE p.id = g.pendaftaran_id AND p.dihapus_pada IS NOT NULL);

CREATE OR REPLACE VIEW v_jadwal_cicilan AS
  SELECT j.*, g.nomor AS nomor_tagihan,
    CASE WHEN g.id IS NULL THEN 'belum_terbit'
         WHEN g.status = 'lunas' THEN 'lunas'
         WHEN g.jatuh_tempo < today_jkt() THEN 'lewat_jatuh_tempo'
         ELSE 'belum_dibayar' END AS status_tampil
  FROM jadwal_cicilan j LEFT JOIN tagihan g ON g.id = j.tagihan_id
  WHERE NOT EXISTS (SELECT 1 FROM pendaftaran p WHERE p.id = j.pendaftaran_id AND p.dihapus_pada IS NOT NULL);

CREATE OR REPLACE VIEW v_bill AS
  SELECT p.id AS pendaftaran_id, p.tarif_total AS total, s.saldo AS terbayar,
    greatest(0, p.tarif_total - s.saldo)::bigint AS sisa,
    p.jumlah_cicilan,
    (SELECT count(*) FROM v_jadwal_cicilan j WHERE j.pendaftaran_id = p.id AND j.status_tampil = 'lunas')::int AS cicilan_lunas
  FROM pendaftaran p JOIN v_saldo s ON s.pendaftaran_id = p.id
  WHERE p.dihapus_pada IS NULL;

-- Every write path (deposit, correction, VA, status) locks the registration through this function, so a hidden registration is "not found".
CREATE OR REPLACE FUNCTION kunci_pendaftaran(p_id bigint, p_status text[]) RETURNS pendaftaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran;
BEGIN
  SELECT * INTO r FROM pendaftaran WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.dihapus_pada IS NOT NULL THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: pendaftaran %', p_id USING ERRCODE = 'P0001'; END IF;
  IF NOT (r.status_pendaftaran = ANY (p_status)) THEN
    RAISE EXCEPTION 'STATUS_TIDAK_VALID: status saat ini %', r.status_pendaftaran USING ERRCODE = 'P0001';
  END IF;
  RETURN r;
END $$;
