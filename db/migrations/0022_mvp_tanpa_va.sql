-- MVP tanpa VA (exec plan tabulin-mvp-bayar-transfer-tunai): bayar lewat transfer ke rekening RS atau tunai di kasir.
-- D1: Setujui langsung mengaktifkan pendaftaran dan menerbitkan tagihan DP (tidak ada langkah VA lagi).
-- D2: Tandai lunas menerima tanggal hari ini atau sebelumnya.
-- VA dan gateway dinonaktifkan, tidak dihapus: kolom no_va dan fungsi lama tetap ada untuk data lama dan callback yang terlambat.

-- ---------- 1. Pendaftaran: aktif tanpa VA ----------
-- Pendaftaran aktif tidak lagi wajib punya no_va. Constraint dari 0001 tidak bernama, jadi dicari dari definisinya.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'pendaftaran'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%no_va IS NOT NULL%' LOOP
    EXECUTE format('ALTER TABLE pendaftaran DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION jaga_status_pendaftaran() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status_pendaftaran = OLD.status_pendaftaran THEN RETURN NEW; END IF;
  IF (OLD.status_pendaftaran, NEW.status_pendaftaran) NOT IN (
    ('menunggu_verifikasi','aktif'), ('menunggu_verifikasi','ditolak'), ('menunggu_verifikasi','kedaluwarsa'),
    ('menunggu_verifikasi','va_disiapkan'), ('va_disiapkan','aktif'), ('aktif','selesai')) THEN
    RAISE EXCEPTION 'STATUS_TIDAK_VALID: % -> %', OLD.status_pendaftaran, NEW.status_pendaftaran USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- DP jatuh tempo = tanggal disetujui + hari_tempo_dp (D11, bawaan 7, diubah admin di Pengaturan).
INSERT INTO konfigurasi (kunci, nilai) VALUES ('hari_tempo_dp', to_jsonb(7)) ON CONFLICT (kunci) DO NOTHING;

-- Terbitkan tagihan DP satu kali per pendaftaran (dipanggil di dalam transaksi yang sudah mengunci pendaftaran).
-- Pendaftaran yang sudah punya DP dikembalikan apa adanya.
CREATE FUNCTION terbitkan_dp(p_id bigint) RETURNS tagihan LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; tempo int;
BEGIN
  SELECT * INTO g FROM tagihan WHERE pendaftaran_id = p_id AND jenis = 'dp';
  IF FOUND THEN RETURN g; END IF;
  SELECT * INTO r FROM pendaftaran WHERE id = p_id;
  SELECT (nilai #>> '{}')::int INTO tempo FROM konfigurasi WHERE kunci = 'hari_tempo_dp';
  tempo := COALESCE(tempo, 7);
  INSERT INTO tagihan (pendaftaran_id, nomor, jenis, periode, nominal, terbit_pada, jatuh_tempo)
    VALUES (p_id, 'INV-' || right(r.nomor, 4) || '-01', 'dp', to_char(today_jkt(), 'YYYY-MM'), r.dp, today_jkt(), today_jkt() + tempo)
    RETURNING * INTO g;
  PERFORM kirim_templat(p_id, 'tagihan_dp_terbit', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor,
    'nominal_tagihan', fmt_rp(g.nominal), 'jatuh_tempo', fmt_tgl(g.jatuh_tempo)), g.nomor);
  RETURN g;
END $$;

CREATE OR REPLACE FUNCTION setujui_pendaftaran(p_id bigint, p_admin bigint) RETURNS pendaftaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['menunggu_verifikasi']);
  UPDATE pendaftaran SET status_pendaftaran = 'aktif', diputuskan_pada = now() WHERE id = p_id RETURNING * INTO r;
  PERFORM kirim_templat(p_id, 'pendaftaran_disetujui', jsonb_build_object('nama', r.nama));
  g := terbitkan_dp(p_id);
  PERFORM catat_audit(p_admin, 'setujui', 'pendaftaran', p_id, NULL, jsonb_build_object('status', r.status_pendaftaran, 'tagihan_dp', g.nomor, 'jatuh_tempo', g.jatuh_tempo));
  RETURN r;
