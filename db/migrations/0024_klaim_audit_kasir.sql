-- Follow-up to 0022 (review 2026-12-03), same signatures:
-- 1. Audit rows for claims are built from explicit columns. to_jsonb(k) - 'isi_berkas' first hex-encoded the whole proof (~2x its size)
--    only to drop it, on every upload and rejection.
-- 2. A cash entry recorded by finance (sumber = 'kasir') no longer sends the patient the "proof received" text (pembayaran_diproses).
CREATE OR REPLACE FUNCTION ajukan_klaim(p_tagihan_id bigint, p_no_rm text, p_sumber text, p_kode_metode text, p_nominal bigint, p_tanggal date,
                             p_bank text, p_nama text, p_catatan text, p_berkas_nama text, p_tipe text, p_isi bytea, p_kunci text, p_admin bigint)
RETURNS klaim_pembayaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; k klaim_pembayaran; pid bigint; pemilik text; n int;
BEGIN
  SELECT t.pendaftaran_id, p.no_rm INTO pid, pemilik FROM tagihan t JOIN pendaftaran p ON p.id = t.pendaftaran_id
    WHERE t.id = p_tagihan_id AND p.dihapus_pada IS NULL;
  IF pid IS NULL OR (p_no_rm IS NOT NULL AND pemilik IS DISTINCT FROM p_no_rm) THEN
    RAISE EXCEPTION 'TIDAK_DITEMUKAN: tagihan' USING ERRCODE = 'P0001';
  END IF;
  r := kunci_pendaftaran(pid, ARRAY['aktif']);
  IF p_kunci IS NOT NULL THEN
    SELECT * INTO k FROM klaim_pembayaran WHERE pendaftaran_id = pid AND kunci_idempotensi = p_kunci;
    IF FOUND THEN RETURN k; END IF;
  END IF;
  IF p_sumber = 'aplikasi' THEN
    SELECT count(*) INTO n FROM klaim_pembayaran kp JOIN pendaftaran pp ON pp.id = kp.pendaftaran_id
      WHERE pp.no_rm = pemilik AND kp.sumber = 'aplikasi' AND kp.dikirim_pada > now() - interval '1 hour';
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
                                ukuran_berkas, isi_berkas, kunci_idempotensi, sumber, kode_metode, catatan, dibuat_oleh)
    VALUES ('KLM-' || lpad(nextval('klaim_seq')::text, 4, '0'), pid, g.id, COALESCE(p_nominal, g.nominal), p_tanggal, NULLIF(btrim(p_bank), ''),
            NULLIF(btrim(p_nama), ''), p_berkas_nama, p_tipe, octet_length(p_isi), p_isi, p_kunci, p_sumber, p_kode_metode, NULLIF(btrim(p_catatan), ''), p_admin)
    RETURNING * INTO k;
  -- Cash recorded by finance at the cashier has no proof to "receive": the patient hears about it when it is marked paid (tagihan_lunas).
  IF p_sumber <> 'kasir' THEN
    PERFORM kirim_templat(pid, 'pembayaran_diproses', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor), g.nomor);
  END IF;
  PERFORM catat_audit(p_admin, 'ajukan', 'klaim_pembayaran', k.id, NULL, jsonb_build_object('nomor', k.nomor, 'tagihan_id', k.tagihan_id, 'nominal_transfer', k.nominal_transfer,
    'tanggal_transfer', k.tanggal_transfer, 'nama_pengirim', k.nama_pengirim, 'nama_berkas', k.nama_berkas, 'tipe_berkas', k.tipe_berkas,
    'ukuran_berkas', k.ukuran_berkas, 'sumber', k.sumber, 'kode_metode', k.kode_metode, 'catatan', k.catatan, 'status', k.status,
    'alasan_penolakan', k.alasan_penolakan));
  RETURN k;
END $$;

CREATE OR REPLACE FUNCTION tolak_klaim(p_id bigint, p_alasan text, p_admin bigint) RETURNS klaim_pembayaran LANGUAGE plpgsql AS $$
DECLARE k klaim_pembayaran; r pendaftaran; g tagihan;
BEGIN
  IF p_alasan IS NULL OR length(btrim(p_alasan)) = 0 THEN RAISE EXCEPTION 'ALASAN_WAJIB: alasan penolakan wajib diisi' USING ERRCODE = 'P0001'; END IF;
  SELECT pendaftaran_id INTO k.pendaftaran_id FROM klaim_pembayaran WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: klaim' USING ERRCODE = 'P0001'; END IF;
  r := kunci_pendaftaran(k.pendaftaran_id, ARRAY['aktif']);
  SELECT * INTO k FROM klaim_pembayaran WHERE id = p_id FOR UPDATE;
  IF k.status <> 'menunggu_konfirmasi' THEN RAISE EXCEPTION 'KLAIM_TIDAK_VALID: klaim sudah %', k.status USING ERRCODE = 'P0001'; END IF;
  UPDATE klaim_pembayaran SET status = 'ditolak', alasan_penolakan = btrim(p_alasan), diputuskan_pada = now(), diputuskan_oleh = p_admin WHERE id = p_id RETURNING * INTO k;
  SELECT * INTO g FROM tagihan WHERE id = k.tagihan_id;
  PERFORM kirim_templat(k.pendaftaran_id, 'klaim_ditolak', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor, 'alasan', k.alasan_penolakan), g.nomor);
  PERFORM catat_audit(p_admin, 'tolak_klaim', 'klaim_pembayaran', k.id, NULL, jsonb_build_object('nomor', k.nomor, 'tagihan_id', k.tagihan_id, 'nominal_transfer', k.nominal_transfer,
    'tanggal_transfer', k.tanggal_transfer, 'nama_pengirim', k.nama_pengirim, 'nama_berkas', k.nama_berkas, 'tipe_berkas', k.tipe_berkas,
    'ukuran_berkas', k.ukuran_berkas, 'sumber', k.sumber, 'kode_metode', k.kode_metode, 'catatan', k.catatan, 'status', k.status,
    'alasan_penolakan', k.alasan_penolakan));
  RETURN k;
END $$;

