-- Review 2026-12-04.
-- 1. A registration cannot be marked selesai while a payment proof still waits for the cashier: confirm and reject both need status aktif,
--    so the claim would hang forever and the patient would keep reading "Menunggu konfirmasi".
CREATE OR REPLACE FUNCTION tandai_selesai(p_id bigint, p_admin bigint) RETURNS pendaftaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; s bigint;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['aktif']);
  IF EXISTS (SELECT 1 FROM klaim_pembayaran WHERE pendaftaran_id = p_id AND status = 'menunggu_konfirmasi') THEN
    RAISE EXCEPTION 'KLAIM_MENUNGGU: masih ada bukti bayar yang menunggu konfirmasi. Konfirmasi atau tolak dulu.' USING ERRCODE = 'P0001';
  END IF;
  SELECT saldo INTO s FROM v_saldo WHERE pendaftaran_id = p_id;
  UPDATE pendaftaran SET status_pendaftaran = 'selesai', selesai_pada = now(), total_setoran = s WHERE id = p_id RETURNING * INTO r;
  PERFORM catat_audit(p_admin, 'selesai', 'pendaftaran', p_id, NULL, jsonb_build_object('total_setoran', s));
  RETURN r;
END $$;

-- 2. Idempotency key: a replay is answered before the registration status is checked, and a replay of the same key with a different
--    request (other bill, amount, date, sender or file) is refused instead of silently returning the first claim.
ALTER TABLE klaim_pembayaran ADD COLUMN kunci_hash text;
CREATE OR REPLACE FUNCTION ajukan_klaim(p_tagihan_id bigint, p_no_rm text, p_sumber text, p_kode_metode text, p_nominal bigint, p_tanggal date,
                             p_bank text, p_nama text, p_catatan text, p_berkas_nama text, p_tipe text, p_isi bytea, p_kunci text, p_admin bigint)
RETURNS klaim_pembayaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; k klaim_pembayaran; pid bigint; pemilik text; n int; h text;
BEGIN
  SELECT t.pendaftaran_id, p.no_rm INTO pid, pemilik FROM tagihan t JOIN pendaftaran p ON p.id = t.pendaftaran_id
    WHERE t.id = p_tagihan_id AND p.dihapus_pada IS NULL;
  IF pid IS NULL OR (p_no_rm IS NOT NULL AND pemilik IS DISTINCT FROM p_no_rm) THEN
    RAISE EXCEPTION 'TIDAK_DITEMUKAN: tagihan' USING ERRCODE = 'P0001';
  END IF;
  h := md5(concat_ws('|', p_tagihan_id, p_sumber, p_kode_metode, p_nominal, p_tanggal, p_bank, p_nama, p_catatan, p_berkas_nama, p_tipe, md5(COALESCE(p_isi, ''::bytea))));
  IF p_kunci IS NOT NULL THEN
    SELECT * INTO k FROM klaim_pembayaran WHERE pendaftaran_id = pid AND kunci_idempotensi = p_kunci;
    IF FOUND THEN
      IF k.kunci_hash IS NOT NULL AND k.kunci_hash <> h THEN
        RAISE EXCEPTION 'KUNCI_BERBEDA: kunci idempotensi ini sudah dipakai untuk permintaan lain' USING ERRCODE = 'P0001';
      END IF;
      RETURN k;
    END IF;
  END IF;
  r := kunci_pendaftaran(pid, ARRAY['aktif']);
  IF p_sumber = 'aplikasi' THEN
    SELECT count(*) INTO n FROM klaim_pembayaran kp JOIN pendaftaran pp ON pp.id = kp.pendaftaran_id
      WHERE pp.no_rm = pemilik AND kp.sumber = 'aplikasi' AND kp.status <> 'dibatalkan' AND kp.dikirim_pada > now() - interval '1 hour';
    IF n >= 5 THEN RAISE EXCEPTION 'BATAS_UNGGAH: maksimal 5 bukti per jam. Coba lagi nanti.' USING ERRCODE = 'P0001'; END IF;
  END IF;
  SELECT * INTO g FROM tagihan WHERE id = p_tagihan_id FOR UPDATE;
  IF g.status = 'lunas' THEN RAISE EXCEPTION 'TAGIHAN_SUDAH_LUNAS: %', g.nomor USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM klaim_pembayaran WHERE tagihan_id = g.id AND status = 'menunggu_konfirmasi') THEN
    RAISE EXCEPTION 'KLAIM_SUDAH_ADA: sudah ada bukti bayar yang menunggu konfirmasi untuk %', g.nomor USING ERRCODE = 'P0001';
  END IF;
  IF p_nominal IS NOT NULL AND p_nominal <= 0 THEN RAISE EXCEPTION 'NOMINAL_TIDAK_VALID: nominal harus > 0' USING ERRCODE = 'P0001'; END IF;
  IF p_tanggal IS NULL OR p_tanggal > today_jkt() THEN RAISE EXCEPTION 'TANGGAL_TIDAK_VALID: tanggal transfer tidak boleh setelah hari ini' USING ERRCODE = 'P0001'; END IF;
  IF p_kode_metode IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kanal_pembayaran WHERE kode = p_kode_metode AND aktif) THEN
    RAISE EXCEPTION 'METODE_TIDAK_VALID: metode % tidak aktif', p_kode_metode USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO klaim_pembayaran (nomor, pendaftaran_id, tagihan_id, nominal_transfer, tanggal_transfer, bank_asal, nama_pengirim, nama_berkas, tipe_berkas,
                                ukuran_berkas, isi_berkas, kunci_idempotensi, kunci_hash, sumber, kode_metode, catatan, dibuat_oleh)
    VALUES ('KLM-' || lpad(nextval('klaim_seq')::text, 4, '0'), pid, g.id, COALESCE(p_nominal, g.nominal), p_tanggal, NULLIF(btrim(p_bank), ''),
            NULLIF(btrim(p_nama), ''), p_berkas_nama, p_tipe, octet_length(p_isi), p_isi, p_kunci, CASE WHEN p_kunci IS NULL THEN NULL ELSE h END,
            p_sumber, p_kode_metode, NULLIF(btrim(p_catatan), ''), p_admin)
    RETURNING * INTO k;
  IF p_sumber <> 'kasir' THEN
    PERFORM kirim_templat(pid, 'pembayaran_diproses', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor), g.nomor);
  END IF;
  PERFORM catat_audit(p_admin, 'ajukan', 'klaim_pembayaran', k.id, NULL, jsonb_build_object('nomor', k.nomor, 'tagihan_id', k.tagihan_id, 'nominal_transfer', k.nominal_transfer,
    'tanggal_transfer', k.tanggal_transfer, 'nama_pengirim', k.nama_pengirim, 'nama_berkas', k.nama_berkas, 'tipe_berkas', k.tipe_berkas,
    'ukuran_berkas', k.ukuran_berkas, 'sumber', k.sumber, 'kode_metode', k.kode_metode, 'catatan', k.catatan, 'status', k.status,
    'alasan_penolakan', k.alasan_penolakan));
  RETURN k;
END $$;