END $$;

-- pasang_va dipensiunkan dari panel. Fungsinya tetap untuk data lama dan uji gateway: memasang nomor VA pada pendaftaran
-- va_disiapkan (lalu aktif + DP) atau pada pendaftaran aktif yang belum punya VA. DP tidak diterbitkan dua kali.
CREATE OR REPLACE FUNCTION pasang_va(p_id bigint, p_no_va text, p_admin bigint) RETURNS pendaftaran LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; va text;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['va_disiapkan','aktif']);
  IF r.no_va IS NOT NULL THEN RAISE EXCEPTION 'STATUS_TIDAK_VALID: VA sudah terpasang' USING ERRCODE = 'P0001'; END IF;
  va := regexp_replace(COALESCE(p_no_va, ''), '\s', '', 'g');
  IF va = '' THEN va := '12345000' || lpad(nextval('va_seq')::text, 8, '0');
  ELSIF va !~ '^[0-9]{16}$' THEN RAISE EXCEPTION 'VA_TIDAK_VALID: nomor VA harus 16 digit' USING ERRCODE = 'P0001';
  END IF;
  BEGIN
    UPDATE pendaftaran SET status_pendaftaran = 'aktif', no_va = va, nama_va = r.nama WHERE id = p_id RETURNING * INTO r;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'VA_DUPLIKAT: nomor VA sudah dipakai' USING ERRCODE = 'P0001';
  END;
  PERFORM kirim_templat(p_id, 'va_tersedia', jsonb_build_object('nama', r.nama, 'bank', r.bank_va, 'nomor_va', va));
  PERFORM terbitkan_dp(p_id);
  PERFORM catat_audit(p_admin, 'pasang_va', 'pendaftaran', p_id, NULL, jsonb_build_object('no_va', va));
  RETURN r;
END $$;

-- Data lama: pendaftaran yang tertahan di va_disiapkan menjadi aktif dan mendapat DP bila belum ada.
DO $$
DECLARE pid bigint;
BEGIN
  FOR pid IN SELECT id FROM pendaftaran WHERE status_pendaftaran = 'va_disiapkan' AND dihapus_pada IS NULL ORDER BY id LOOP
    UPDATE pendaftaran SET status_pendaftaran = 'aktif' WHERE id = pid;
    PERFORM terbitkan_dp(pid);
    PERFORM catat_audit(NULL, 'migrasi_tanpa_va', 'pendaftaran', pid, jsonb_build_object('status', 'va_disiapkan'), jsonb_build_object('status', 'aktif'));
  END LOOP;
END $$;

-- ---------- 2. VA dan gateway nonaktif ----------
UPDATE kanal_pembayaran SET aktif = false WHERE jenis = 'va' OR metode_gateway IS NOT NULL;
UPDATE kanal_pembayaran SET aktif = true WHERE kode IN ('transfer_bank_manual', 'tunai');
UPDATE kanal_pembayaran SET nama = 'Tunai di kasir RS' WHERE kode = 'tunai' AND nama = 'Tunai';
UPDATE kanal_pembayaran SET nama = 'Transfer bank' WHERE kode = 'transfer_bank_manual' AND nama = 'Transfer bank manual';

-- ---------- 3. Bukti bayar: sumber, metode, catatan; berkas boleh kosong untuk tunai di kasir ----------
ALTER TABLE klaim_pembayaran
  ADD COLUMN sumber text NOT NULL DEFAULT 'aplikasi' CHECK (sumber IN ('aplikasi','whatsapp','kasir')),
  ADD COLUMN kode_metode text,
  ADD COLUMN catatan text CHECK (catatan IS NULL OR length(catatan) <= 500),
  ADD COLUMN dibuat_oleh bigint REFERENCES pengguna_admin(id);
ALTER TABLE klaim_pembayaran
  ALTER COLUMN bank_asal DROP NOT NULL,
  ALTER COLUMN nama_pengirim DROP NOT NULL,
  ALTER COLUMN nama_berkas DROP NOT NULL,
  ALTER COLUMN tipe_berkas DROP NOT NULL,
  ALTER COLUMN ukuran_berkas DROP NOT NULL,
  ALTER COLUMN isi_berkas DROP NOT NULL;
ALTER TABLE klaim_pembayaran ADD CONSTRAINT klaim_berkas_wajib CHECK (
  sumber = 'kasir' OR (isi_berkas IS NOT NULL AND nama_berkas IS NOT NULL AND tipe_berkas IS NOT NULL AND ukuran_berkas IS NOT NULL));
ALTER TABLE klaim_pembayaran ADD CONSTRAINT klaim_pengirim_wajib CHECK (sumber = 'kasir' OR nama_pengirim IS NOT NULL);
UPDATE klaim_pembayaran SET kode_metode = 'transfer_bank_manual' WHERE kode_metode IS NULL;
-- Antrean Konfirmasi setoran (bukti tertua dulu) dan batas unggah per jam.
CREATE INDEX klaim_menunggu_antrean ON klaim_pembayaran (dikirim_pada) WHERE status = 'menunggu_konfirmasi';
CREATE INDEX klaim_tagihan_terakhir ON klaim_pembayaran (tagihan_id, id DESC);

-- Satu fungsi untuk bukti dari aplikasi (p_no_rm = pemilik token) dan dari admin (p_admin, sumber whatsapp/kasir).
-- Kepemilikan tagihan dicek di sini: tagihan milik pasien lain = TIDAK_DITEMUKAN (tidak membocorkan keberadaannya).
DROP FUNCTION ajukan_klaim(bigint, text, bigint, date, text, text, text, text, bytea, text);
CREATE FUNCTION ajukan_klaim(p_tagihan_id bigint, p_no_rm text, p_sumber text, p_kode_metode text, p_nominal bigint, p_tanggal date,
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
  PERFORM kirim_templat(pid, 'pembayaran_diproses', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor), g.nomor);
  PERFORM catat_audit(p_admin, 'ajukan', 'klaim_pembayaran', k.id, NULL, to_jsonb(k) - 'isi_berkas');
  RETURN k;
END $$;

-- Tolak: alasan ikut ke notifikasi supaya pasien tahu apa yang harus diperbaiki.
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
  PERFORM catat_audit(p_admin, 'tolak_klaim', 'klaim_pembayaran', k.id, NULL, to_jsonb(k) - 'isi_berkas');
  RETURN k;
END $$;

-- ---------- 4. Tandai lunas (konfirmasi setoran manual) ----------
-- Sama dengan 0017, dengan tiga perubahan: tanggal bayar boleh hari ini (D2), bukti yang menunggu ikut dikonfirmasi oleh admin yang sama,
-- dan tagihan yang lunas mengirim notifikasi tagihan_lunas (tujuan tagihan) sebagai ganti pembayaran_terkonfirmasi.
CREATE OR REPLACE FUNCTION konfirmasi_setoran(p_id bigint, p_tanggal_bayar date, p_nominal bigint, p_tagihan_id bigint, p_admin bigint, p_kanal_id bigint DEFAULT NULL)
RETURNS transaksi LANGUAGE plpgsql AS $$
DECLARE r pendaftaran; g tagihan; saldo_lama bigint; saldo_baru bigint; jns text; t transaksi; kn kanal_pembayaran;
BEGIN
  r := kunci_pendaftaran(p_id, ARRAY['aktif']);
  IF p_nominal IS NULL OR p_nominal <= 0 THEN RAISE EXCEPTION 'NOMINAL_TIDAK_VALID: nominal harus > 0' USING ERRCODE = 'P0001'; END IF;
  IF p_tanggal_bayar IS NULL OR p_tanggal_bayar > today_jkt() THEN
    RAISE EXCEPTION 'TANGGAL_TIDAK_VALID: tanggal bayar tidak boleh setelah hari ini' USING ERRCODE = 'P0001';
  END IF;
  IF p_kanal_id IS NOT NULL THEN
    SELECT * INTO kn FROM kanal_pembayaran WHERE id = p_kanal_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: metode pembayaran' USING ERRCODE = 'P0001'; END IF;
    IF NOT kn.aktif OR kn.jenis = 'va' THEN
      RAISE EXCEPTION 'METODE_TIDAK_VALID: metode % tidak bisa dipakai untuk konfirmasi manual', kn.nama USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF p_tagihan_id IS NOT NULL THEN
    SELECT * INTO g FROM tagihan WHERE id = p_tagihan_id AND pendaftaran_id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TIDAK_DITEMUKAN: tagihan' USING ERRCODE = 'P0001'; END IF;
    IF g.status = 'lunas' THEN RAISE EXCEPTION 'TAGIHAN_SUDAH_LUNAS: %', g.nomor USING ERRCODE = 'P0001'; END IF;
    IF EXISTS (SELECT 1 FROM pembayaran_gateway WHERE tagihan_id = g.id AND status = 'menunggu') THEN
      RAISE EXCEPTION 'MENUNGGU_GATEWAY: tagihan % sedang menunggu pembayaran lewat gateway; konfirmasi manual hanya untuk transfer bank manual dan tunai', g.nomor USING ERRCODE = 'P0001';
    END IF;
    IF p_nominal < g.nominal THEN RAISE EXCEPTION 'NOMINAL_KURANG: minimal % untuk tagihan %', g.nominal, g.nomor USING ERRCODE = 'P0001'; END IF;
    jns := CASE WHEN g.jenis = 'dp' THEN 'DP' WHEN p_nominal > g.nominal THEN 'Setoran bulanan + tambahan' ELSE 'Setoran bulanan' END;
  ELSE
    jns := 'Setoran tambahan';
  END IF;
  SELECT saldo INTO saldo_lama FROM v_saldo WHERE pendaftaran_id = p_id;
  saldo_baru := saldo_lama + p_nominal;
  INSERT INTO transaksi (nomor, pendaftaran_id, tagihan_id, jenis, nominal_transaksi, tanggal_bayar, saldo_setelah, dikonfirmasi_oleh, kanal_id)
    VALUES ('TRX-' || to_char(p_tanggal_bayar, 'YYMMDD') || '-' || lpad(nextval('transaksi_seq')::text, 4, '0'),
            p_id, p_tagihan_id, jns, p_nominal, p_tanggal_bayar, saldo_baru, p_admin, p_kanal_id)
    RETURNING * INTO t;
  IF p_tagihan_id IS NOT NULL THEN
    UPDATE tagihan SET status = 'lunas', ref_transaksi = t.nomor WHERE id = p_tagihan_id;
    UPDATE klaim_pembayaran SET status = 'dikonfirmasi', diputuskan_pada = now(), diputuskan_oleh = p_admin
      WHERE tagihan_id = p_tagihan_id AND status = 'menunggu_konfirmasi';
    PERFORM kirim_templat(p_id, 'tagihan_lunas', jsonb_build_object('nama', r.nama, 'nomor_tagihan', g.nomor, 'nomor_transaksi', t.nomor,
      'nominal', fmt_rp(p_nominal), 'saldo', fmt_rp(saldo_baru)), g.nomor);
  ELSE
    PERFORM kirim_templat(p_id, 'pembayaran_terkonfirmasi', jsonb_build_object('nama', r.nama, 'nomor_transaksi', t.nomor,
      'nominal', fmt_rp(p_nominal), 'saldo', fmt_rp(saldo_baru)), t.nomor);
  END IF;
  IF saldo_lama < r.target_50 AND saldo_baru >= r.target_50 THEN
    BEGIN
      PERFORM kirim_templat(p_id, 'target_50_tercapai', jsonb_build_object('nama', r.nama, 'saldo', fmt_rp(saldo_baru), 'target', fmt_rp(r.target_50)));
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
  END IF;
  PERFORM catat_audit(p_admin, 'konfirmasi_setoran', 'transaksi', t.id, NULL, to_jsonb(t));
  RETURN t;
END $$;

-- ---------- 5. Templat notifikasi ----------
-- Teks lama yang menyebut VA diganti, kecuali admin sudah mengubahnya sendiri.
UPDATE templat_notifikasi SET isi = 'Halo {{nama}}, pendaftaran Tabulin Anda disetujui. Tagihan DP sudah terbit di aplikasi.'
  WHERE kode = 'pendaftaran_disetujui' AND isi = 'Halo {{nama}}, pendaftaran Tabulin Anda disetujui. Nomor Virtual Account sedang disiapkan.';
UPDATE templat_notifikasi SET isi = 'Halo {{nama}}, tagihan {{nomor_tagihan}} jatuh tempo pada {{jatuh_tempo}}. Bayar lewat transfer ke rekening rumah sakit atau tunai di kasir RS, lalu kirim bukti dari aplikasi.'
  WHERE kode = 'pengingat_jatuh_tempo' AND isi = 'Halo {{nama}}, tagihan {{nomor_tagihan}} jatuh tempo pada {{jatuh_tempo}}. Mohon lakukan setoran melalui Virtual Account Anda.';
UPDATE templat_notifikasi SET nama = 'Bukti bayar diterima', judul = 'Bukti bayar diterima',
  isi = 'Bukti bayar untuk tagihan {{nomor_tagihan}} sudah kami terima. Dana Persalinan Terkumpul bertambah setelah dikonfirmasi tim keuangan.'
  WHERE kode = 'pembayaran_diproses' AND isi = 'Laporan transfer untuk tagihan {{nomor_tagihan}} sudah kami terima. Dana Persalinan Terkumpul bertambah setelah dikonfirmasi tim keuangan.';
UPDATE templat_notifikasi SET nama = 'Bukti bayar ditolak', judul = 'Bukti bayar ditolak',
  isi = 'Halo {{nama}}, bukti bayar untuk tagihan {{nomor_tagihan}} ditolak tim keuangan. Alasan: {{alasan}}. Silakan kirim ulang bukti yang benar lewat Bayar sekarang.',
  variabel = '{nama,nomor_tagihan,alasan}'
  WHERE kode = 'klaim_ditolak' AND isi = 'Halo {{nama}}, laporan transfer untuk tagihan {{nomor_tagihan}} belum dapat dikonfirmasi. Buka aplikasi untuk detailnya.';
UPDATE templat_notifikasi SET variabel = '{nama,nomor_tagihan,alasan}' WHERE kode = 'klaim_ditolak';
INSERT INTO templat_notifikasi (kode, nama, kategori, judul, isi, tujuan, variabel) VALUES
 ('tagihan_lunas', 'Tagihan lunas', 'pembayaran', 'Tagihan {{nomor_tagihan}} lunas',
  'Pembayaran tagihan {{nomor_tagihan}} sudah dikonfirmasi tim keuangan. Dana Persalinan Terkumpul sudah bertambah.', 'tagihan', '{nama,nomor_tagihan,nomor_transaksi,nominal,saldo}')
ON CONFLICT (kode) DO NOTHING;

-- ---------- 6. Fitur kirim bukti dari aplikasi aktif (K9 diputuskan: ya) ----------
UPDATE konfigurasi SET nilai = to_jsonb(1) WHERE kunci = 'fitur_klaim_aktif';
